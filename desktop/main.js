const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, powerMonitor, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const readline = require('readline');

let mainWindow = null;
let coreProc = null;
let corePort = 0;
let pendingOpenPath = '';
let lastWorkspaceArg = '';
let isQuitting = false;
let coreRestartPromise = null;
let recoveryTimestamps = [];
let lastHealthCheckAt = 0;
let lastBlurAt = 0;
const sessionToken = crypto.randomBytes(24).toString('hex');

// Default native OS chrome to dark mode immediately (eliminates white flash / white Win32 chrome)
nativeTheme.themeSource = 'dark';

// ==================== ULTRA-LOW MEMORY (<100MB) & LONG-IDLE RESILIENT CHROMIUM ARCHITECTURE ====================
// 1. Keep cold-boot V8 compact (~84MB) while giving long-running 24h+ sessions a safe 512MB heap ceiling
//    (V8 only commits pages as used — prevents overnight OOM white-screen crashes when Monaco/XTerm stay open!)
app.commandLine.appendSwitch(
  'js-flags',
  '--max-old-space-size=512 --max-semi-space-size=1 --optimize-for-size --no-sparkplug --expose-gc'
);
// 2. Keep process count tight while preserving native out-of-process Metal/D3D GPU recovery on macOS & Windows.
//    NOTE: Never enable in-process-gpu or enable-low-end-device-mode on macOS/Windows — both are known to cause
//    permanent solid-white BrowserWindow framebuffers after overnight display sleep / lid-close / App Nap!
app.commandLine.appendSwitch('renderer-process-limit', '1');
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('in-process-gpu');
}
app.commandLine.appendSwitch('disable-site-isolation-trials');
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess');
app.commandLine.appendSwitch('disable-extensions');
app.commandLine.appendSwitch('disable-component-extensions-with-background-pages');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-default-apps');
app.commandLine.appendSwitch('disable-speech-api');
app.commandLine.appendSwitch('disable-print-preview');
app.commandLine.appendSwitch('disable-dev-shm-usage');
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch(
  'disable-features',
  [
    'SpareRendererForSitePerProcess',
    'StorageServiceOutOfProcess',
    'AudioServiceOutOfProcess',
    'VideoCaptureService',
    'BackForwardCache',
    'MediaRouter',
    'Translate',
    'OptimizationHints',
    'AutofillServerCommunication',
    'CalculateNativeWinOcclusion',
  ].join(',')
);
// 3. Tight disk, media & shader caches (local loopback server needs minimal cache)
app.commandLine.appendSwitch('disk-cache-size', '4194304');
app.commandLine.appendSwitch('media-cache-size', '1048576');
app.commandLine.appendSwitch('num-raster-threads', '1');
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-low-end-device-mode');
}
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

function resolveCoreBinary() {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'jetlite-core.exe' : 'jetlite-core';

  // Packaged app path (electron-builder extraResources)
  const prodBin = path.join(process.resourcesPath, 'bin', binName);
  if (fs.existsSync(prodBin)) return prodBin;

  // Dev fallback paths
  const osKey = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
  const archKey = process.arch === 'arm64' ? 'arm64' : 'x64';
  const devCandidates = [
    path.join(__dirname, 'bin', `${osKey}-${archKey}`, binName),
    path.join(__dirname, '..', 'backend', binName),
  ];
  for (const c of devCandidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`JetLite native core binary not found (searched: ${prodBin})`);
}

