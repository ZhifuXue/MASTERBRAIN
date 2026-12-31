/**
 * MASTERBRAIN Real Desktop Electron E2E Regression Suite
 * Loaded directly by desktop/main.js when MASTERBRAIN_E2E_SCRIPT points to this file.
 * Exercises the real Chromium renderer + Go native core + OS Private Working Set metrics.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run({ app, mainWindow, corePort, sessionToken, computePrivateMemoryMB, verifyWindowHealthy }) {
  const results = [];
  const consoleErrors = [];
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'masterbrain-e2e-'));

  mainWindow.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 3 && !/ResizeObserver|favicon/i.test(message)) {
      consoleErrors.push(message);
    }
  });

  mainWindow.webContents.on('render-process-gone', (_ev, details) => {
    console.error('  [FATAL] Renderer process gone:', JSON.stringify(details));
    app.exit(1);
  });

  const evalInPage = (js, timeoutMs = 8000) =>
    Promise.race([
      mainWindow.webContents.executeJavaScript(js, true),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`evalInPage timed out after ${timeoutMs}ms: ${js.slice(0, 90)}`)), timeoutMs)
      ),
    ]);

  async function waitForSelector(selector, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = await evalInPage(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
      if (found) return true;
      await sleep(120);
    }
    throw new Error(`Timed out waiting for selector: ${selector}`);
  }

  async function step(id, name, fn) {
    try {
      await fn();
      console.log(`  [PASS] ${id}: ${name}`);
      results.push({ id, name, ok: true });
    } catch (err) {
      console.error(`  [FAIL] ${id}: ${name} -> ${err.message || err}`);
      results.push({ id, name, ok: false, error: String(err.message || err) });
    }
  }

  try {
    await sleep(150);

    // TC-080: Brand, HD Vector Logo & Welcome Screen
    await step('TC-080', 'MASTERBRAIN Window Title & Ultra-HD Vector BrandLogo', async () => {
      await waitForSelector('[data-testid="ide-menubar"]');
      const info = await evalInPage(`({
        title: document.title,
        logoCount: document.querySelectorAll('svg[aria-label="MASTERBRAIN Logo"]').length,
        hasNewProjBtn: Boolean(document.querySelector('[data-testid="welcome-new-project-btn"]')),
        hasCloneBtn: Boolean(document.querySelector('[data-testid="welcome-git-clone-btn"]')),
      })`);
      if (!info.title.includes('MASTERBRAIN')) throw new Error(`Expected MASTERBRAIN title, got ${info.title}`);
      if (info.logoCount < 2) throw new Error(`Expected >=2 HD MASTERBRAIN SVG logos (menubar + welcome), got ${info.logoCount}`);
      if (!info.hasNewProjBtn || !info.hasCloneBtn) throw new Error('Missing Welcome New Project or Git Clone card');
    });

    // TC-081: Cold-Boot Private Working Set Memory Gate (<100MB before heavy Monaco loads) & Dark MenuBar
    await step('TC-081', 'Dark Mode MenuBar Contrast & Cold-Boot <100MB Memory Gate', async () => {
      const rgb = await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="ide-menubar"]');
        const bg = getComputedStyle(el).backgroundColor;
        const m = bg.match(/\\d+/g) || [255, 255, 255];
        return m.slice(0, 3).map(Number);
      })()`);
      if (Math.max(...rgb) > 60) {
        throw new Error(`MenuBar background in dark mode is too bright: rgb(${rgb.join(',')})`);
      }

      await evalInPage(`window.jetlite?.trimMemory ? window.jetlite.trimMemory() : Promise.resolve()`).catch(() => {});
      await sleep(80);
      const mem = computePrivateMemoryMB();
      const coreMetrics = await evalInPage(`fetch('/api/system/gc', { method: 'POST', headers: { 'X-JetLite-Token': window.jetlite?.token || '' } }).then(r => r.json())`);
      const totalColdMB = Math.round((mem.privateMB + (coreMetrics.activeMB || 0)) * 10) / 10;
      console.log(`    -> Cold-Boot Memory: Total=${totalColdMB}MB (Electron Private=${mem.privateMB}MB + Go Core=${(coreMetrics.activeMB || 0).toFixed(1)}MB)`);
      if (totalColdMB > 100) {
        throw new Error(`Cold-boot memory exceeded 100MB target: ${totalColdMB}MB`);
      }
      if (process.env.MASTERBRAIN_CAPTURE_DIR) {
        fs.mkdirSync(process.env.MASTERBRAIN_CAPTURE_DIR, { recursive: true });
        const shot = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(process.env.MASTERBRAIN_CAPTURE_DIR, '01-welcome-cyber.png'), shot.toPNG());
      }
    });

    // TC-082: File -> New Project Wizard (Java Maven)
    await step('TC-082', 'File -> New Project... Scaffolds Java Maven Project & Opens Entry File', async () => {
      await evalInPage(`document.querySelector('[data-testid="menubar-file"]').click()`);
      await waitForSelector('[data-testid="menu-action-new-project"]');
      await evalInPage(`document.querySelector('[data-testid="menu-action-new-project"]').click()`);
      await waitForSelector('[data-testid="new-project-modal"]');

      const projLoc = path.join(tmpRoot, 'projects');
      fs.mkdirSync(projLoc, { recursive: true });

      await evalInPage(`(() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setVal('[data-testid="new-project-name-input"]', 'e2e-maven-app');
        setVal('[data-testid="new-project-location-input"]', ${JSON.stringify(projLoc)});
      })()`);
      await sleep(150);
      await evalInPage(`document.querySelector('[data-testid="new-project-create-btn"]').click()`);

      // Wait for Monaco editor to lazy-load and open Main.java
      await waitForSelector('.monaco-editor .margin-view-overlays .line-numbers', 10000);
      await sleep(450);
      if (!fs.existsSync(path.join(projLoc, 'e2e-maven-app', 'pom.xml'))) {
        throw new Error('pom.xml was not created on disk by New Project Wizard');
      }
    });

    // TC-083 & TC-084: Git Commit + Monaco Gutter Line-Number Click -> Instant Git Blame Popover
    await step('TC-084', 'Clicking Monaco Gutter Line Number Renders Git Blame Popover Card', async () => {
      const repoDir = path.join(tmpRoot, 'projects', 'e2e-maven-app');
      execFileSync('git', ['config', 'user.name', 'Masterbrain Tester'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.email', 'tester@masterbrain.dev'], { cwd: repoDir });
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-m', 'feat: initial maven scaffold'], { cwd: repoDir });

      // Simulate left-button mousedown directly on a Monaco gutter line-number DOM element!
      await evalInPage(`(() => {
        const lns = Array.from(document.querySelectorAll('.monaco-editor .margin-view-overlays .line-numbers'));
        const ln = lns.find((el) => el.getBoundingClientRect().width > 0) || lns[0];
        if (!ln) throw new Error('Monaco .line-numbers element not found');
        const rect = ln.getBoundingClientRect();
        ln.dispatchEvent(new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          clientX: rect.left + Math.max(4, rect.width / 2),
          clientY: rect.top + Math.max(4, rect.height / 2),
        }));
      })()`);

      await waitForSelector('[data-testid="git-line-blame-popover"]', 6000);
      await sleep(400);
      const blameText = await evalInPage(`document.querySelector('[data-testid="git-line-blame-popover"]').innerText`);
      if (!blameText.includes('Masterbrain Tester') || !blameText.includes('initial maven scaffold')) {
        throw new Error(`Blame popover missing author or commit message: ${blameText}`);
      }
    });

    // TC-085: File -> Settings... (Authentic IntelliJ Tree Settings + Maven settings.xml)
    await step('TC-085', 'File -> Settings... Opens IntelliJ Tree Settings With Maven settings.xml Config', async () => {
      await evalInPage(`document.querySelector('[data-testid="menubar-file"]').click()`);
      await waitForSelector('[data-testid="menu-action-open-settings"]');
      await evalInPage(`document.querySelector('[data-testid="menu-action-open-settings"]').click()`);
      await waitForSelector('[data-testid="intellij-settings-modal"]');
      await evalInPage(`document.querySelector('[data-testid="settings-nav-maven"]').click()`);
      await waitForSelector('[data-testid="maven-settings-path-input"]');
      await evalInPage(`document.querySelector('[data-testid="settings-ok-btn"]').click()`);
      await sleep(250);
    });

    // TC-086: Top-Right Run Configuration Creator & Editor
    await step('TC-086', 'Top-Right Run Configuration Widget Creates & Persists Custom Config', async () => {
      await evalInPage(`(() => {
        const drop = document.querySelector('[data-testid="topbar-run-config-dropdown"]');
        const add = document.querySelector('[data-testid="topbar-add-run-config-btn"]');
        if (add) add.click();
        else if (drop) drop.click();
      })()`);
      const hasPopover = await evalInPage(`Boolean(document.querySelector('[data-testid="run-config-popover"]'))`);
      if (hasPopover) {
        await evalInPage(`document.querySelector('[data-testid="run-config-popover"] button').click()`);
      }
      await waitForSelector('[data-testid="run-config-modal"]');
      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="run-config-name-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, 'E2E Custom Runner');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(100);
      await evalInPage(`document.querySelector('[data-testid="run-config-save-btn"]').click()`);
      let topbarLabel = '';
      for (let i = 0; i < 20; i++) {
        await sleep(200);
        topbarLabel = await evalInPage(`document.querySelector('[data-testid="topbar-run-config-dropdown"]')?.innerText || ''`);
        if (topbarLabel.includes('E2E Custom Runner')) break;
      }
      if (!topbarLabel.includes('E2E Custom Runner')) {
        const modalStillOpen = await evalInPage(`document.querySelector('[data-testid="run-config-modal"]')?.innerText || ''`);
        throw new Error(`Expected topbar run dropdown to show 'E2E Custom Runner', got '${topbarLabel}'${modalStillOpen ? ` (modal still open: ${modalStillOpen.slice(0, 200)})` : ''}`);
      }
    });

    // TC-083b: File -> New File... (Custom NewItemModal, zero window.prompt)
    await step('TC-083', 'File -> New File... Opens Custom NewItemModal Without Native Prompt', async () => {
      await evalInPage(`document.querySelector('[data-testid="menubar-file"]').click()`);
      await waitForSelector('[data-testid="menu-action-new-file"]');
      await evalInPage(`document.querySelector('[data-testid="menu-action-new-file"]').click()`);
      await waitForSelector('[data-testid="new-item-name-input"]');
      await evalInPage(`document.querySelectorAll('.modal-backdrop').forEach((b) => b.click())`);
      await sleep(150);
    });

    // TC-087: File -> Get from Version Control (Git Clone Modal)
    await step('TC-087', 'File -> Get from Version Control Opens GitCloneModal', async () => {
      await evalInPage(`document.querySelector('[data-testid="menubar-file"]').click()`);
      await waitForSelector('[data-testid="menu-action-git-clone"]');
      await evalInPage(`document.querySelector('[data-testid="menu-action-git-clone"]').click()`);
      await waitForSelector('[data-testid="git-clone-url-input"]');
      await evalInPage(`document.querySelectorAll('.modal-backdrop').forEach((b) => b.click())`);
      await sleep(150);
    });

    // TC-088: Database Connection Modal — MySQL #1 + 1-Click JDBC URL Auto-Parser
    await step('TC-088', 'Database New Connection Defaults to MySQL (#1) & Auto-Parses Pasted MySQL JDBC URL', async () => {
      await evalInPage(`document.querySelector('[title*="Database Client"]').click()`);
      await waitForSelector('[data-testid="db-new-conn-btn"]', 8000);
      await evalInPage(`document.querySelector('[data-testid="db-new-conn-btn"]').click()`);
      await waitForSelector('[data-testid="db-driver-select"]');

      const drvState = await evalInPage(`(() => {
        const sel = document.querySelector('[data-testid="db-driver-select"]');
        return { value: sel.value, firstOption: sel.options[0]?.value };
      })()`);
      if (drvState.firstOption !== 'mysql' || drvState.value !== 'mysql') {
        throw new Error(`Expected MySQL at #1 and selected by default, got ${JSON.stringify(drvState)}`);
      }

      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="db-paste-url-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, 'jdbc:mysql://dbadmin:Secret99@10.88.1.25:3307/master_orders?useSSL=false');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(250);

      const parsedFields = await evalInPage(`({
        host: document.querySelector('[data-testid="db-host-input"]')?.value,
        port: document.querySelector('[data-testid="db-port-input"]')?.value,
        db: document.querySelector('[data-testid="db-database-input"]')?.value,
        user: document.querySelector('[data-testid="db-user-input"]')?.value,
      })`);
      if (
        parsedFields.host !== '10.88.1.25' ||
        parsedFields.port !== '3307' ||
        parsedFields.db !== 'master_orders' ||
        parsedFields.user !== 'dbadmin'
      ) {
        throw new Error(`MySQL URL auto-fill mismatch: ${JSON.stringify(parsedFields)}`);
      }
      await evalInPage(`document.querySelector('.modal-backdrop')?.click()`);
      await sleep(150);
    });

    // TC-089: AI Hub Live Model Dropdown & External Provider Browser Redirect
    await step('TC-089', 'AI Hub Live Model Dropdown & System Browser Console Redirect', async () => {
      await waitForSelector('[data-testid="ai-model-dropdown-trigger"]');
      await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-trigger"]').click()`);
      await waitForSelector('[data-testid="ai-model-dropdown-menu"]');
      const menuText = await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-menu"]').innerText`);
      if (!menuText || menuText.length < 5) {
        throw new Error('AI model dropdown menu rendered empty');
      }
      // Close dropdown & test external link button
      await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-trigger"]').click()`);
      await waitForSelector('[data-testid="ai-open-console-btn"]');
      await evalInPage(`document.querySelector('[data-testid="ai-open-console-btn"]').click()`);
      await sleep(150);
    });

    // TC-090: Embedded Terminal Tab Delete / Close Panel Fix
    await step('TC-090', 'Embedded Terminal Mounts XTerm & Deleting Last Tab Cleanly Closes Bottom Panel', async () => {
      await evalInPage(`document.querySelector('[title*="内置终端"]').click()`);
      await waitForSelector('.bottom-panel .xterm', 8000);
      await sleep(300);
      // Click the tab close button (`关闭并销毁此终端会话`)
      await evalInPage(`document.querySelector('[title*="关闭并销毁此终端会话"]').click()`);
      await sleep(250);
      const stillOpen = await evalInPage(`Boolean(document.querySelector('.bottom-panel'))`);
      if (stillOpen) {
        throw new Error('Closing the last terminal tab respawned instead of closing the bottom panel!');
      }
    });

    // TC-092: Cyber-Minimalist Labeled Activity Docks & 1-Click Categorized Feature Matrix Hub
    await step('TC-092', 'Labeled Activity Docks & 1-Click All-Features Matrix Hub', async () => {
      const labelCount = await evalInPage(`document.querySelectorAll('.ide-rail .rail-label').length`);
      if (labelCount < 12) {
        throw new Error(`Expected >=12 labeled activity dock buttons across left & right rails, got ${labelCount}`);
      }
      await waitForSelector('[data-testid="topbar-feature-hub-btn"]');
      await evalInPage(`document.querySelector('[data-testid="topbar-feature-hub-btn"]').click()`);
      await waitForSelector('[data-testid="feature-matrix-modal"]', 6000);
      const cardCount = await evalInPage(`document.querySelectorAll('.cyber-feature-card').length`);
      if (cardCount < 25) {
        throw new Error(`Expected >=25 categorized feature cards in FeatureMatrixModal, got ${cardCount}`);
      }
      if (process.env.MASTERBRAIN_CAPTURE_DIR) {
        await sleep(180);
        const shot = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(process.env.MASTERBRAIN_CAPTURE_DIR, '02-feature-hub-cyber.png'), shot.toPNG());
      }
      await evalInPage(`document.querySelector('.modal-backdrop')?.click()`);
      await sleep(150);
    });

    // TC-093: WebStorm Live Preview & JetBrains Markdown / Mermaid Split Preview Studio
    await step('TC-093', 'Markdown Split Preview (GFM + TOC + Mermaid SVG) & WebStorm Live HTML/Viewport Preview', async () => {
      const repoDir = path.join(tmpRoot, 'projects', 'e2e-maven-app');
      const mdPath = path.join(repoDir, 'PREVIEW_GUIDE.md');
      const htmlPath = path.join(repoDir, 'web-demo.html');

      fs.writeFileSync(
        mdPath,
        [
          '# MASTERBRAIN Live Architecture Spec',
          '',
          '> [!TIP]',
          '> Zero-save real-time GFM + offline Mermaid vector rendering under 100MB RAM.',
          '',
          '## Pipeline Flow',
          '',
          '```mermaid',
          'flowchart LR',
          '  A["Monaco Editor"] --> B["140ms Live AST"]',
          '  B --> C["Mermaid SVG + WebStorm Sandbox"]',
          '```',
          '',
          '## Release Checklist',
          '- [x] Pure-Go Native Core (<18MB)',
          '- [ ] WebStorm Responsive Viewport Bar',
          '',
          '| Engine | Mode | Latency |',
          '| :--- | :---: | ---: |',
          '| Markdown + Mermaid | Split | < 5ms |',
          '| WebStorm HTML/CSS/JS | Live Buffer | 140ms |',
          '',
        ].join('\n'),
        'utf8'
      );

      fs.writeFileSync(
        htmlPath,
        [
          '<!doctype html>',
          '<html><head><meta charset="utf-8" />',
          '<style>body{margin:0;padding:24px;background:#090d16;color:#e6edf7;font-family:system-ui;}',
          '.card{border:1px solid rgba(92,232,255,0.35);border-radius:12px;padding:18px;background:rgba(16,23,38,0.9);}',
          '.badge{color:#5ce8ff;font-size:12px;font-weight:700;letter-spacing:0.1em;}</style></head>',
          '<body><div class="card"><div class="badge">WEBSTORM LIVE PREVIEW</div>',
          '<h2>Cyber-Minimalist Hot Reload Ready</h2><p>Responsive Viewport + Built-in JS Console Bridge.</p></div>',
          '<script>console.log("WebStorm preview mounted");</script></body></html>',
        ].join('\n'),
        'utf8'
      );

      // Ensure Project Tree panel is visible on left rail and refresh tree
      await evalInPage(`(() => {
        if (!document.querySelector('[data-testid="project-new-file-btn"]')) {
          document.querySelector('[title*="工程文件树"]')?.click();
        }
      })()`);
      await waitForSelector('[title="Refresh"]', 5000);
      await evalInPage(`document.querySelector('[title="Refresh"]').click()`);
      await sleep(300);

      // 1. Open PREVIEW_GUIDE.md -> Auto-activates Split Mode (Code + Markdown Live Preview + Mermaid SVG)
      const mdSel = `[data-tree-path=${JSON.stringify(mdPath)}]`;
      await waitForSelector(mdSel, 6000);
      await evalInPage(`document.querySelector(${JSON.stringify(mdSel)}).click()`);

      await waitForSelector('[data-testid="editor-preview-switcher"]', 8000);
      await waitForSelector('[data-testid="markdown-live-preview"]', 8000);
      await waitForSelector('[data-testid="md-mermaid-diagram"] svg', 6000);

      // Open collapsible TOC outline and verify headings + Mermaid nodes rendered
      await evalInPage(`document.querySelector('[data-testid="md-toc-toggle-btn"]').click()`);
      await waitForSelector('[data-testid="md-toc-sidebar"]', 4000);
      const mdCheck = await evalInPage(`(() => {
        const root = document.querySelector('[data-testid="markdown-live-preview"]');
        const svg = document.querySelector('[data-testid="md-mermaid-diagram"] svg');
        return {
          text: root?.innerText || '',
          hasSvg: Boolean(svg),
          checkboxes: root ? root.querySelectorAll('input[type="checkbox"]').length : 0,
        };
      })()`);
      if (!mdCheck.hasSvg || mdCheck.checkboxes < 2 || !mdCheck.text.includes('MASTERBRAIN Live Architecture Spec')) {
        throw new Error(`Markdown live preview assertion failed: ${JSON.stringify(mdCheck)}`);
      }

      if (process.env.MASTERBRAIN_CAPTURE_DIR) {
        await sleep(220);
        const shotMd = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(process.env.MASTERBRAIN_CAPTURE_DIR, '03-markdown-mermaid-split.png'), shotMd.toPNG());
      }

      // 2. Open web-demo.html -> Auto-activates Split Mode with WebStorm Live HTML Preview & Viewport Switcher
      const htmlSel = `[data-tree-path=${JSON.stringify(htmlPath)}]`;
      await waitForSelector(htmlSel, 5000);
      await evalInPage(`document.querySelector(${JSON.stringify(htmlSel)}).click()`);

      await waitForSelector('[data-testid="webstorm-live-preview"]', 8000);
      await waitForSelector('[data-testid="preview-viewport-bar"]', 6000);
      await waitForSelector('[data-testid="webstorm-preview-iframe"]', 6000);
      await sleep(300);

      // Switch 3-mode switcher to pure Preview mode and back to Split mode
      await evalInPage(`document.querySelector('[data-testid="preview-mode-preview"]').click()`);
      await sleep(150);
      await evalInPage(`document.querySelector('[data-testid="preview-mode-split"]').click()`);
      await sleep(180);

      if (process.env.MASTERBRAIN_CAPTURE_DIR) {
        const shotWeb = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(process.env.MASTERBRAIN_CAPTURE_DIR, '04-webstorm-live-preview.png'), shotWeb.toPNG());
      }

      // Also verify Right Activity Dock Web Preview button works
      await waitForSelector('[data-testid="right-rail-webpreview-btn"]');
      await evalInPage(`document.querySelector('[data-testid="right-rail-webpreview-btn"]').click()`);
      await waitForSelector('[data-testid="webstorm-live-preview"]', 5000);
    });

    // TC-094: Seamless Auto-Update Center (Dual Version+Timestamp Check, Portal Redirect & Non-Destructive Session Snapshot)
    await step('TC-094', 'Seamless Auto-Update Center Modal, Portal Link & Open-Tabs Session Snapshot Preservation', async () => {
      await waitForSelector('[data-testid="status-update-btn"]');
      await evalInPage(`document.querySelector('[data-testid="status-update-btn"]').click()`);
      await waitForSelector('[data-testid="update-center-modal"]', 6000);
      await waitForSelector('[data-testid="update-reason-badge"]');
      await waitForSelector('[data-testid="update-preserve-guarantee"]');

      const modalText = await evalInPage(`document.querySelector('[data-testid="update-center-modal"]').innerText`);
      if (!modalText.includes('双重比对') || !modalText.includes('100% 无感升级与配置状态保护')) {
        throw new Error(`UpdateCenterModal missing dual-comparison or zero-data-loss guarantee text: ${modalText}`);
      }

      // Verify .modal-header flexbox keeps title and close button strictly on the same horizontal row (zero wrap)
      const headerAlign = await evalInPage(`(() => {
        const hdr = document.querySelector('[data-testid="update-center-modal"] .modal-header');
        const kids = hdr ? Array.from(hdr.children) : [];
        if (kids.length < 2) return { ok: false, deltaY: 999 };
        const r0 = kids[0].getBoundingClientRect();
        const r1 = kids[kids.length - 1].getBoundingClientRect();
        const c0 = r0.top + r0.height / 2;
        const c1 = r1.top + r1.height / 2;
        return { ok: Math.abs(c0 - c1) <= 10, deltaY: Math.round(Math.abs(c0 - c1)) };
      })()`);
      if (!headerAlign.ok) {
        throw new Error(`Modal header close button wrapped onto a second line (center deltaY=${headerAlign.deltaY}px)`);
      }

      // Click Evergreen-8B /masterbrain official download portal button (intercepted safely by E2E shell handler)
      await waitForSelector('[data-testid="update-open-portal-btn"]');
      await evalInPage(`document.querySelector('[data-testid="update-open-portal-btn"]').click()`);
      await sleep(150);

      if (process.env.MASTERBRAIN_CAPTURE_DIR) {
        const shotUpd = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(process.env.MASTERBRAIN_CAPTURE_DIR, '05-seamless-update-center.png'), shotUpd.toPNG());
      }

      // Verify open tabs & active project were automatically persisted to /api/workspace/session
      await sleep(1250);
      const savedSession = await evalInPage(
        `fetch('/api/workspace/session', { headers: { 'X-JetLite-Token': window.jetlite?.token || '' } }).then(r => r.json())`
      );
      if (!savedSession?.activeWorkspace || !Array.isArray(savedSession?.openTabs) || savedSession.openTabs.length < 2) {
        throw new Error(`Expected open tabs & activeWorkspace persisted in /api/workspace/session, got ${JSON.stringify(savedSession)}`);
      }

      // Dismiss UpdateCenterModal using universal Escape key shortcut!
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(180);
      const stillOpen = await evalInPage(`Boolean(document.querySelector('[data-testid="update-center-modal"]'))`);
      if (stillOpen) {
        throw new Error('Pressing Escape failed to close UpdateCenterModal');
      }
    });

    // TC-095: 3-Theme Ergonomics & Polar Light Selected-Row Contrast Verification
    await step('TC-095', 'Polar Light / Tactical Onyx / Cyber Carbon Theme Contrast & Selected Row Readability', async () => {
      // Switch back to an open code/markdown file tab and cycle to Polar Light theme (darcula -> islands-dark -> intellij-light)
      await evalInPage(`(() => {
        const firstTab = document.querySelector('.tabbar .tab-item');
        if (firstTab) firstTab.click();
      })()`);
      await sleep(120);
      const themeBtnSel = '[data-testid="topbar-theme-btn"]';
      await waitForSelector(themeBtnSel);
      await evalInPage(`document.querySelector(${JSON.stringify(themeBtnSel)}).click()`);
      await sleep(160);
      await evalInPage(`document.querySelector(${JSON.stringify(themeBtnSel)}).click()`);
      // Flush software compositor paint frames under headless Xvfb
      await evalInPage(`new Promise((resolve) => {
        document.body.offsetHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 180)));
      })`);
      await sleep(250);

      const lightCheck = await evalInPage(`(() => {
        const attr = document.documentElement.getAttribute('data-theme');
        const topbarBg = getComputedStyle(document.querySelector('.ide-topbar')).backgroundColor;
        const bgNums = (topbarBg.match(/\\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
        const selRowSpan = document.querySelector('.side-panel .tree-row.selected span:nth-child(3)') || document.querySelector('.side-panel .tree-row span:nth-child(3)');
        const fg = selRowSpan ? getComputedStyle(selRowSpan).color : 'rgb(0,0,0)';
        const nums = (fg.match(/\\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
        return {
          attr,
          topbarBg,
          bgAvg: Math.round((bgNums[0] + bgNums[1] + bgNums[2]) / 3),
          fg,
          avgChannel: Math.round((nums[0] + nums[1] + nums[2]) / 3),
        };
      })()`);
      if (lightCheck.attr !== 'intellij-light' || lightCheck.bgAvg < 220) {
        throw new Error(`Expected Polar Light theme active with bright topbar, got ${JSON.stringify(lightCheck)}`);
      }
      // In Polar Light theme, selected row text MUST NEVER be white (rgb(255,255,255) -> avg 255); must be crisp dark/ocean cyan (avg < 150)
      if (lightCheck.avgChannel > 160) {
        throw new Error(`Selected tree item text in Polar Light theme has low contrast (${lightCheck.fg})`);
      }

      if (process.env.MASTERBRAIN_CAPTURE_DIR) {
        const shotLight = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(process.env.MASTERBRAIN_CAPTURE_DIR, '06-polar-light-theme.png'), shotLight.toPNG());
      }

      // Restore default Cyber Carbon (darcula) theme
      await evalInPage(`document.querySelector(${JSON.stringify(themeBtnSel)}).click()`);
      await sleep(150);
    });

    // TC-096: IntelliJ Compact Middle Packages, Project Model Banner, Build Button & AI Desktop Sync Drawer
    await step('TC-096', 'IntelliJ Compact Middle Packages, Project Model Banner, Build Button & AI Desktop Auth Sync', async () => {
      // 1. Add nested Java package com/jd/intl/core/track/TrackApplication.java + macOS .DS_Store noise in current Maven project
      const repoDir = path.join(tmpRoot, 'projects', 'e2e-maven-app');
      const deepPkgDir = path.join(repoDir, 'src', 'main', 'java', 'com', 'jd', 'intl', 'core', 'track');
      fs.mkdirSync(deepPkgDir, { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'src', 'main', 'java', 'com', 'jd', '.DS_Store'), 'junk');
      fs.writeFileSync(
        path.join(deepPkgDir, 'TrackApplication.java'),
        'package com.jd.intl.core.track;\n\n@SpringBootApplication\npublic class TrackApplication {\n  public static void main(String[] args) {}\n}\n'
      );

      // Verify /api/fs/tree?compact=true compacts com/jd/intl/core/track cleanly even with .DS_Store noise
      const compactRes = await evalInPage(`(async () => {
        const javaRoot = ${JSON.stringify(path.join(repoDir, 'src', 'main', 'java'))};
        const r = await fetch('/api/fs/tree?compact=true&path=' + encodeURIComponent(javaRoot), {
          headers: { 'X-JetLite-Token': window.jetlite?.token || '' }
        }).then(x => x.json());
        const model = await fetch('/api/project/model', {
          headers: { 'X-JetLite-Token': window.jetlite?.token || '' }
        }).then(x => x.json());
        return { nodes: r, model };
      })()`);
      const hasTrackTarget = (compactRes?.model?.runTargets || []).some((rt) => String(rt.name || '').includes('TrackApplication'));
      if (!hasTrackTarget) {
        throw new Error(`Expected auto-discovered TrackApplication run target in /api/project/model, got ${JSON.stringify(compactRes?.model?.runTargets)}`);
      }
      const javaNodes = compactRes?.nodes || [];
      const comNode = javaNodes.find((n) => n.name === 'com');
      if (!comNode) {
        throw new Error(`Expected 'com' directory under src/main/java, got ${JSON.stringify(javaNodes)}`);
      }
      const comChildren = await evalInPage(`fetch('/api/fs/tree?compact=true&path=' + encodeURIComponent(${JSON.stringify(comNode.path)}), {
        headers: { 'X-JetLite-Token': window.jetlite?.token || '' }
      }).then(x => x.json())`);
      const jdCompacted = (comChildren || []).find((n) => n.displayName === 'jd.intl.core.track' && n.compacted);
      if (!jdCompacted) {
        throw new Error(`Expected compacted package 'jd.intl.core.track', got ${JSON.stringify(comChildren)}`);
      }

      // 2. Verify ProjectTreePanel shows Project Model banner, Build Project button, Compact toggle & Topbar Git branch widget
      await waitForSelector('[data-testid="project-compact-toggle"]');
      await waitForSelector('[data-testid="project-model-banner"]');
      await waitForSelector('[data-testid="project-compile-btn"]');
      await waitForSelector('[data-testid="topbar-build-project-btn"]');
      await waitForSelector('[data-testid="topbar-git-branch-widget"]');

      // 3. Verify AI Assistant right panel Desktop Sync Drawer & Zero-Key Session toggle button
      await waitForSelector('[data-testid="ai-desktop-sync-btn"]');
      await waitForSelector('[data-testid="ai-mode-desktop-web"]');
      await evalInPage(`document.querySelector('[data-testid="ai-desktop-sync-btn"]').click()`);
      await waitForSelector('[data-testid="ai-desktop-sync-drawer"]', 6000);
      await sleep(250);
      const syncDrawerText = await evalInPage(`document.querySelector('[data-testid="ai-desktop-sync-drawer"]').innerText`);
      if (!syncDrawerText.includes('本机桌面 AI 应用')) {
        throw new Error(`Expected desktop AI sync drawer content, got: ${syncDrawerText}`);
      }
      // Close drawer cleanly before final memory trim
      await evalInPage(`document.querySelector('[data-testid="ai-desktop-sync-btn"]').click()`);
      await sleep(120);
    });

    // TC-097: 1-Click IntelliJ / DataGrip Database Config Import & Edit Connection UI
    await step('TC-097', 'Database Panel 1-Click IntelliJ/DataGrip Import (.idea/dataSources.xml + .local.xml) & Edit UI', async () => {
      const repoDir = path.join(tmpRoot, 'projects', 'e2e-maven-app');
      const ideaDir = path.join(repoDir, '.idea');
      fs.mkdirSync(ideaDir, { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'intellij_local.db'), '');
      fs.writeFileSync(
        path.join(ideaDir, 'dataSources.xml'),
        `<?xml version="1.0" encoding="UTF-8"?>
<project version="4"><component name="DataSourceManagerImpl">
  <data-source source="LOCAL" name="IntelliJ Local SQLite" uuid="e2e-ds-0">
    <jdbc-url>jdbc:sqlite:$PROJECT_DIR$/intellij_local.db</jdbc-url>
  </data-source>
  <data-source source="LOCAL" name="IntelliJ Orders DB" uuid="e2e-ds-1">
    <jdbc-url>jdbc:mysql://127.0.0.1:3307/orders_prod?useSSL=false</jdbc-url>
  </data-source>
</component></project>`
      );
      fs.writeFileSync(
        path.join(ideaDir, 'dataSources.local.xml'),
        `<?xml version="1.0" encoding="UTF-8"?>
<project version="4"><component name="dataSourceStorageLocal">
  <data-source name="IntelliJ Orders DB" uuid="e2e-ds-1">
    <user-name>idea_admin</user-name>
    <read-only>true</read-only>
  </data-source>
</component></project>`
      );

      // Open Database tab via right activity dock button
      await evalInPage(`(() => {
        const btns = Array.from(document.querySelectorAll('.ide-rail-right .rail-btn'));
        const dbBtn = btns.find((b) => b.textContent && b.textContent.includes('数据'));
        if (!dbBtn) throw new Error('Database right-rail button not found');
        dbBtn.click();
      })()`);
      await waitForSelector('[data-testid="db-import-jetbrains-btn"]', 6000);
      await evalInPage(`document.querySelector('[data-testid="db-import-jetbrains-btn"]').click()`);
      await sleep(350);

      const dbCheck = await evalInPage(`(() => {
        const opts = Array.from(document.querySelectorAll('select.select option')).map((o) => o.textContent || '');
        const hasSQLite = opts.some((t) => t.includes('IntelliJ Local SQLite'));
        const hasMySQL = opts.some((t) => t.includes('IntelliJ Orders DB'));
        const hasEditBtn = Boolean(document.querySelector('[data-testid="db-edit-conn-btn"]'));
        return { hasSQLite, hasMySQL, hasEditBtn, opts };
      })()`);
      if (!dbCheck.hasSQLite || !dbCheck.hasMySQL || !dbCheck.hasEditBtn) {
        throw new Error(`Expected IntelliJ SQLite & MySQL DBs imported + edit button visible, got ${JSON.stringify(dbCheck)}`);
      }
    });

    // TC-098: Authentic IntelliJ Project Tree Empty-Dir Parity, Full JetBrains Right-Click Menu, Copy/Paste & Maven IntelliJ Sync
    await step('TC-098', 'IntelliJ Tree Empty-Dir Parity, Full IntelliJ/PyCharm/WebStorm Right-Click Menu, Copy/Paste & Maven Sync UI', async () => {
      const repoDir = path.join(tmpRoot, 'projects', 'e2e-maven-app');
      const infraBase = path.join(repoDir, 'src', 'main', 'java', 'com', 'jd', 'intl', 'core', 'track', 'infra');
      fs.mkdirSync(path.join(infraBase, 'cache'), { recursive: true });
      fs.mkdirSync(path.join(infraBase, 'aftersale'), { recursive: true });
      fs.writeFileSync(
        path.join(infraBase, 'aftersale', 'OrderApi.java'),
        'package com.jd.intl.core.track.infra.aftersale;\npublic interface OrderApi {}\n'
      );

      // Verify backend empty-dir hasChildren=false for 'cache' and hasChildren=true for 'aftersale'
      const infraKids = await evalInPage(`fetch('/api/fs/tree?compact=true&path=' + encodeURIComponent(${JSON.stringify(infraBase)}), {
        headers: { 'X-JetLite-Token': window.jetlite?.token || '' }
      }).then(r => r.json())`);
      const cacheNode = (infraKids || []).find((n) => n.name === 'cache');
      const aftersaleNode = (infraKids || []).find((n) => n.name === 'aftersale');
      if (!cacheNode || cacheNode.hasChildren !== false) {
        throw new Error(`Expected empty package 'cache' to report hasChildren=false, got ${JSON.stringify(cacheNode)}`);
      }
      if (!aftersaleNode || aftersaleNode.hasChildren !== true) {
        throw new Error(`Expected non-empty package 'aftersale' to report hasChildren=true, got ${JSON.stringify(aftersaleNode)}`);
      }

      // Ensure left Project panel is open (only click if not already active so we don't toggle it closed!)
      await evalInPage(`(() => {
        const projBtn = document.querySelector('.ide-rail .rail-btn');
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('[data-tree-rel="src"]', 4000);

      const ctxInfo = await evalInPage(`(() => {
        const srcRow = document.querySelector('[data-tree-rel="src"]');
        if (!srcRow) return false;
        srcRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 180 }));
        return true;
      })()`);
      if (!ctxInfo) throw new Error('Failed to trigger right-click on src');
      await waitForSelector('[data-testid="project-context-menu"]', 4000);

      const menuCheck = await evalInPage(`(() => {
        const ids = [
          'ctx-submenu-new', 'ctx-cut', 'ctx-copy', 'ctx-paste', 'ctx-duplicate',
          'ctx-submenu-copy-path', 'ctx-find-in-files', 'ctx-submenu-git',
          'ctx-submenu-open-in', 'ctx-submenu-mark-dir', 'ctx-submenu-ai',
        ];
        const missing = ids.filter((id) => !document.querySelector('[data-testid="' + id + '"]'));
        return { missing, text: document.querySelector('[data-testid="project-context-menu"]')?.innerText || '' };
      })()`);
      if (menuCheck.missing.length > 0) {
        throw new Error(`Missing JetBrains context-menu items: ${menuCheck.missing.join(', ')}`);
      }

      // Copy & Paste pom.xml via right-click menu and confirm pomCopy.xml created on disk!
      await evalInPage(`(() => {
        const pomRow = document.querySelector('[data-tree-rel="pom.xml"]');
        if (!pomRow) throw new Error('pom.xml row not found');
        pomRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 220 }));
      })()`);
      await waitForSelector('[data-testid="ctx-copy"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="ctx-copy"]').click()`);
      await sleep(120);
      await evalInPage(`(() => {
        const pomRow = document.querySelector('[data-tree-rel="pom.xml"]');
        pomRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 220 }));
      })()`);
      await waitForSelector('[data-testid="ctx-paste"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="ctx-paste"]').click()`);
      await sleep(300);
      if (!fs.existsSync(path.join(repoDir, 'pomCopy.xml'))) {
        throw new Error('Expected right-click Copy + Paste on pom.xml to create pomCopy.xml');
      }

      // Open Settings -> Maven and verify 1-click "从本机 IntelliJ 同步" button renders and works cleanly
      await evalInPage(`document.querySelector('[data-testid="menubar-file"]').click()`);
      await waitForSelector('[data-testid="menu-action-open-settings"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="menu-action-open-settings"]').click()`);
      await waitForSelector('[data-testid="intellij-settings-modal"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="settings-nav-maven"]')?.click()`);
      await waitForSelector('[data-testid="maven-sync-jetbrains-btn"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="maven-sync-jetbrains-btn"]').click()`);
      await sleep(300);
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(150);
    });

    // TC-099: Full AI 2026 Model Catalogs, Codex/Claude/Antigravity Desktop Bridge Card, MySQL #1, Redis & Elasticsearch DB UI
    await step('TC-099', 'AI 2026 Models, Desktop Bridge Card, MySQL #1 & Native Redis/Elasticsearch DB UI', async () => {
      // Open AI Hub on right rail
      await evalInPage(`(() => {
        const aiBtn = document.querySelector('[data-testid="right-rail-ai-btn"]') || Array.from(document.querySelectorAll('.ide-rail-right .rail-btn')).find(b => /AI/i.test(b.textContent || b.title || ''));
        if (aiBtn && !aiBtn.classList.contains('active')) aiBtn.click();
      })()`);
      await waitForSelector('[data-testid="ai-provider-select"]', 5000);

      // Verify Desktop/CLI providers + Anthropic + Gemini + LM Studio exist and CLI group is first
      const aiCheck = await evalInPage(`(() => {
        const sel = document.querySelector('[data-testid="ai-provider-select"]');
        const groups = Array.from(sel.querySelectorAll('optgroup')).map(g => g.label);
        const vals = Array.from(sel.options).map(o => o.value);
        return { groups, vals };
      })()`);
      for (const reqId of ['claude', 'codex', 'antigravity', 'anthropic', 'gemini', 'lmstudio', 'deepseek', 'doubao', 'minimax']) {
        if (!aiCheck.vals.includes(reqId)) {
          throw new Error(`Missing AI provider ${reqId} in dropdown: ${JSON.stringify(aiCheck.vals)}`);
        }
      }
      if (!aiCheck.groups[0] || !aiCheck.groups[0].includes('Claude / Codex / Antigravity')) {
        throw new Error(`Expected Desktop/CLI optgroup first, got: ${JSON.stringify(aiCheck.groups)}`);
      }

      // Switch to Codex Desktop / CLI and verify Desktop Bridge Card + flagship models (gpt-5.3-codex, gpt-5.4)
      await evalInPage(`(() => {
        const sel = document.querySelector('[data-testid="ai-provider-select"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'codex');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitForSelector('[data-testid="ai-desktop-bridge-card"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-trigger"]').click()`);
      await waitForSelector('[data-testid="ai-model-dropdown-menu"]', 4000);
      const codexModelsText = await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-menu"]').innerText`);
      if (!codexModelsText.includes('gpt-5.3-codex') || !codexModelsText.includes('gpt-5.4')) {
        throw new Error(`Expected flagship Codex models in dropdown, got: ${codexModelsText.slice(0, 300)}`);
      }
      // Close model dropdown
      await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-trigger"]').click()`);

      // Switch to Database panel -> open New Connection modal
      await evalInPage(`(() => {
        const dbBtn = Array.from(document.querySelectorAll('.rail-btn')).find(b => /Database|数据库/i.test(b.title || b.textContent || ''));
        if (dbBtn) dbBtn.click();
      })()`);
      await waitForSelector('[data-testid="db-new-conn-btn"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-new-conn-btn"]').click()`);
      await waitForSelector('[data-testid="db-engine-pills"]', 4000);

      // Assert MySQL is #1 in both engine pills and <select>, and Redis + Elasticsearch are present
      const dbMeta = await evalInPage(`(() => {
        const pills = Array.from(document.querySelectorAll('[data-testid="db-engine-pills"] button')).map(b => b.getAttribute('data-testid'));
        const sel = document.querySelector('[data-testid="db-driver-select"]');
        const opts = Array.from(sel.options).map(o => o.value);
        return { pills, opts, val: sel.value };
      })()`);
      if (dbMeta.pills[0] !== 'db-engine-pill-mysql' || dbMeta.opts[0] !== 'mysql' || dbMeta.val !== 'mysql') {
        throw new Error(`Expected MySQL as #1 default engine, got ${JSON.stringify(dbMeta)}`);
      }
      if (!dbMeta.opts.includes('redis') || !dbMeta.opts.includes('elasticsearch')) {
        throw new Error(`Expected redis & elasticsearch in driver select, got ${JSON.stringify(dbMeta.opts)}`);
      }

      // Test 1-click Redis URL paste auto-fill
      await evalInPage(`(() => {
        const inp = document.querySelector('[data-testid="db-paste-url-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'redis://:topsecret@10.0.0.8:6380/3');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(250);
      const redisFilled = await evalInPage(`({
        driver: document.querySelector('[data-testid="db-driver-select"]').value,
        host: document.querySelector('[data-testid="db-host-input"]').value,
        port: document.querySelector('[data-testid="db-port-input"]').value,
        db: document.querySelector('[data-testid="db-database-input"]').value,
        pass: document.querySelector('[data-testid="db-pass-input"]').value,
      })`);
      if (redisFilled.driver !== 'redis' || redisFilled.host !== '10.0.0.8' || redisFilled.port !== '6380' || redisFilled.db !== '3' || redisFilled.pass !== 'topsecret') {
        throw new Error(`Redis URL auto-fill mismatch: ${JSON.stringify(redisFilled)}`);
      }

      // Test 1-click Elasticsearch URL paste auto-fill
      await evalInPage(`(() => {
        const inp = document.querySelector('[data-testid="db-paste-url-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'es://elastic:espass@10.0.0.9:9200/orders');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(250);
      const esFilled = await evalInPage(`({
        driver: document.querySelector('[data-testid="db-driver-select"]').value,
        host: document.querySelector('[data-testid="db-host-input"]').value,
        port: document.querySelector('[data-testid="db-port-input"]').value,
        db: document.querySelector('[data-testid="db-database-input"]').value,
        user: document.querySelector('[data-testid="db-user-input"]').value,
        pass: document.querySelector('[data-testid="db-pass-input"]').value,
      })`);
      if (esFilled.driver !== 'elasticsearch' || esFilled.host !== '10.0.0.9' || esFilled.port !== '9200' || esFilled.db !== 'orders' || esFilled.user !== 'elastic' || esFilled.pass !== 'espass') {
        throw new Error(`Elasticsearch URL auto-fill mismatch: ${JSON.stringify(esFilled)}`);
      }

      // Close modal
      await evalInPage(`document.querySelector('.modal-backdrop')?.click()`);
      await sleep(150);
    });

    // TC-100: Long-Idle White-Screen Self-Healing Watchdog (macOS Sleep/Wake & Blank-DOM Recovery)
    await step('TC-100', 'Long-Idle White-Screen Prevention & Automatic Blank-DOM Self-Healing Watchdog', async () => {
      if (typeof verifyWindowHealthy !== 'function') {
        throw new Error('verifyWindowHealthy watchdog was not exposed from desktop/main.js');
      }
      // 1. Live healthy DOM should report healthy without reloading
      const okCheck = await verifyWindowHealthy('e2e-healthy', true);
      if (!okCheck || okCheck.healthy !== true || okCheck.recovered !== false) {
        throw new Error(`Expected healthy check before blank simulation, got ${JSON.stringify(okCheck)}`);
      }
      // 2. Simulate an overnight white-screen / unmounted React root (#root empty)
      await evalInPage(`(() => { const r = document.getElementById('root'); if (r) r.innerHTML = ''; })()`);
      await sleep(80);
      // 3. Trigger the exact same sleep-wake / focus health watchdog used on macOS resume
      const healed = await verifyWindowHealthy('e2e-simulated-whitescreen', true);
      if (!healed || healed.healthy !== false || healed.recovered !== true) {
        throw new Error(`Expected watchdog to detect blank DOM and auto-recover, got ${JSON.stringify(healed)}`);
      }
      // 4. Confirm the IDE reloaded cleanly back to an interactive MenuBar & StatusBar
      await waitForSelector('[data-testid="ide-menubar"]', 10000);
      await waitForSelector('[data-testid="status-mem-indicator"]', 10000);
      await sleep(300);
    });

    // TC-101: IntelliJ-Grade Java Interface & Method Go-to-Implementation + Clickable ↓ / ↑ Gutter Icons
    await step('TC-101', 'Java Interface & Method Go-to-Implementation + Clickable ↓/↑ Gutter Icons', async () => {
      const navProj = path.join(tmpRoot, 'intl-track-nav-e2e');
      const gwDir = path.join(navProj, 'intl-track-domain', 'src', 'main', 'java', 'com', 'jd', 'intl', 'track', 'standard', 'gateway');
      const implDir = path.join(navProj, 'intl-track-infra', 'src', 'main', 'java', 'com', 'jd', 'intl', 'track', 'standard', 'gateway', 'impl');
      fs.mkdirSync(gwDir, { recursive: true });
      fs.mkdirSync(implDir, { recursive: true });

      const gwPath = path.join(gwDir, 'StandardTrackMilestoneGateway.java');
      const implPath = path.join(implDir, 'StandardTrackMilestoneGatewayImpl.java');
      fs.writeFileSync(gwPath, [
        'package com.jd.intl.track.standard.gateway;',
        '',
        'public interface StandardTrackMilestoneGateway {',
        '    Object getById(Long milestoneId);',
        '}',
        '',
      ].join('\n'));
      fs.writeFileSync(implPath, [
        'package com.jd.intl.track.standard.gateway.impl;',
        '',
        'import com.jd.intl.track.standard.gateway.StandardTrackMilestoneGateway;',
        '',
        'public class StandardTrackMilestoneGatewayImpl',
        '        implements StandardTrackMilestoneGateway {',
        '    @Override',
        '    public Object getById(Long milestoneId) {',
        '        return milestoneId;',
        '    }',
        '}',
        '',
      ].join('\n'));

      // Open workspace and open StandardTrackMilestoneGateway.java via Go backend + Quick Search / Tree
      const openOk = await evalInPage(`(async () => {
        const tok = window.jetlite?.token || '';
        const r = await fetch('/api/workspace/open', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-JetLite-Token': tok },
          body: JSON.stringify({ path: ${JSON.stringify(navProj)} })
        });
        return r.ok;
      })()`);
      if (!openOk) throw new Error('Failed to open navProj workspace');
      // Reload UI cleanly so active workspace & session reflect navProj
      await mainWindow.webContents.reloadIgnoringCache();
      await waitForSelector('[data-testid="ide-menubar"]', 10000);
      await sleep(400);

      // Open StandardTrackMilestoneGateway.java via IntelliJ Cmd+Shift+O (Go to File)
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true, ctrlKey: true, shiftKey: true, bubbles: true }))`);
      await waitForSelector('.modal-box input', 5000);
      await evalInPage(`(() => {
        const inp = document.querySelector('.modal-box input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'StandardTrackMilestoneGateway.java');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(500);
      await evalInPage(`(() => {
        const row = Array.from(document.querySelectorAll('.modal-box .tree-row')).find(r => (r.textContent || '').includes('StandardTrackMilestoneGateway.java'));
        if (!row) throw new Error('Could not find StandardTrackMilestoneGateway.java in Search Everywhere');
        row.click();
      })()`);

      // Wait for Monaco editor and BOTH ↓ gutter icons (interface line + getById method line!)
      await waitForSelector('.monaco-editor .mb-gutter-impl-down', 8000);
      await sleep(250);
      const downCount = await evalInPage(`document.querySelectorAll('.monaco-editor .mb-gutter-impl-down').length`);
      if (downCount < 2) {
        throw new Error(`Expected >= 2 ↓ gutter implementation icons (interface + getById), got ${downCount}`);
      }

      // Click the 2nd ↓ gutter icon (getById method line) using real Electron mouse click coordinates
      const downPos = await evalInPage(`(() => {
        const els = Array.from(document.querySelectorAll('.monaco-editor .mb-gutter-impl-down'));
        const sorted = els.map(el => ({ el, r: el.getBoundingClientRect() })).sort((a, b) => a.r.top - b.r.top);
        const target = sorted[sorted.length - 1];
        return { x: Math.round(target.r.left + target.r.width / 2), y: Math.round(target.r.top + target.r.height / 2) };
      })()`);
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: downPos.x, y: downPos.y, button: 'left', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: downPos.x, y: downPos.y, button: 'left', clickCount: 1 });

      // Assert tab jumped straight to StandardTrackMilestoneGatewayImpl.java and renders ↑ super gutter icons!
      await waitForSelector('.monaco-editor .mb-gutter-impl-up', 8000);
      await sleep(250);
      const jumpedInfo = await evalInPage(`({
        activeTab: document.querySelector('.tab-item.active')?.textContent || '',
        upCount: document.querySelectorAll('.monaco-editor .mb-gutter-impl-up').length,
      })`);
      if (!jumpedInfo.activeTab.includes('StandardTrackMilestoneGatewayImpl.java') || jumpedInfo.upCount < 2) {
        throw new Error(`Expected jump to StandardTrackMilestoneGatewayImpl.java with >=2 ↑ icons, got ${JSON.stringify(jumpedInfo)}`);
      }

      // Click the 2nd ↑ gutter icon (getById override) to verify instant round-trip jump back to interface!
      const upPos = await evalInPage(`(() => {
        const els = Array.from(document.querySelectorAll('.monaco-editor .mb-gutter-impl-up'));
        const sorted = els.map(el => ({ el, r: el.getBoundingClientRect() })).sort((a, b) => a.r.top - b.r.top);
        const target = sorted[sorted.length - 1];
        return { x: Math.round(target.r.left + target.r.width / 2), y: Math.round(target.r.top + target.r.height / 2) };
      })()`);
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: upPos.x, y: upPos.y, button: 'left', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: upPos.x, y: upPos.y, button: 'left', clickCount: 1 });
      await waitForSelector('.monaco-editor .mb-gutter-impl-down', 8000);
      const backTab = await evalInPage(`document.querySelector('.tab-item.active')?.textContent || ''`);
      if (!backTab.includes('StandardTrackMilestoneGateway.java')) {
        throw new Error(`Expected round-trip ↑ jump back to StandardTrackMilestoneGateway.java, got ${backTab}`);
      }
    });

    // TC-102: Live Zero-Key Dynamic AI Model Discovery (Gemini 4+ / Claude 5+ / GPT-6+), Force-Refresh & Custom Future Model Selection
    await step('TC-102', 'Live Zero-Key Dynamic Model Pull (Gemini 4+), Force-Refresh & Custom Model Entry', async () => {
      // Open AI Hub on right rail
      await evalInPage(`(() => {
        const aiBtn = document.querySelector('[data-testid="right-rail-ai-btn"]') || Array.from(document.querySelectorAll('.ide-rail-right .rail-btn')).find(b => /AI/i.test(b.textContent || b.title || ''));
        if (aiBtn && !aiBtn.classList.contains('active')) aiBtn.click();
      })()`);
      await waitForSelector('[data-testid="ai-provider-select"]', 5000);

      // Switch to Antigravity Desktop / CLI (Zero-Key!)
      await evalInPage(`(() => {
        const sel = document.querySelector('[data-testid="ai-provider-select"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'antigravity');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(300);

      // Click the force-refresh "拉取" button and wait for completion
      await evalInPage(`document.querySelector('[data-testid="ai-pull-models-btn"]')?.click()`);
      const pullStart = Date.now();
      while (Date.now() - pullStart < 8000) {
        const busy = await evalInPage(`Boolean(document.querySelector('[data-testid="ai-pull-models-btn"]')?.disabled)`);
        if (!busy) break;
        await sleep(150);
      }

      // Open model dropdown and verify Gemini 4 models + sync status appear
      await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-trigger"]').click()`);
      await waitForSelector('[data-testid="ai-model-dropdown-menu"]', 5000);
      const menuInfo = await evalInPage(`({
        text: document.querySelector('[data-testid="ai-model-dropdown-menu"]').innerText,
        status: document.querySelector('[data-testid="ai-models-sync-status"]')?.innerText || '',
        pill: document.querySelector('[data-testid="ai-model-live-pill"]')?.innerText || '',
      })`);
      if (!menuInfo.text.includes('gemini-4-neon') || !menuInfo.text.includes('gemini-4-carbon')) {
        throw new Error(`Expected Gemini 4 models (gemini-4-neon, gemini-4-carbon) in Antigravity dropdown, got: ${menuInfo.text.slice(0, 400)}`);
      }
      if (!menuInfo.status) {
        throw new Error(`Expected live sync status line in model dropdown, got empty`);
      }

      // Verify user can also type ANY brand-new future model ID and select it via Enter
      await evalInPage(`(() => {
        const inp = document.querySelector('[data-testid="ai-model-dropdown-menu"] input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'gemini-5-future-test');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await sleep(250);
      const selectedTrigger = await evalInPage(`document.querySelector('[data-testid="ai-model-dropdown-trigger"]').innerText`);
      if (!selectedTrigger.includes('gemini-5-future-test')) {
        throw new Error(`Expected custom future model gemini-5-future-test selected, got: ${selectedTrigger}`);
      }
    });

    // TC-103: Git Commit Panel — Checked Unversioned Files Diff & AI Message Generation
    await step('TC-103', 'Git Commit Panel Checked Unversioned Files Generate Commit Message', async () => {
      const gitProj = path.join(tmpRoot, 'git-unversioned-commit-e2e');
      fs.mkdirSync(gitProj, { recursive: true });
      execFileSync('git', ['init'], { cwd: gitProj });
      execFileSync('git', ['config', 'user.name', 'E2E User'], { cwd: gitProj });
      execFileSync('git', ['config', 'user.email', 'e2e@masterbrain.dev'], { cwd: gitProj });
      fs.writeFileSync(path.join(gitProj, 'README.md'), '# Repo\n');
      execFileSync('git', ['add', 'README.md'], { cwd: gitProj });
      execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: gitProj });

      // Create 3 Unversioned Files matching the exact user screenshot scenario
      fs.writeFileSync(path.join(gitProj, 'TRD-customer-experience-QA.md'), '# 客户体验 QA 方案\n\n新增体验回归清单。\n');
      fs.writeFileSync(path.join(gitProj, 'TRD-scrap-new-node-QA.md'), '# 报废新节点 QA 文档\n\n补充新节点流转规则。\n');
      fs.writeFileSync(path.join(gitProj, 'ducc-track-i18n.json'), '{"skip": true}\n');

      const opened = await evalInPage(`(async () => {
        const tok = window.jetlite?.token || '';
        const r = await fetch('/api/workspace/open', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-JetLite-Token': tok },
          body: JSON.stringify({ path: ${JSON.stringify(gitProj)} })
        });
        return r.ok;
      })()`);
      if (!opened) throw new Error('Failed to open gitProj workspace');
      await mainWindow.webContents.reloadIgnoringCache();
      await waitForSelector('[data-testid="ide-menubar"]', 10000);
      await sleep(350);

      // Switch left dock to Git Commit panel
      await evalInPage(`(() => {
        const btn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => /Commit|Git|提交/i.test(b.title || b.textContent || ''));
        if (!btn) throw new Error('Git Commit rail button not found');
        btn.click();
      })()`);
      await waitForSelector('[data-testid="git-ai-commit-btn"]', 6000);
      await waitForSelector('[data-testid="git-untracked-toggle"]', 6000);

      // Authentic IntelliJ UX: Unversioned Files MUST start collapsed by default!
      const initialCollapsed = await evalInPage(`({
        expanded: document.querySelector('[data-testid="git-untracked-toggle"]')?.getAttribute('aria-expanded'),
        visibleCheckboxes: document.querySelectorAll('[data-testid="git-file-checkbox"][data-file-path="TRD-customer-experience-QA.md"]').length,
      })`);
      if (initialCollapsed.expanded !== 'false' || initialCollapsed.visibleCheckboxes !== 0) {
        throw new Error(`Expected Unversioned Files collapsed by default, got ${JSON.stringify(initialCollapsed)}`);
      }

      // Click to expand Unversioned Files cleanly
      await evalInPage(`document.querySelector('[data-testid="git-untracked-toggle"]').click()`);
      await waitForSelector('[data-testid="git-file-checkbox"][data-file-path="TRD-customer-experience-QA.md"]', 6000);

      // Check ONLY the 2 TRD-*.md unversioned files (leave ducc-track-i18n.json unchecked)
      await evalInPage(`(() => {
        for (const p of ['TRD-customer-experience-QA.md', 'TRD-scrap-new-node-QA.md']) {
          const cb = document.querySelector('[data-testid="git-file-checkbox"][data-file-path="' + p + '"]');
          if (!cb) throw new Error('Missing checkbox for ' + p);
          if (!cb.checked) cb.click();
        }
      })()`);
      await sleep(150);

      // Click "AI Message" and wait for commit textarea to populate
      await evalInPage(`document.querySelector('[data-testid="git-ai-commit-btn"]').click()`);
      const start = Date.now();
      let draft = '';
      while (Date.now() - start < 8000) {
        draft = await evalInPage(`document.querySelector('[data-testid="git-commit-textarea"]')?.value || ''`);
        if (draft.trim().length > 0) break;
        await sleep(150);
      }
      const noticeText = await evalInPage(`document.querySelector('[data-testid="git-commit-notice"]')?.innerText || ''`);
      if (!draft.trim() || noticeText.includes('No diff changes found')) {
        throw new Error(`Expected commit message generated for checked unversioned files, got draft=${JSON.stringify(draft)}, notice=${JSON.stringify(noticeText)}`);
      }
      if (!draft.includes('TRD-customer-experience-QA') || !draft.includes('TRD-scrap-new-node-QA') || draft.includes('ducc-track-i18n.json')) {
        throw new Error(`Expected commit draft scoped to the 2 checked TRD docs only, got: ${draft}`);
      }
    });

    // TC-104: Mature Flagship UI Polish, Gutter Right-Click Git Blame, Silky Nav History, Tab Context Menu & Zero-Overlap Menus
    await step('TC-104', 'Mature UI Theme, Gutter Right-Click Git Blame, Back/Forward Nav & Tab/Commit Context Menus', async () => {
      // 1. Verify mature architectural theme palette (no cyberpunk neon cyan primary accent)
      const palette = await evalInPage(`(() => {
        const cs = getComputedStyle(document.documentElement);
        return {
          accent: cs.getPropertyValue('--accent').trim().toLowerCase(),
          canvas: cs.getPropertyValue('--bg-canvas').trim().toLowerCase(),
        };
      })()`);
      if (palette.accent === '#00c8e6' || palette.canvas === '#05070b') {
        throw new Error(`Expected mature graphite/cobalt theme, still found legacy neon palette: ${JSON.stringify(palette)}`);
      }

      // 2. Verify right-click context menu on Git Commit file row & Escape dismissal
      const gitRowPos = await evalInPage(`(() => {
        const row = document.querySelector('[data-testid="git-file-row"]');
        if (!row) return null;
        const r = row.getBoundingClientRect();
        return { x: Math.round(r.left + 48), y: Math.round(r.top + r.height / 2) };
      })()`);
      if (!gitRowPos) throw new Error('Expected visible git-file-row for right-click menu verification');
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: gitRowPos.x, y: gitRowPos.y, button: 'right', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: gitRowPos.x, y: gitRowPos.y, button: 'right', clickCount: 1 });
      await waitForSelector('[data-testid="git-file-context-menu"]', 4000);
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(150);

      // 3. Open committed README.md and switch to Code mode so Monaco gutter is active
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true, ctrlKey: true, shiftKey: true, bubbles: true }))`);
      await waitForSelector('.modal-box input', 5000);
      await evalInPage(`(() => {
        const inp = document.querySelector('.modal-box input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'README.md');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(350);
      await evalInPage(`(() => {
        const row = Array.from(document.querySelectorAll('.modal-box .tree-row')).find(r => (r.textContent || '').includes('README.md'));
        if (!row) throw new Error('README.md not found in Search Everywhere');
        row.click();
      })()`);
      await waitForSelector('.monaco-editor .margin-view-overlays .line-numbers', 8000);
      await sleep(250);

      // 4. Real right-click on Monaco line-number gutter -> authentic IntelliJ Gutter Context Menu
      const gutterPos = await evalInPage(`(() => {
        const el = document.querySelector('.monaco-editor .margin-view-overlays .line-numbers');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      if (!gutterPos) throw new Error('Monaco line-numbers gutter element not found');
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: gutterPos.x, y: gutterPos.y, button: 'right', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: gutterPos.x, y: gutterPos.y, button: 'right', clickCount: 1 });
      await waitForSelector('[data-testid="editor-gutter-context-menu"]', 5000);

      // Click "Annotate with Git Blame" -> BOTH IntelliJ left-side Blame Gutter Column AND inline blame render!
      await evalInPage(`document.querySelector('[data-testid="gutter-ctx-annotate-blame"]').click()`);
      await waitForSelector('[data-testid="git-blame-gutter-row"]', 6000);
      await waitForSelector('.monaco-editor .git-blame-inline', 6000);
      const blameActive = await evalInPage(`({
        btnActive: Boolean(document.querySelector('[data-testid="editor-blame-toggle-btn"]')?.classList.contains('active')),
        gutterRows: document.querySelectorAll('[data-testid="git-blame-gutter-row"]').length,
        gutterText: document.querySelector('[data-testid="git-blame-gutter-column"]')?.innerText || '',
        inlineCount: document.querySelectorAll('.monaco-editor .git-blame-inline').length,
      })`);
      if (!blameActive.btnActive || blameActive.gutterRows < 1 || !blameActive.gutterText.includes('E2E User') || blameActive.inlineCount < 1) {
        throw new Error(`Expected full-file IntelliJ Git Blame gutter + inline active after right-click, got ${JSON.stringify(blameActive)}`);
      }

      // Right-click on the Blame Gutter Column -> click "查看第 N 行 Git Blame 详情" -> single-line Blame card opens & Esc closes it
      const blameColPos = await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="git-blame-gutter-row"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: blameColPos.x, y: blameColPos.y, button: 'right', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: blameColPos.x, y: blameColPos.y, button: 'right', clickCount: 1 });
      await waitForSelector('[data-testid="gutter-ctx-line-blame"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="gutter-ctx-line-blame"]').click()`);
      await waitForSelector('[data-testid="git-line-blame-popover"]', 5000);
      await sleep(250);
      const lineBlameText = await evalInPage(`document.querySelector('[data-testid="git-line-blame-popover"]')?.innerText || ''`);
      if (!lineBlameText.includes('E2E User')) {
        throw new Error(`Expected line blame popover with author E2E User, got: ${lineBlameText}`);
      }
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(150);

      // Toggle full-file blame off cleanly via right-click on Blame Gutter Column
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: blameColPos.x, y: blameColPos.y, button: 'right', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: blameColPos.x, y: blameColPos.y, button: 'right', clickCount: 1 });
      await waitForSelector('[data-testid="gutter-ctx-annotate-blame"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="gutter-ctx-annotate-blame"]').click()`);
      await sleep(200);
      const blameColGone = await evalInPage(`document.querySelectorAll('[data-testid="git-blame-gutter-column"]').length`);
      if (blameColGone !== 0) {
        throw new Error(`Expected Blame gutter column closed after toggle off, found ${blameColGone}`);
      }

      // 5. Open a 2nd file & verify silky Back/Forward history + Tab right-click context menu + zero-overlap menus
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true, ctrlKey: true, shiftKey: true, bubbles: true }))`);
      await waitForSelector('.modal-box input', 5000);
      await evalInPage(`(() => {
        const inp = document.querySelector('.modal-box input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'TRD-customer-experience-QA.md');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(350);
      await evalInPage(`(() => {
        const row = Array.from(document.querySelectorAll('.modal-box .tree-row')).find(r => (r.textContent || '').includes('TRD-customer-experience-QA.md'));
        if (!row) throw new Error('TRD-customer-experience-QA.md not found');
        row.click();
      })()`);
      await sleep(350);

      // Click topbar Back button -> must return to README.md!
      await evalInPage(`document.querySelector('[data-testid="editor-nav-back-btn"]').click()`);
      await sleep(300);
      const afterBack = await evalInPage(`document.querySelector('.tab-item.active')?.textContent || ''`);
      if (!afterBack.includes('README.md')) {
        throw new Error(`Expected Navigate Back to return to README.md, got ${afterBack}`);
      }

      // Click topbar Forward button -> must return to TRD-customer-experience-QA.md!
      await evalInPage(`document.querySelector('[data-testid="editor-nav-forward-btn"]').click()`);
      await sleep(300);
      const afterFwd = await evalInPage(`document.querySelector('.tab-item.active')?.textContent || ''`);
      if (!afterFwd.includes('TRD-customer-experience-QA.md')) {
        throw new Error(`Expected Navigate Forward to return to TRD-customer-experience-QA.md, got ${afterFwd}`);
      }

      // Right-click active tab -> verify tab-context-menu + verify zero overlap when clicking MenuBar File
      const tabPos = await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="editor-tab-item"].active');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      if (!tabPos) throw new Error('Active editor tab not found');
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: tabPos.x, y: tabPos.y, button: 'right', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: tabPos.x, y: tabPos.y, button: 'right', clickCount: 1 });
      await waitForSelector('[data-testid="tab-context-menu"]', 4000);

      // Clicking MenuBar File MUST automatically close the tab context menu (zero overlapping menus!)
      await evalInPage(`document.querySelector('[data-testid="menubar-file"]').click()`);
      await sleep(180);
      const overlapCount = await evalInPage(`document.querySelectorAll('[data-testid="tab-context-menu"]').length`);
      if (overlapCount !== 0) {
        throw new Error(`Expected tab context menu to close when MenuBar File opens, found ${overlapCount}`);
      }
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(120);

      // Right-click active tab again -> Close Others -> verify only 1 tab remains
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: tabPos.x, y: tabPos.y, button: 'right', clickCount: 1 });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: tabPos.x, y: tabPos.y, button: 'right', clickCount: 1 });
      await waitForSelector('[data-testid="tab-ctx-close-others"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="tab-ctx-close-others"]').click()`);
      await sleep(200);
      const remainingTabs = await evalInPage(`document.querySelectorAll('[data-testid="editor-tab-item"]').length`);
      if (remainingTabs !== 1) {
        throw new Error(`Expected 1 tab remaining after Close Others, got ${remainingTabs}`);
      }
    });

    // TC-105: Silent Background Auto-Update (No Premature Popup While Downloading -> Auto Popup Ready-to-Restart + Skip & Newer Build)
    await step('TC-105', 'Silent Auto-Update: Quiet Background Download -> Proactive Ready-to-Restart Popup + Skip & Newer Build Re-Prompt', async () => {
      await evalInPage(`window.localStorage.removeItem('masterbrain:skippedUpdateKey')`);
      const makeUpdatePayload = (ts, dlState = 'ready', pct = 100) => ({
        localVersion: '2.0.0',
        localCommit: 'local00',
        localBuildTimestamp: 1700000000,
        localBuildTimeISO: '2026-12-01T00:00:00Z',
        portalUrl: 'https://evergreen-8b.vercel.app/masterbrain',
        pollIntervalSeconds: 3600,
        hasUpdate: true,
        reason: 'newer_build_timestamp',
        recommendedKey: 'mac-arm64',
        downloadState: dlState,
        downloadedBuildKey: dlState === 'ready' ? `2.1.0@${ts}` : '',
        downloadedBytes: dlState === 'ready' ? 98000000 : Math.round((98000000 * pct) / 100),
        totalBytes: 98000000,
        progressPct: pct,
        verifiedSha256: dlState === 'ready',
        silentAutoDownload: true,
        silentDownloadActive: dlState === 'downloading',
        readyToRestart: dlState === 'ready',
        preservedDir: '~/.jetlite',
        latestManifest: {
          app: 'MASTERBRAIN',
          version: '2.1.0',
          buildTimestamp: ts,
          buildTimeISO: new Date(ts * 1000).toISOString(),
          commit: 'newbuild1',
          portalUrl: 'https://evergreen-8b.vercel.app/masterbrain',
          preserveUserData: true,
          notes: 'Silent background upgrade test release',
          packages: {
            'mac-arm64': {
              name: 'MASTERBRAIN-2.1.0-mac-arm64.zip',
              url: 'https://evergreen-8b.vercel.app/masterbrain',
              sizeBytes: 98000000,
              sha256: 'abc',
            },
          },
        },
      });

      // 1. While silent download is in progress (downloading 48%) -> modal MUST NOT pop up prematurely!
      await evalInPage(`window.dispatchEvent(new CustomEvent('mb:update-detected', { detail: ${JSON.stringify(makeUpdatePayload(1900000000, 'downloading', 48))} }))`);
      await sleep(260);
      const prematurePopups = await evalInPage(`document.querySelectorAll('[data-testid="update-center-modal"]').length`);
      const dlPillText = await evalInPage(`document.querySelector('[data-testid="topbar-update-btn"]')?.innerText || ''`);
      if (prematurePopups !== 0) {
        throw new Error(`Expected ZERO popup while silent background download is still running, found ${prematurePopups}`);
      }
      if (!dlPillText.includes('静默下载') || !dlPillText.includes('48%')) {
        throw new Error(`Expected topbar update pill to subtly show silent download progress (48%), got: ${dlPillText}`);
      }

      // 2. Once background download finishes & SHA-256 verifies (readyToRestart=true) -> Restart modal MUST proactively pop up!
      await evalInPage(`window.dispatchEvent(new CustomEvent('mb:update-detected', { detail: ${JSON.stringify(makeUpdatePayload(1900000000, 'ready', 100))} }))`);
      await waitForSelector('[data-testid="update-center-modal"]', 5000);
      await waitForSelector('[data-testid="update-ready-staged-banner"]', 4000);
      await waitForSelector('[data-testid="update-apply-restart-btn"]', 4000);
      await waitForSelector('[data-testid="update-skip-version-btn"]', 4000);
      await waitForSelector('[data-testid="update-remind-later-btn"]', 4000);

      const readyCopy = await evalInPage(`({
        cta: document.querySelector('[data-testid="update-apply-restart-btn"]')?.innerText || '',
        later: document.querySelector('[data-testid="update-remind-later-btn"]')?.innerText || '',
        staged: document.querySelector('[data-testid="update-ready-staged-banner"]')?.innerText || '',
      })`);
      if (!readyCopy.cta.includes('重启') || !readyCopy.later.includes('稍后重启') || !readyCopy.staged.includes('SHA-256')) {
        throw new Error(`Expected ready-to-restart modal copy with SHA-256 badge & restart CTA, got: ${JSON.stringify(readyCopy)}`);
      }

      // 3. Click "跳过此版本" -> modal closes and SAME build does not re-pop
      await evalInPage(`document.querySelector('[data-testid="update-skip-version-btn"]').click()`);
      await sleep(200);
      const closedAfterSkip = await evalInPage(`document.querySelectorAll('[data-testid="update-center-modal"]').length`);
      if (closedAfterSkip !== 0) {
        throw new Error(`Expected update modal closed after Skip This Version, found ${closedAfterSkip}`);
      }
      await evalInPage(`window.dispatchEvent(new CustomEvent('mb:update-detected', { detail: ${JSON.stringify(makeUpdatePayload(1900000000, 'ready', 100))} }))`);
      await sleep(250);
      const stayedQuiet = await evalInPage(`document.querySelectorAll('[data-testid="update-center-modal"]').length`);
      if (stayedQuiet !== 0) {
        throw new Error(`Expected skipped build to stay quiet without re-popping, found ${stayedQuiet}`);
      }

      // 4. When an EVEN NEWER build completes silent download -> MUST proactively pop up again!
      await evalInPage(`window.dispatchEvent(new CustomEvent('mb:update-detected', { detail: ${JSON.stringify(makeUpdatePayload(1900003600, 'ready', 100))} }))`);
      await waitForSelector('[data-testid="update-center-modal"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="update-remind-later-btn"]').click()`);
      await sleep(180);
      const readyTopbar = await evalInPage(`document.querySelector('[data-testid="topbar-update-btn"]')?.innerText || ''`);
      if (!readyTopbar.includes('重启升级')) {
        throw new Error(`Expected topbar button to highlight ready-to-restart state after Remind Later, got: ${readyTopbar}`);
      }
      await evalInPage(`window.localStorage.removeItem('masterbrain:skippedUpdateKey')`);
    });

    // TC-106: Mac/Win IntelliJ Parity, Git Working-Tree Editor Sync, AI Commit Sanitization & Code-Reading Jumps
    await step('TC-106', 'Mac/Win Parity, Git Working-Tree Editor Sync, AI Commit Sanitization & Code-Reading Jumps', async () => {
      const httpMod = require('http');
      const apiCall = (urlPath, method = 'GET', body = undefined) =>
        evalInPage(`(async () => {
          const opts = { method: ${JSON.stringify(method)}, headers: { 'X-JetLite-Token': window.jetlite?.token || '' } };
          if (${JSON.stringify(body !== undefined)}) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = ${JSON.stringify(body !== undefined ? JSON.stringify(body) : '')};
          }
          const r = await fetch(${JSON.stringify(urlPath)}, opts);
          const txt = await r.text();
          try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
        })()`);

      const repoDir = path.join(tmpRoot, 'tc106-parity-repo');
      fs.mkdirSync(path.join(repoDir, 'src', 'main', 'java', 'com', 'mb'), { recursive: true });
      fs.mkdirSync(path.join(repoDir, 'src', 'main', 'resources', 'mapper'), { recursive: true });
      const alphaPath = path.join(repoDir, 'Alpha.java');
      const betaPath = path.join(repoDir, 'Beta.java');
      const mapperPath = path.join(repoDir, 'src', 'main', 'java', 'com', 'mb', 'OrderMapper.java');
      const xmlPath = path.join(repoDir, 'src', 'main', 'resources', 'mapper', 'OrderMapper.xml');
      fs.writeFileSync(alphaPath, 'public class Alpha {\n    public int first() {\n        return 1;\n    }\n    public int second() {\n        return 2;\n    }\n}\n');
      fs.writeFileSync(betaPath, 'public class Beta {\n    public int value() {\n        return 10;\n    }\n}\n');
      fs.writeFileSync(mapperPath, 'package com.mb;\npublic interface OrderMapper {\n    String selectOrder(String id);\n}\n');
      fs.writeFileSync(xmlPath, '<mapper namespace="com.mb.OrderMapper">\n  <select id="selectOrder" resultType="string">SELECT 1</select>\n</mapper>\n');

      const gitRun = (args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' }).trim();
      gitRun(['init']);
      gitRun(['config', 'user.name', 'E2E User']);
      gitRun(['config', 'user.email', 'e2e@masterbrain.dev']);
      gitRun(['add', '.']);
      gitRun(['commit', '-m', 'chore: seed tc106']);

      // Stage Beta.java change that will remain UNCHECKED during partial commit
      fs.writeFileSync(betaPath, 'public class Beta {\n    public int value() {\n        return 20;\n    }\n}\n');
      gitRun(['add', 'Beta.java']);

      // Spin up local mock OpenAI-compatible SSE server emitting <think> + preamble + fenced commit message!
      const mockAiSrv = httpMod.createServer((req, res) => {
        if (req.url.endsWith('/chat/completions')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const rawReply = '<think>analyzing alpha diff</think>\nHere is the commit message:\n```text\nfeat(alpha): update first return value\n```\nLet me know if you need more help!';
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: rawReply } }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-commit-model' }] }));
      });
      await new Promise((resolve) => mockAiSrv.listen(0, '127.0.0.1', resolve));
      const mockPort = mockAiSrv.address().port;

      // Modify Alpha.java BEFORE reloading workspace so /api/git/status immediately detects both Alpha.java and staged Beta.java
      const editedAlpha = 'public class Alpha {\n    public int first() {\n        return 99;\n    }\n    public int second() {\n        return 2;\n    }\n}\n';
      fs.writeFileSync(alphaPath, editedAlpha);

      try {
        await apiCall('/api/workspace/open', 'POST', { path: repoDir });
        await apiCall('/api/ai/providers', 'POST', {
          id: 'openai-compat',
          name: 'OpenAI / 自定义兼容 API',
          mode: 'http',
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: 'mock-e2e-key',
          model: 'mock-commit-model',
          requiresKey: false,
        });
        await evalInPage(`window.location.reload()`);
        await sleep(600);
        await waitForSelector('[data-testid="ide-menubar"]', 8000);
        await sleep(600);

        // Ensure AI Hub right panel is open and select openai-compat so AI Message deterministically hits mockAiSrv
        await evalInPage(`(() => {
          let sel = document.querySelector('[data-testid="ai-provider-select"]');
          if (!sel) {
            const aiBtn = document.querySelector('[data-testid="right-rail-ai-btn"]') || Array.from(document.querySelectorAll('.ide-rail-right .rail-btn')).find(b => /AI/i.test(b.textContent || b.title || ''));
            if (aiBtn) aiBtn.click();
          }
        })()`);
        await waitForSelector('[data-testid="ai-provider-select"]', 5000);
        await evalInPage(`(() => {
          const sel = document.querySelector('[data-testid="ai-provider-select"]');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
          setter.call(sel, 'openai-compat');
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(200);

        // 1. Open Git panel, verify both Alpha.java and Beta.java appear, then uncheck Beta.java
        await evalInPage(`document.querySelector('[title*="Git 提交"]')?.click()`);
        await sleep(500);

        await waitForSelector('[data-testid="git-ai-commit-btn"]', 5000);
        await waitForSelector('[data-testid="git-file-checkbox"][data-file-path="Alpha.java"]', 5000);
        await waitForSelector('[data-testid="git-file-checkbox"][data-file-path="Beta.java"]', 5000);

        // Uncheck Beta.java so ONLY Alpha.java is checked!
        const betaCheck = await evalInPage(`
          (() => {
            const cb = document.querySelector('[data-testid="git-file-checkbox"][data-file-path="Beta.java"]');
            if (cb && cb.checked) cb.click();
            return cb ? cb.checked : null;
          })()
        `);
        if (betaCheck !== false) throw new Error(`Expected Beta.java unchecked, got ${betaCheck}`);

        // Trigger AI Message -> must hit mockAiSrv and sanitize <think>/preamble/fences/chatter cleanly
        await evalInPage(`document.querySelector('[data-testid="git-ai-commit-btn"]').click()`);
        let msgVal = '';
        for (let i = 0; i < 20; i++) {
          await sleep(200);
          msgVal = await evalInPage(`document.querySelector('[data-testid="git-commit-textarea"]')?.value || ''`);
          if (msgVal.trim()) break;
        }
        if (msgVal.trim() !== 'feat(alpha): update first return value') {
          throw new Error(`Expected exact sanitized AI commit message, got: ${JSON.stringify(msgVal)}`);
        }
        if (/<think>|Here is the commit|```|Let me know/i.test(msgVal)) {
          throw new Error(`AI commit message leaked unstripped reasoning/fences/chatter: ${msgVal}`);
        }
        if (msgVal.includes('Beta')) {
          throw new Error(`Unchecked Beta.java leaked into AI commit message: ${msgVal}`);
        }

        // Click Commit (1) -> MUST commit ONLY Alpha.java and preserve staged Beta.java!
        const submitBtnText = await evalInPage(`document.querySelector('[data-testid="git-commit-submit-btn"]')?.textContent || ''`);
        if (!submitBtnText.includes('(1)')) {
          throw new Error(`Expected Commit (1), got ${submitBtnText}`);
        }
        await evalInPage(`document.querySelector('[data-testid="git-commit-submit-btn"]').click()`);
        await sleep(900);
        const headFiles = gitRun(['show', '--name-only', '--pretty=format:', 'HEAD']);
        if (!headFiles.includes('Alpha.java') || headFiles.includes('Beta.java')) {
          throw new Error(`Partial commit corrupted history! HEAD files: ${headFiles}`);
        }
        const stAfterCommit = gitRun(['status', '--porcelain=v1']);
        if (!stAfterCommit.includes('M  Beta.java')) {
          throw new Error(`Expected Beta.java preserved staged after partial commit, got: ${stAfterCommit}`);
        }

        // Verify Git Log Revert & Reset... modal UI (Soft / Mixed / Hard)
        await evalInPage(`document.querySelector('[title*="Git 提交图谱"]')?.click()`);
        await sleep(500);
        await evalInPage(`document.querySelector('[data-testid="git-log-commit-row"]')?.click()`);
        await waitForSelector('[data-testid="git-log-revert-btn"]', 4000);
        await waitForSelector('[data-testid="git-log-reset-btn"]', 4000);
        await evalInPage(`document.querySelector('[data-testid="git-log-reset-btn"]').click()`);
        await waitForSelector('[data-testid="git-reset-modal"]', 4000);
        const resetModalText = await evalInPage(`document.querySelector('[data-testid="git-reset-modal"]')?.innerText || ''`);
        if (!resetModalText.includes('--soft') || !resetModalText.includes('--mixed') || !resetModalText.includes('--hard')) {
          throw new Error(`Expected Soft/Mixed/Hard options in Reset modal, got: ${resetModalText}`);
        }
        await evalInPage(`document.querySelector('[data-testid="git-reset-modal"] .panel-header button')?.click()`);
        await sleep(150);
        await evalInPage(`document.querySelector('[title*="Git 提交图谱"]')?.click()`);
        await sleep(150);

        // 2. Open Beta.java in Monaco, then Rollback in Git panel -> open tab MUST immediately reload clean HEAD content!
        await evalInPage(`(() => {
          const btn = document.querySelector('[title*="项目目录"]');
          if (btn && !btn.classList.contains('active')) btn.click();
        })()`);
        await waitForSelector('.tree-row[data-tree-rel="Beta.java"]', 5000);
        await evalInPage(`document.querySelector('.tree-row[data-tree-rel="Beta.java"]')?.click()`);
        await sleep(600);
        await waitForSelector('.monaco-editor', 6000);
        await evalInPage(`document.querySelector('[title*="Git 提交"]')?.click()`);
        await sleep(400);
        await evalInPage(`document.querySelector('[data-testid="git-file-rollback-btn"][data-file-path="Beta.java"]')?.click()`);
        await waitForSelector('[data-testid="ide-dialog-confirm"]', 4000);
        await evalInPage(`document.querySelector('[data-testid="ide-dialog-confirm"]').click()`);
        await sleep(800);
        const betaDiskAfter = fs.readFileSync(betaPath, 'utf8');
        if (!betaDiskAfter.includes('return 10')) {
          throw new Error(`Expected Beta.java disk restored to HEAD (return 10), got: ${betaDiskAfter}`);
        }
        const editorTextAfter = await evalInPage(`document.querySelector('.monaco-editor .view-lines')?.textContent || ''`);
        if (editorTextAfter.includes('20') && !editorTextAfter.includes('10')) {
          throw new Error(`Open Monaco tab stayed stale after Rollback! Visible text: ${editorTextAfter}`);
        }

        // 3. MyBatis XML ↑ gutter navigation icon + File Structure jump + Cmd+[ back without outdenting
        const xmlGutterRes = await apiCall(`/api/symbols/gutter-nav?path=${encodeURIComponent(xmlPath)}`);
        if (!Array.isArray(xmlGutterRes) || !xmlGutterRes.some((g) => g.direction === 'super')) {
          throw new Error(`Expected MyBatis XML ↑ super gutter nav items, got: ${JSON.stringify(xmlGutterRes)}`);
        }

        // Open Alpha.java, trigger File Structure (⌘F12), jump to second(), then verify Cmd+[ inside focused Monaco doesn't dirty/outdent!
        await evalInPage(`(() => {
          const btn = document.querySelector('[title*="项目目录"]');
          if (btn && !btn.classList.contains('active')) btn.click();
        })()`);
        await waitForSelector('.tree-row[data-tree-rel="Alpha.java"]', 5000);
        await evalInPage(`document.querySelector('.tree-row[data-tree-rel="Alpha.java"]')?.click()`);
        await sleep(500);
        await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', metaKey: true, ctrlKey: true, bubbles: true }))`);
        await waitForSelector('[data-testid="file-structure-modal"]', 4000);
        await evalInPage(`
          (() => {
            const it = [...document.querySelectorAll('[data-testid="file-structure-item"]')].find(el => el.dataset.symbolName === 'second');
            if (it) it.click();
          })()
        `);
        await sleep(400);
        const beforeBackVal = fs.readFileSync(alphaPath, 'utf8');
        await evalInPage(`document.querySelector('.monaco-editor textarea')?.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true }))`);
        await sleep(250);
        const dirtyDotCount = await evalInPage(`document.querySelectorAll('.tab-item.active .dirty-dot').length`);
        if (dirtyDotCount !== 0) {
          throw new Error('Pressing Cmd+[ inside focused Monaco dirtied/outdented the buffer!');
        }
        if (fs.readFileSync(alphaPath, 'utf8') !== beforeBackVal) {
          throw new Error('Alpha.java content changed after Cmd+[ navigation!');
        }

        // 4. Windows platform shortcut formatting parity check
        await evalInPage(`window.__MB_PLATFORM_OVERRIDE__ = 'win32'`);
        await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', metaKey: true, ctrlKey: true, bubbles: true }))`);
        await waitForSelector('[data-testid="file-structure-shortcut"]', 4000);
        const winHint = await evalInPage(`document.querySelector('[data-testid="file-structure-shortcut"]')?.textContent?.trim() || ''`);
        await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await evalInPage(`delete window.__MB_PLATFORM_OVERRIDE__`);
        if (!winHint.includes('Ctrl')) {
          throw new Error(`Expected Windows Ctrl+F12 hint when platform is win32, got ${winHint}`);
        }
      } finally {
        await apiCall('/api/ai/providers', 'POST', {
          id: 'openai-compat',
          name: 'OpenAI / 自定义兼容 API',
          mode: 'http',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
          model: 'gpt-5',
          requiresKey: false,
        }).catch(() => {});
        mockAiSrv.close();
      }
    });

    // TC-107: JD DevHelper / JoyCode Commit Assistant UI + Deep MySQL Auto-Discovery + DataGrip Structure/MyBatis-Plus/Row Form
    await step('TC-107', 'JD DevHelper/JoyCode Commit UI, Deep MySQL Auto-Discovery & DataGrip DB Tools', async () => {
      const apiCall = (urlPath, method = 'GET', body = undefined) =>
        evalInPage(`(async () => {
          const opts = { method: ${JSON.stringify(method)}, headers: { 'X-JetLite-Token': window.jetlite?.token || '' } };
          if (${JSON.stringify(body !== undefined)}) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = ${JSON.stringify(body !== undefined ? JSON.stringify(body) : '')};
          }
          const r = await fetch(${JSON.stringify(urlPath)}, opts);
          const txt = await r.text();
          try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
        })()`);

      // 1. DevHelper / JoyCode Commit Style Popover + Type Chip
      await evalInPage(`document.querySelector('[title*="Git 提交"]')?.click()`);
      await waitForSelector('[data-testid="git-commit-style-btn"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="git-commit-style-btn"]').click()`);
      await waitForSelector('[data-testid="git-devhelper-popover"]', 4000);
      const popText = await evalInPage(`document.querySelector('[data-testid="git-devhelper-popover"]')?.innerText || ''`);
      if (!popText.includes('DevHelper') || !popText.includes('JoyCode')) {
        throw new Error(`Expected DevHelper & JoyCode labels in popover, got: ${popText}`);
      }
      await evalInPage(`document.querySelector('[data-testid="git-style-opt-devhelper-zh"]').click()`);
      await sleep(120);
      await evalInPage(`document.querySelector('[data-testid="git-type-chip-feat"]').click()`);
      await sleep(120);
      const afterChip = await evalInPage(`document.querySelector('[data-testid="git-commit-textarea"]')?.value || ''`);
      if (!afterChip.startsWith('feat: ')) {
        throw new Error(`Expected feat: prefix inserted by chip, got ${JSON.stringify(afterChip)}`);
      }
      await evalInPage(`document.querySelector('[data-testid="git-commit-style-btn"]').click()`);

      // 2. Deep MySQL auto-discovery from application-dev.yml on workspace open + SQLite DataGrip tools
      const dbWS = path.join(tmpRoot, 'tc107-db-ws');
      const resDir = path.join(dbWS, 'src', 'main', 'resources');
      fs.mkdirSync(resDir, { recursive: true });
      fs.writeFileSync(
        path.join(resDir, 'application-dev.yml'),
        `spring:\n  datasource:\n    url: jdbc:mysql://\${MYSQL_HOST:10.99.1.8}:3307/mall_core?useSSL=false\n    username: mall_u\n    password: "Mall@2026"\n`
      );
      const sqFile = path.join(dbWS, 'orders_e2e.db');
      await apiCall('/api/workspace/open', 'POST', { path: dbWS });
      const conns = await apiCall('/api/db/connections');
      const mallConn = (conns || []).find((c) => c.driver === 'mysql' && c.host === '10.99.1.8' && c.port === 3307 && c.database === 'mall_core' && c.username === 'mall_u');
      if (!mallConn) {
        throw new Error(`Expected mall_core MySQL auto-discovered on workspace open, got: ${JSON.stringify(conns)}`);
      }

      // Seed a SQLite table for Structure, MyBatis-Plus codegen, and Visual Insert Row form checks
      const savedSQ = await apiCall('/api/db/connections', 'POST', { name: 'TC107 SQLite', driver: 'sqlite', database: sqFile });
      await apiCall('/api/db/query', 'POST', {
        connectionId: savedSQ.id,
        query: "CREATE TABLE t_items (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL, price REAL); CREATE UNIQUE INDEX idx_items_sku ON t_items(sku); INSERT INTO t_items(sku, price) VALUES ('SKU-01', 12.5);",
      });

      // Open Database Panel, refresh, select TC107 SQLite, click t_items
      await evalInPage(`(() => {
        const dbBtn = document.querySelector('[title*="Database Client"]') || Array.from(document.querySelectorAll('.ide-rail-right .rail-btn')).find(b => b.textContent && b.textContent.includes('数据'));
        if (dbBtn && !dbBtn.classList.contains('active')) dbBtn.click();
      })()`);
      await waitForSelector('[data-testid="db-scan-project-btn"]', 6000);

      // Test multi-line YAML paste via Radar -> Edit or New Connection
      await evalInPage(`document.querySelector('[data-testid="db-scan-project-btn"]').click()`);
      await waitForSelector('[data-testid="db-scan-modal"]', 5000);
      const scanText = await evalInPage(`document.querySelector('[data-testid="db-scan-modal"]')?.innerText || ''`);
      if (!scanText.includes('mall_core') || !scanText.includes('application-dev.yml')) {
        throw new Error(`Expected scan modal to list mall_core and source application-dev.yml, got: ${scanText}`);
      }
      await evalInPage(`document.querySelector('[data-testid="db-scan-modal"] .panel-header button')?.click()`);
      await sleep(150);

      // Select TC107 SQLite connection
      await evalInPage(`(() => {
        const sel = document.querySelector('[data-testid="db-active-conn-select"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, ${JSON.stringify(savedSQ.id)});
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitForSelector('[data-testid="db-table-row"][data-table-name="t_items"]', 6000);
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="t_items"]').click()`);
      await waitForSelector('[data-testid="db-view-structure-tab"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-view-structure-tab"]').click()`);
      await waitForSelector('[data-testid="db-structure-view"]', 4000);
      let stText = '';
      for (let i = 0; i < 20; i++) {
        stText = await evalInPage(`document.querySelector('[data-testid="db-structure-view"]')?.innerText || ''`);
        if (stText.includes('idx_items_sku') && stText.includes('sku')) break;
        await sleep(150);
      }
      if (!stText.includes('idx_items_sku') || !stText.includes('sku')) {
        throw new Error(`Expected idx_items_sku index & sku column in Structure view, got: ${stText}`);
      }

      // Open MyBatis-Plus code generator
      await evalInPage(`document.querySelector('[data-testid="db-toolbar-gen-entity-btn"]').click()`);
      await waitForSelector('[data-testid="db-gen-modal"]', 5000);
      const genText = await evalInPage(`document.querySelector('[data-testid="db-gen-modal"] pre')?.innerText || ''`);
      if (!genText.includes('@TableName("t_items")')) {
        throw new Error(`Expected @TableName("t_items") in MyBatis-Plus generator, got: ${genText}`);
      }
      await evalInPage(`document.querySelector('[data-testid="db-gen-modal"] .panel-header button:last-child')?.click()`);
      await sleep(120);

      // Open Visual Form Insert Row modal
      await evalInPage(`document.querySelector('[data-testid="db-toolbar-insert-btn"]').click()`);
      await waitForSelector('[data-testid="db-row-form-modal"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-row-form-modal"] .panel-header button')?.click()`);
    });

    // TC-108..TC-164: 57-Test Micro-Feature, Usability, MySQL v10 Wire-Protocol Pro & Geometric Alignment Suite
    {
      const apiCall = (urlPath, method = 'GET', body = undefined) =>
        evalInPage(`(async () => {
          const opts = { method: ${JSON.stringify(method)}, headers: { 'X-JetLite-Token': window.jetlite?.token || '' } };
          if (${JSON.stringify(body !== undefined)}) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = ${JSON.stringify(body !== undefined ? JSON.stringify(body) : '')};
          }
          const r = await fetch(${JSON.stringify(urlPath)}, opts);
          const txt = await r.text();
          try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
        })()`);
      const { runMicroSuite } = require('./e2e_micro_feature_suite');
      await runMicroSuite({
        app,
        mainWindow,
        corePort,
        sessionToken,
        tmpRoot,
        step,
        evalInPage,
        waitForSelector,
        apiCall,
        sleep,
      });
    }

    // TC-091: Post-Workflow GC Trim & Active Memory Gate + Zero Console Errors
    await step('TC-091', 'Post-Workflow Memory Trim & Zero Uncaught Renderer Errors', async () => {
      await evalInPage(`document.querySelector('[data-testid="status-mem-indicator"]').click()`);
      await sleep(500);
      const mem = computePrivateMemoryMB();
      const coreMetrics = await evalInPage(`fetch('/api/metrics', { headers: { 'X-JetLite-Token': window.jetlite?.token || '' } }).then(r => r.json())`);
      console.log(`    -> Post-Monaco/XTerm Active Memory: Electron Private=${mem.privateMB}MB, Go Core=${(coreMetrics.activeMB || 0).toFixed(1)}MB`);
      if (consoleErrors.length > 0) {
        throw new Error(`Renderer emitted console errors: ${consoleErrors.join(' | ')}`);
      }
    });
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
    const failed = results.filter((r) => !r.ok);
    console.log(`\n=== MASTERBRAIN Electron E2E Summary: ${results.length - failed.length}/${results.length} Passed ===`);
    app.exit(failed.length === 0 ? 0 : 1);
  }
}

module.exports = { run };