// Build a rock-solid, zero-missing-tool PATH for macOS, Linux, and Windows GUI launches!
function buildAugmentedEnv() {
  const env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
  const home = app.getPath('home');
  const sep = process.platform === 'win32' ? ';' : ':';
  const extras = [];

  if (process.platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localApp = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const progFiles = env.ProgramFiles || 'C:\\Program Files';
    extras.push(
      path.join(appData, 'npm'),
      path.join(localApp, 'Programs', 'nodejs'),
      path.join(progFiles, 'nodejs'),
      path.join(progFiles, 'Git', 'cmd'),
      path.join(progFiles, 'Git', 'bin'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, 'go', 'bin'),
      path.join(home, 'scoop', 'shims'),
      path.join(home, '.antigravity', 'bin')
    );
    try {
      const pyBase = path.join(localApp, 'Programs', 'Python');
      if (fs.existsSync(pyBase)) {
        for (const d of fs.readdirSync(pyBase)) {
          const full = path.join(pyBase, d);
          extras.push(full, path.join(full, 'Scripts'));
        }
      }
    } catch {}
  } else {
    try {
      const userShell = env.SHELL && fs.existsSync(env.SHELL) ? env.SHELL : (fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash');
      const shellPath = execFileSync(userShell, ['-ilc', 'printf "%s" "$PATH"'], {
        timeout: 2200,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (shellPath) {
        for (const seg of shellPath.split(':')) {
          if (seg && seg.startsWith('/')) extras.push(seg);
        }
      }
    } catch {}

    extras.push(
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      '/opt/antigravity/bin',
      '/Applications/Antigravity.app/Contents/Resources/app/bin',
      path.join(home, 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'app', 'bin'),
      '/Applications/Codex.app/Contents/Resources',
      path.join(home, 'Applications', 'Codex.app', 'Contents', 'Resources'),
      path.join(home, '.antigravity', 'bin'),
      path.join(home, '.claude', 'local'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, 'Library', 'pnpm'),
      path.join(home, '.local', 'share', 'pnpm'),
      path.join(home, '.yarn', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, 'go', 'bin'),
      path.join(home, '.pyenv', 'shims'),
      path.join(home, '.sdkman', 'candidates', 'java', 'current', 'bin'),
      path.join(home, '.sdkman', 'candidates', 'maven', 'current', 'bin'),
      path.join(home, '.sdkman', 'candidates', 'gradle', 'current', 'bin'),
      path.join(home, '.asdf', 'shims'),
      path.join(home, '.local', 'share', 'mise', 'shims'),
      path.join(home, 'miniconda3', 'bin'),
      path.join(home, 'anaconda3', 'bin'),
      '/opt/anaconda3/bin'
    );
    try {
      const nvmDir = path.join(home, '.nvm', 'versions', 'node');
      if (fs.existsSync(nvmDir)) {
        const versions = fs.readdirSync(nvmDir).sort().reverse();
        for (const v of versions) extras.push(path.join(nvmDir, v, 'bin'));
      }
    } catch {}
    if (!env.LANG) env.LANG = 'en_US.UTF-8';
  }

  const existing = (env.PATH || env.Path || (process.platform === 'win32' ? '' : '/usr/bin:/bin:/usr/sbin:/sbin')).split(sep);
  const seen = new Set();
  const merged = [];
  for (const p of [...extras, ...existing]) {
    if (!p) continue;
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(p);
  }
  env.PATH = merged.join(sep);
  if (process.platform === 'win32') env.Path = env.PATH;
  return env;
}

function resolveWorkspaceArg(rawPath) {
  if (!rawPath) return '';
  try {
    if (!fs.existsSync(rawPath)) return '';
    const st = fs.statSync(rawPath);
    if (st.isDirectory()) return rawPath;
    return path.dirname(rawPath);
  } catch {
    return '';
  }
}

function resolveRendererDir() {
  const candidates = [
    path.join(process.resourcesPath, 'renderer'),
    path.join(__dirname, 'renderer'),
    path.join(__dirname, '..', 'frontend', 'dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return '';
}

let activeStaticDir = '';

function getAppURL() {
  if (activeStaticDir && corePort > 0) {
    return `http://127.0.0.1:${corePort}/`;
  }
  return `http://127.0.0.1:5173/?port=${corePort}&token=${sessionToken}`;
}

function pingCoreHealth(port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    if (!port || port <= 0) return resolve(false);
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      try { req.destroy(); } catch {}
      resolve(false);
    });
  });
}

function startCoreBackend(initialWorkspace, preferredPort = 0) {
  if (initialWorkspace) lastWorkspaceArg = initialWorkspace;
  return new Promise((resolve, reject) => {
    const binPath = resolveCoreBinary();
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(binPath, 0o755);
      } catch {}
    }

    const args = ['--host', '127.0.0.1', '--port', String(preferredPort || 0), '--token', sessionToken];
    const wsDir = resolveWorkspaceArg(initialWorkspace);
    if (wsDir) {
      args.push('--workspace', wsDir);
    }
    activeStaticDir = resolveRendererDir();
    if (activeStaticDir) {
      args.push('--static', activeStaticDir);
    }

    const env = buildAugmentedEnv();

    const proc = spawn(binPath, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    coreProc = proc;

    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Timed out waiting for jetlite-core to start'));
      }
    }, 15000);

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.event === 'ready' && msg.port && !settled) {
          settled = true;
          clearTimeout(timeout);
          corePort = msg.port;
          resolve(msg.port);
        }
      } catch {}
    });

    proc.stderr.on('data', (chunk) => {
      console.error('[jetlite-core]', chunk.toString());
    });

    proc.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(err);
      }
    });

    proc.on('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`jetlite-core exited early with code ${code} (${signal || 'none'})`));
        return;
      }
      if (coreProc === proc) {
        coreProc = null;
      }
      // Self-heal if jetlite-core dies unexpectedly during a long-running desktop session
      if (!isQuitting && !process.env.MASTERBRAIN_E2E_SCRIPT && corePort > 0) {
        console.error(`[masterbrain] jetlite-core exited unexpectedly (code=${code}, signal=${signal}); restarting...`);
        setTimeout(() => {
          ensureCoreAlive().then((res) => {
            if (res.restarted) {
              recoverRenderer('core-restarted', res.portChanged);
            }
          }).catch(() => {});
        }, 600);
      }
    });
  });
}

async function ensureCoreAlive() {
  if (isQuitting) return { ok: false, restarted: false, portChanged: false };
  if (coreProc && !coreProc.killed && (await pingCoreHealth(corePort, 1800))) {
    return { ok: true, restarted: false, portChanged: false };
  }
  if (coreRestartPromise) return coreRestartPromise;
  const prevPort = corePort;
  coreRestartPromise = (async () => {
    try {
      terminateCore();
      let newPort = 0;
      if (prevPort > 0) {
        try {
          newPort = await startCoreBackend(lastWorkspaceArg, prevPort);
        } catch {
          newPort = await startCoreBackend(lastWorkspaceArg, 0);
        }
      } else {
        newPort = await startCoreBackend(lastWorkspaceArg, 0);
      }
      return { ok: true, restarted: true, portChanged: prevPort > 0 && newPort !== prevPort };
    } catch (err) {
      console.error('[masterbrain] Failed to restart jetlite-core:', err);
      return { ok: false, restarted: false, portChanged: false };
    } finally {
      coreRestartPromise = null;
    }
  })();
  return coreRestartPromise;
}

async function recoverRenderer(reason, forceRecreate = false) {
  if (isQuitting) return { ok: false, reason: 'quitting' };
  const now = Date.now();
  recoveryTimestamps = recoveryTimestamps.filter((t) => now - t < 60000);
  if (recoveryTimestamps.length >= 5) {
    console.error(`[masterbrain] Recovery throttled after 5 attempts in 60s (last reason: ${reason})`);
    return { ok: false, reason: 'throttled' };
  }
  recoveryTimestamps.push(now);
  console.warn(`[masterbrain] Auto-recovering window (${reason})...`);

  const coreState = await ensureCoreAlive();
  if (!coreState.ok) {
    return { ok: false, reason: 'core-unavailable' };
  }

  if (forceRecreate || coreState.portChanged || !mainWindow || mainWindow.isDestroyed()) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.destroy();
      } catch {}
    }
    mainWindow = null;
    createWindow();
    return { ok: true, action: 'recreated', reason };
  }

  try {
    mainWindow.setBackgroundColor('#05070b');
    await mainWindow.loadURL(getAppURL());
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.invalidate();
    }
    return { ok: true, action: 'reloaded', reason };
  } catch (err) {
    console.error('[masterbrain] loadURL during recovery failed, recreating BrowserWindow:', err);
    try { mainWindow.destroy(); } catch {}
    mainWindow = null;
    createWindow();
    return { ok: true, action: 'recreated-after-error', reason };
  }
}

async function verifyWindowHealthy(trigger = 'manual', force = false) {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) {
    return { healthy: false, recovered: false, trigger };
  }
  const now = Date.now();
  if (!force && now - lastHealthCheckAt < 3000) {
    return { healthy: true, skipped: true, trigger };
  }
  lastHealthCheckAt = now;

  // 1. Ensure Go core backend survived OS sleep/wake
  const coreState = await ensureCoreAlive();
  if (coreState.restarted && coreState.portChanged) {
    await recoverRenderer(`core-port-changed:${trigger}`, true);
    return { healthy: false, recovered: true, trigger };
  }

  // 2. Check renderer liveness & non-blank React root (guards against macOS/Chromium white-screen)
  let domAlive = false;
  try {
    domAlive = await Promise.race([
      mainWindow.webContents.executeJavaScript(
        'Boolean(document.getElementById("root") && document.getElementById("root").childElementCount > 0)',
        true
      ),
      new Promise((resolve) => setTimeout(() => resolve(false), 2500)),
    ]);
  } catch {
    domAlive = false;
  }

  if (!domAlive) {
    const rec = await recoverRenderer(`blank-or-dead-renderer:${trigger}`, false);
    return { healthy: false, recovered: Boolean(rec.ok), trigger };
  }

  // 3. Force compositor repaint on macOS/Windows wake/restore to clear stale white/frozen Metal/D3D layers
  try {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.invalidate();
    }
  } catch {}
  return { healthy: true, recovered: false, trigger };
}

function terminateCore() {
  if (!coreProc || coreProc.killed) return;
  try {
    if (process.platform === 'win32' && coreProc.pid) {
      execFileSync('taskkill', ['/PID', String(coreProc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      coreProc.kill('SIGTERM');
    }
  } catch {
    try {
      coreProc.kill();
    } catch {}
  }
}

function sendMenuAction(action) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('jetlite:menu-action', action);
  }
}

function buildAppMenu() {
  // On Windows & Linux, disable the bright-white Win32/GTK native menu bar completely;
  // JetLite renders a sleek theme-aware dark/light in-app IDE MenuBar at the top of the window!
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }

  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates... (检查更新与无感升级)', click: () => sendMenuAction('check-updates') },
        { type: 'separator' },
        { label: 'Settings... (偏好设置)', accelerator: 'CmdOrCtrl+,', click: () => sendMenuAction('open-settings') },
        { label: 'Project Structure... (项目结构)', accelerator: 'CmdOrCtrl+;', click: () => sendMenuAction('open-project-structure') },
        { label: 'Manage IDE Settings / Import...', click: () => sendMenuAction('open-migrate') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Project...', accelerator: 'CmdOrCtrl+Shift+N', click: () => sendMenuAction('new-project') },
        { label: 'New File...', accelerator: 'CmdOrCtrl+Alt+N', click: () => sendMenuAction('new-file') },
        { label: 'New Directory...', click: () => sendMenuAction('new-folder') },
        { type: 'separator' },
        { label: 'Open Project Folder...', accelerator: 'CmdOrCtrl+Alt+O', click: () => sendMenuAction('open-folder') },
        { label: 'Get from Version Control...', click: () => sendMenuAction('git-clone') },
        { label: 'Close Project', click: () => sendMenuAction('close-project') },
        { type: 'separator' },
        { label: 'Settings...', accelerator: 'CmdOrCtrl+Alt+S', click: () => sendMenuAction('open-settings') },
        { label: 'Project Structure...', accelerator: 'CmdOrCtrl+;', click: () => sendMenuAction('open-project-structure') },
        { label: 'Manage IDE Settings · Import...', click: () => sendMenuAction('open-migrate') },
        { type: 'separator' },
        { label: 'New Scratch File (SQL)', click: () => sendMenuAction('new-scratch-sql') },
        { label: 'New Scratch File (.http)', click: () => sendMenuAction('new-scratch-http') },
        { type: 'separator' },
        { label: 'Save File', accelerator: 'CmdOrCtrl+S', click: () => sendMenuAction('save-file') },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => sendMenuAction('close-tab') },
        { role: 'close', accelerator: 'Shift+CmdOrCtrl+W' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find & Replace in Files...', accelerator: 'CmdOrCtrl+Shift+F', click: () => sendMenuAction('global-search') },
        { label: 'Compare with Clipboard', click: () => sendMenuAction('compare-clipboard') },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Tool Windows',
          submenu: [
            { label: 'Project', click: () => sendMenuAction('toggle-project') },
            { label: 'Commit (Git)', click: () => sendMenuAction('toggle-git') },
            { label: 'Git Log & Branches', click: () => sendMenuAction('toggle-git-log') },
            { label: 'Database', click: () => sendMenuAction('toggle-db') },
            { label: 'Python Console & SciView', click: () => sendMenuAction('toggle-pyconsole') },
            { label: 'Tests (Pytest / Go / Vitest)', click: () => sendMenuAction('toggle-tests') },
            { label: 'Terminal', accelerator: 'CmdOrCtrl+`', click: () => sendMenuAction('toggle-terminal') },
            { label: 'WebStorm Live Preview', click: () => sendMenuAction('toggle-web-preview') },
            { label: 'AI Studio', accelerator: 'CmdOrCtrl+Shift+I', click: () => sendMenuAction('toggle-ai') },
          ],
        },
        { type: 'separator' },
        { label: 'Cycle UI Theme (Darcula / Obsidian / Light)', click: () => sendMenuAction('cycle-theme') },
        { label: 'Code Highlighting & Role Colors...', click: () => sendMenuAction('open-highlight-settings') },
        { label: 'Toggle File Preview (Code / Split / Preview)', click: () => sendMenuAction('toggle-file-preview') },
        { label: 'Split Editor Right', accelerator: 'CmdOrCtrl+\\', click: () => sendMenuAction('toggle-split') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Navigate',
      submenu: [
        { label: 'Search Everywhere', click: () => sendMenuAction('search-everywhere') },
        { label: 'Go to Class...', click: () => sendMenuAction('goto-class') },
        { label: 'Go to File...', click: () => sendMenuAction('quick-open-file') },
        { label: 'Go to Symbol...', click: () => sendMenuAction('goto-symbol') },
        { label: 'Find Action...', accelerator: 'CmdOrCtrl+Shift+A', click: () => sendMenuAction('command-palette') },
        { label: 'Go to Line...', accelerator: 'CmdOrCtrl+L', click: () => sendMenuAction('goto-line') },
        { type: 'separator' },
        { label: 'File Structure Popup', click: () => sendMenuAction('file-structure') },
        { label: 'Recent Files', accelerator: 'CmdOrCtrl+E', click: () => sendMenuAction('recent-files') },
        { label: 'Last Edit Location', click: () => sendMenuAction('last-edit-location') },
        { label: 'Select in Project View', click: () => sendMenuAction('locate-in-tree') },
      ],
    },
    {
      label: 'Code',
      submenu: [
        { label: 'Reformat Code', accelerator: 'CmdOrCtrl+Alt+L', click: () => sendMenuAction('format-file') },
        { label: 'Optimize Imports', accelerator: 'Ctrl+Alt+O', click: () => sendMenuAction('optimize-imports') },
        { type: 'separator' },
        { label: 'Code Highlighting & Role Colors...', click: () => sendMenuAction('open-highlight-settings') },
        { label: 'Compare with Clipboard', click: () => sendMenuAction('compare-clipboard') },
      ],
    },
    {
      label: 'Refactor',
      submenu: [
        { label: 'Rename Symbol...', accelerator: 'Shift+F6', click: () => sendMenuAction('rename-symbol') },
        { label: 'Optimize Imports', click: () => sendMenuAction('optimize-imports') },
      ],
    },
    {
      label: 'Build',
      submenu: [
        { label: 'Build Project', accelerator: 'CmdOrCtrl+F9', click: () => sendMenuAction('build-project') },
        { label: 'Maven Settings & settings.xml...', click: () => sendMenuAction('open-maven-settings') },
        { label: 'Maven / Gradle / Python / npm Tool Window', click: () => sendMenuAction('toggle-maven') },
      ],
    },
    {
      label: 'Run',
      submenu: [
        { label: 'Run Selected Configuration', accelerator: 'Ctrl+R', click: () => sendMenuAction('run-selected') },
        { label: 'Edit Configurations...', click: () => sendMenuAction('edit-run-configs') },
        { label: 'Add New Configuration...', click: () => sendMenuAction('add-run-config') },
        { type: 'separator' },
        { label: 'Visual Test Runner (Pytest / Go / Vitest)', click: () => sendMenuAction('toggle-tests') },
        { label: 'Python Console & SciView', click: () => sendMenuAction('toggle-pyconsole') },
        { label: 'Local Listening Ports', click: () => sendMenuAction('show-ports') },
      ],
    },
    {
      label: 'Tools',
      submenu: [
        { label: 'Database Explorer & SQL', click: () => sendMenuAction('toggle-db') },
        { label: 'Auto-Discover Project Databases', click: () => sendMenuAction('db-autodiscover') },
        { label: 'Beyond Compare Suite', click: () => sendMenuAction('toggle-compare') },
        { label: 'HTTP Client (.http)', click: () => sendMenuAction('open-http-client') },
        { type: 'separator' },
        { label: '1-Click Migrate from IntelliJ / VS Code / Eclipse...', click: () => sendMenuAction('open-migrate') },
        { label: 'Plugin Marketplace...', click: () => sendMenuAction('open-marketplace') },
        { label: 'Environment Doctor', click: () => sendMenuAction('open-doctor') },
        { label: 'Embedded Terminal', accelerator: 'CmdOrCtrl+`', click: () => sendMenuAction('toggle-terminal') },
        { type: 'separator' },
        { label: 'Trim Memory & Run GC', click: () => sendMenuAction('trim-memory') },
      ],
    },
    {
      label: 'Git',
      submenu: [
        { label: 'Clone / Pull Project...', click: () => sendMenuAction('git-clone') },
        { label: 'Fetch', click: () => sendMenuAction('git-fetch') },
        { label: 'Update Project (Pull)', accelerator: 'CmdOrCtrl+T', click: () => sendMenuAction('git-pull') },
        { label: 'Commit...', accelerator: 'CmdOrCtrl+K', click: () => sendMenuAction('toggle-git') },
        { label: 'Push...', accelerator: 'CmdOrCtrl+Shift+K', click: () => sendMenuAction('git-push') },
        { type: 'separator' },
        { label: 'VCS Operations Popup...', click: () => sendMenuAction('vcs-popup') },
        { label: 'New Branch...', click: () => sendMenuAction('git-new-branch') },
        { label: 'Compare with Branch...', click: () => sendMenuAction('git-compare-branch') },
        { label: 'Merge...', click: () => sendMenuAction('git-merge') },
        { label: 'Rebase...', click: () => sendMenuAction('git-rebase') },
        { label: 'Resolve Conflicts...', click: () => sendMenuAction('resolve-conflicts') },
        { type: 'separator' },
        { label: 'Stash Changes...', click: () => sendMenuAction('git-stash-save') },
        { label: 'Create / Apply Patch...', click: () => sendMenuAction('git-patch') },
        { label: 'Show Diff', click: () => sendMenuAction('git-current-diff') },
        { label: 'Show History', click: () => sendMenuAction('git-current-history') },
        { label: 'Git Log & Branches', click: () => sendMenuAction('toggle-git-log') },
        { label: 'Annotate with Git Blame', click: () => sendMenuAction('toggle-blame') },
        { label: 'Local History...', click: () => sendMenuAction('local-history') },
        { label: 'Manage Remotes...', click: () => sendMenuAction('git-remotes') },
      ],
    },
    {
      label: 'AI',
      submenu: [
        { label: 'Inline AI Edit / Generate Code', accelerator: 'CmdOrCtrl+I', click: () => sendMenuAction('inline-ai-edit') },
        { label: 'Toggle AI Studio', accelerator: 'CmdOrCtrl+Shift+I', click: () => sendMenuAction('toggle-ai') },
        { label: 'JoyCode Plugin Tool Window', click: () => sendMenuAction('activate-joycode') },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Check for Updates... (检查更新与无感升级)', click: () => sendMenuAction('check-updates') },
        { label: 'Official Download Portal', click: () => sendMenuAction('open-download-portal') },
        { type: 'separator' },
        { label: 'All Features Matrix Hub', click: () => sendMenuAction('open-feature-hub') },
        { label: 'Environment Doctor', click: () => sendMenuAction('open-doctor') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  const frameOpts = isWin
    ? {
        titleBarStyle: 'hidden',
        titleBarOverlay: {
          color: '#070a10',
          symbolColor: '#d8e6f3',
          height: 29,
        },
        autoHideMenuBar: true,
      }
    : isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 12, y: 7 },
        }
      : {
          autoHideMenuBar: true,
        };

  const boundsFile = path.join(app.getPath('userData'), 'window-bounds.json');
  let savedBounds = null;
  if (!process.env.MASTERBRAIN_E2E_SCRIPT && fs.existsSync(boundsFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(boundsFile, 'utf8'));
      if (parsed && parsed.width >= 900 && parsed.height >= 580) {
        savedBounds = parsed;
      }
    } catch {}
  }

  const winIcon64 = path.join(__dirname, 'assets', 'icon-64.png');
  mainWindow = new BrowserWindow({
    width: savedBounds?.width || 1280,
    height: savedBounds?.height || 800,
    ...(typeof savedBounds?.x === 'number' && typeof savedBounds?.y === 'number' ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: 960,
    minHeight: 620,
    title: 'MASTERBRAIN',
    backgroundColor: '#05070b',
    icon: fs.existsSync(winIcon64) ? winIcon64 : path.join(__dirname, 'assets', 'icon.png'),
    ...frameOpts,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false,
      backgroundThrottling: false,
      v8CacheOptions: 'none',
      enableWebSQL: false,
      additionalArguments: [`--jetlite-port=${corePort}`, `--jetlite-token=${sessionToken}`],
    },
  });

  if (savedBounds?.isMaximized && !process.env.MASTERBRAIN_E2E_SCRIPT) {
    mainWindow.maximize();
  }

  if (!isMac) {
    mainWindow.setMenuBarVisibility(false);
  }

  // Intercept any target="_blank" / window.open external HTTP(S) links and open in OS default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(`http://127.0.0.1:${corePort}`) && !url.startsWith('http://127.0.0.1:5173')) {
      if (!process.env.MASTERBRAIN_E2E_SCRIPT) {
        shell.openExternal(url).catch(() => {});
      }
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  // Self-healing renderer & load failure guards (eliminates overnight background white screens!)
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting || details.reason === 'clean-exit') return;
    if (process.env.MASTERBRAIN_E2E_SCRIPT) return;
    console.error(`[masterbrain] Renderer process gone (${details.reason}, exitCode=${details.exitCode}); auto-recovering...`);
    setTimeout(() => {
      recoverRenderer(`render-process-gone:${details.reason}`, false).catch(() => {});
    }, 300);
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || isQuitting) return;
    console.error(`[masterbrain] Main frame load failed (${errorCode}: ${errorDescription}); retrying...`);
    setTimeout(() => {
      recoverRenderer(`did-fail-load:${errorCode}`, false).catch(() => {});
    }, 600);
  });

  mainWindow.on('unresponsive', () => {
    if (isQuitting || process.env.MASTERBRAIN_E2E_SCRIPT) return;
    console.warn('[masterbrain] Window became unresponsive; scheduling liveness check...');
    setTimeout(() => {
      verifyWindowHealthy('unresponsive', true).catch(() => {});
    }, 8000);
  });

  mainWindow.on('blur', () => {
    lastBlurAt = Date.now();
  });

  mainWindow.on('focus', () => {
    if (isQuitting || process.env.MASTERBRAIN_E2E_SCRIPT) return;
    // After sitting in background > 20s (or overnight), verify renderer + core are healthy & repaint compositor
    const idleMs = lastBlurAt > 0 ? Date.now() - lastBlurAt : 0;
    if (idleMs > 20000) {
      verifyWindowHealthy('focus-after-idle', true).catch(() => {});
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.invalidate(); } catch {}
    }
  });

  mainWindow.on('restore', () => {
    if (isQuitting || process.env.MASTERBRAIN_E2E_SCRIPT) return;
    verifyWindowHealthy('restore', true).catch(() => {});
  });

  mainWindow.on('show', () => {
    if (isQuitting || process.env.MASTERBRAIN_E2E_SCRIPT) return;
    if (lastBlurAt > 0 && Date.now() - lastBlurAt > 15000) {
      verifyWindowHealthy('show', false).catch(() => {});
    }
  });

  mainWindow.loadURL(getAppURL());

  // Run post-hydration memory trim once initial React mount + /api/workspace fetches settle (~850ms)
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      try {
        await session.defaultSession.clearCache();
        if (typeof session.defaultSession.clearCodeCaches === 'function') {
          await session.defaultSession.clearCodeCaches({});
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('jetlite:trim-renderer');
          await mainWindow.webContents
            .executeJavaScript(
              'fetch("/api/system/gc", { method: "POST", headers: { "X-JetLite-Token": window.jetlite?.token || "" } }).catch(() => {}); if (typeof window.gc === "function") { window.gc(); window.gc(); } true;'
            )
            .catch(() => {});
        }
        if (typeof global.gc === 'function') {
          global.gc();
          global.gc();
        }
      } catch {}

      // Optional automated E2E regression suite hook (used by tests/e2e_electron_runner.js)
      if (process.env.MASTERBRAIN_E2E_SCRIPT && fs.existsSync(process.env.MASTERBRAIN_E2E_SCRIPT)) {
        const e2eMod = require(path.resolve(process.env.MASTERBRAIN_E2E_SCRIPT));
        if (typeof e2eMod.run === 'function') {
          e2eMod.run({ app, mainWindow, corePort, sessionToken, computePrivateMemoryMB, verifyWindowHealthy, recoverRenderer });
        }
      }
    }, 850);
  });

  mainWindow.on('close', () => {
    if (!mainWindow || mainWindow.isDestroyed() || process.env.MASTERBRAIN_E2E_SCRIPT) return;
    try {
      const isMaximized = mainWindow.isMaximized();
      const b = mainWindow.getNormalBounds();
      fs.writeFileSync(boundsFile, JSON.stringify({ ...b, isMaximized }), 'utf8');
    } catch {}
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Measure real OS Active Private Working Set (matching Windows Task Manager / macOS Activity Monitor / Linux Private_Dirty)
// without double-counting shared read-only Chromium ELF pages or Zygote COW pages across processes.
function computePrivateMemoryMB() {
  const metrics = app.getAppMetrics();
  let privateKB = 0;

  for (const m of metrics) {
    if (process.platform === 'linux' && m.pid) {
      try {
        const rollup = fs.readFileSync(`/proc/${m.pid}/smaps_rollup`, 'utf8');
        const match = rollup.match(/^Private_Dirty:\s+(\d+)\s+kB/m);
        if (match) {
          privateKB += Number(match[1]) || 0;
          continue;
        }
      } catch {}
      try {
        const statm = fs.readFileSync(`/proc/${m.pid}/statm`, 'utf8').trim().split(/\s+/);
        const residentPages = Number(statm[1]) || 0;
        const sharedPages = Number(statm[2]) || 0;
        const anonKB = Math.max(0, residentPages - sharedPages) * 4;
        if (anonKB > 0) {
          privateKB += anonKB;
          continue;
        }
      } catch {}
    }
    const pb = m.memory?.privateBytes;
    if (typeof pb === 'number' && pb > 0) {
      privateKB += pb;
    } else {
      // Fallback when privateBytes is unavailable: exclude shared read-only binary pages
      privateKB += Math.round((m.memory?.workingSetSize || 0) * 0.34);
    }
  }

  const mb = Math.max(1, Math.round(privateKB / 1024));
  return { electronMB: mb, privateMB: mb };
}

// ==================== IPC HANDLERS ====================

ipcMain.handle('dialog:openFolder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:openFile', async (_event, filters) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || undefined,
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('theme:set', (_event, opts) => {
  const dark = opts?.dark !== false;
  nativeTheme.themeSource = dark ? 'dark' : 'light';
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setBackgroundColor(opts?.bgColor || (dark ? '#0e1015' : '#e6eaf2'));
      if (typeof mainWindow.setTitleBarOverlay === 'function') {
        mainWindow.setTitleBarOverlay({
          color: opts?.bgColor || (dark ? '#14171e' : '#f4f6fb'),
          symbolColor: opts?.symbolColor || (dark ? '#cfd6e6' : '#1e2533'),
          height: 29,
        });
      }
    } catch {}
  }
});

ipcMain.handle('window:control', (_event, action) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (action === 'minimize') mainWindow.minimize();
  else if (action === 'maximize') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  } else if (action === 'close') mainWindow.close();
});

let lastExternalURL = '';

ipcMain.handle('shell:openExternal', async (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    lastExternalURL = url;
    if (process.env.MASTERBRAIN_E2E_SCRIPT) {
      return { ok: true, url, interceptedByE2E: true };
    }
    await shell.openExternal(url);
    return { ok: true, url };
  }
  return { ok: false };
});

ipcMain.handle('shell:lastExternalUrl', () => lastExternalURL);

ipcMain.handle('ai:openAuthWindow', async (_event, payload) => {
  const url = typeof payload === 'string' ? payload : payload?.url;
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false };
  lastExternalURL = url;
  if (process.env.MASTERBRAIN_E2E_SCRIPT) {
    return { ok: true, url, interceptedByE2E: true };
  }
  // Always open provider consoles & web UIs in the user's OS default browser so Cloudflare, OAuth,
  // Volcengine, Aliyun, DeepSeek, and MiniMax never block embedded WebViews and reuse existing browser sessions!
  await shell.openExternal(url);
  return { ok: true, url };
});

let persistentAiWins = new Map();
ipcMain.handle('ai:openPersistentWebSession', async (_event, payload) => {
  const url = typeof payload === 'string' ? payload : payload?.url;
  const title = (typeof payload === 'object' && payload?.title) ? payload.title : 'MASTERBRAIN AI Desktop Session';
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false };
  lastExternalURL = url;
  if (process.env.MASTERBRAIN_E2E_SCRIPT) {
    return { ok: true, url, interceptedByE2E: true };
  }
  const key = new URL(url).origin;
  const existing = persistentAiWins.get(key);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return { ok: true, url, reused: true };
  }
  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    title,
    backgroundColor: '#0a0e16',
    autoHideMenuBar: true,
    webPreferences: {
      partition: 'persist:masterbrain-ai-web',
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setUserAgent(CLEAN_CHROME_UA);
  win.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
    if (!/^https?:\/\//i.test(popupUrl)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 560,
        height: 740,
        autoHideMenuBar: true,
        backgroundColor: '#0a0e16',
        webPreferences: {
          partition: 'persist:masterbrain-ai-web',
          contextIsolation: true,
          nodeIntegration: false,
        },
      },
    };
  });
  win.webContents.on('did-create-window', (childWin) => {
    try { childWin.webContents.setUserAgent(CLEAN_CHROME_UA); } catch {}
  });
  win.loadURL(url);
  win.on('closed', () => persistentAiWins.delete(key));
  persistentAiWins.set(key, win);
  return { ok: true, url };
});

ipcMain.handle('metrics:memory', () => {
  return computePrivateMemoryMB();
});

ipcMain.handle('metrics:trim', async () => {
  try {
    await session.defaultSession.clearCache();
    if (typeof session.defaultSession.clearCodeCaches === 'function') {
      await session.defaultSession.clearCodeCaches({});
    }
  } catch {}
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('jetlite:trim-renderer');
      await mainWindow.webContents.executeJavaScript('if (typeof window.gc === "function") { window.gc(); window.gc(); } true;');
    }
    if (typeof global.gc === 'function') {
      global.gc();
      global.gc();
    }
  } catch {}
  return computePrivateMemoryMB();
});

ipcMain.handle('update:quitAndInstall', () => {
  if (!process.env.MASTERBRAIN_E2E_SCRIPT) {
    isQuitting = true;
    setTimeout(() => app.quit(), 120);
  }
  return { ok: true };
});

ipcMain.handle('app:verifyHealth', async () => {
  return verifyWindowHealthy('ipc', true);
});

ipcMain.handle('app:reloadWindow', async () => {
  return recoverRenderer('manual-reload', false);
});

const CLEAN_CHROME_UA =
  process.platform === 'darwin'
    ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
    : process.platform === 'win32'
      ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
      : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'webview') {
    try {
      contents.setUserAgent(CLEAN_CHROME_UA);
    } catch {}
    contents.setWindowOpenHandler(({ url }) => {
      if (!/^https?:\/\//i.test(url)) {
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 740,
          autoHideMenuBar: true,
          backgroundColor: '#0a0e16',
          webPreferences: {
            partition: 'persist:masterbrain-ai-web',
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    });
    contents.on('did-create-window', (childWin) => {
      try {
        childWin.webContents.setUserAgent(CLEAN_CHROME_UA);
      } catch {}
    });
  }
});

// Recover smoothly if GPU or NetworkService child process dies during OS sleep / driver reset
app.on('child-process-gone', (_event, details) => {
  if (isQuitting || process.env.MASTERBRAIN_E2E_SCRIPT) return;
  if (details.reason === 'clean-exit') return;
  console.warn(`[masterbrain] Child process gone (${details.type}, reason=${details.reason}); verifying window health...`);
  setTimeout(() => {
    verifyWindowHealthy(`child-gone:${details.type}`, true).catch(() => {});
  }, 400);
});

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  pendingOpenPath = filePath;
});

app.whenReady().then(async () => {
  try {
    try {
      session.defaultSession.setSpellCheckerEnabled(false);
    } catch {}
    const cliArg = process.argv.find((a, i) => i >= (app.isPackaged ? 1 : 2) && !a.startsWith('-') && fs.existsSync(a) && !process.env.MASTERBRAIN_E2E_SCRIPT);
    await startCoreBackend(pendingOpenPath || cliArg || '');
    if (process.platform === 'darwin') {
      buildAppMenu();
    } else {
      Menu.setApplicationMenu(null);
    }
    createWindow();

    // macOS / Windows overnight sleep-wake & screen-unlock compositor/renderer self-healing!
    if (!process.env.MASTERBRAIN_E2E_SCRIPT && powerMonitor) {
      powerMonitor.on('resume', () => {
        setTimeout(() => {
          verifyWindowHealthy('power-resume', true).catch(() => {});
        }, 500);
      });
      powerMonitor.on('unlock-screen', () => {
        setTimeout(() => {
          verifyWindowHealthy('unlock-screen', true).catch(() => {});
        }, 400);
      });
    }
  } catch (err) {
    dialog.showErrorBox('MASTERBRAIN Core Startup Error', String(err));
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && corePort > 0) {
    createWindow();
  } else if (!process.env.MASTERBRAIN_E2E_SCRIPT && mainWindow && !mainWindow.isDestroyed()) {
    verifyWindowHealthy('activate', false).catch(() => {});
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  terminateCore();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
