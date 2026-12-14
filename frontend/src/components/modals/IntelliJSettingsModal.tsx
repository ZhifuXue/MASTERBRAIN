import React, { useEffect, useMemo, useState } from 'react';
import {
  Check, ChevronRight, Code2, Coffee, Cpu, ExternalLink, FileCode2,
  FolderOpen, GitBranch, Globe, HardDrive, Keyboard, Palette, RefreshCw,
  Search, Settings, Terminal, Wrench,
} from 'lucide-react';
import { api } from '../../api/client';
import { ImportedTheme } from '../../types';
import { fmtShortcut } from '../../utils/platform';

interface MavenSettingsInfo {
  detectedMavenBin: string;
  detectedMavenHome: string;
  inferredMavenHome?: string;
  mavenVersion: string;
  defaultSettingsPath: string;
  effectiveSettings: string;
  settingsExists: boolean;
  defaultLocalRepo: string;
  effectiveLocalRepo: string;
  parsedRepoFromXml?: string;
  detectedJavaHome: string;
  detectedJavaVersion: string;
  detectedGitBin: string;
  detectedGitVersion: string;
  defaultGradleUserDir: string;
}

interface IntelliJSettingsModalProps {
  open: boolean;
  initialSection?: string;
  appState: any;
  importedThemes: ImportedTheme[];
  onClose: () => void;
  onStateSaved: (nextState: any) => void;
  onThemeChange: (themeId: string) => void;
  onImportThemeFile: (file: File) => void;
  onOpenFileInEditor: (filePath: string) => void;
  onTrimMemory?: () => void;
}

type SettingsNodeId =
  | 'appearance'
  | 'keymap'
  | 'editor'
  | 'maven'
  | 'gradle'
  | 'java'
  | 'python'
  | 'git'
  | 'system';

interface TreeItem {
  id: SettingsNodeId;
  group: string;
  label: string;
  keywords: string;
  icon: React.ReactNode;
}

const SETTINGS_TREE: TreeItem[] = [
  { id: 'appearance', group: 'Appearance & Behavior', label: 'Appearance (主题与外观)', keywords: 'theme dark light darcula font ui 外观 主题 黑暗模式', icon: <Palette size={13} color="#60a5fa" /> },
  { id: 'keymap', group: 'Appearance & Behavior', label: 'Keymap (快捷键方案)', keywords: 'keymap shortcut intellij pycharm vscode eclipse 快捷键', icon: <Keyboard size={13} color="#a78bfa" /> },
  { id: 'editor', group: 'Editor', label: 'General & Code Style (编辑器与格式化)', keywords: 'editor font tab spaces wrap minimap format autosave 编辑器 字体 缩进', icon: <Code2 size={13} color="#34d399" /> },
  { id: 'maven', group: 'Build, Execution, Deployment', label: 'Build Tools → Maven', keywords: 'maven mvn settings.xml localRepository m2 mirror aliyun 仓库 路径', icon: <Wrench size={13} color="#f59e0b" /> },
  { id: 'gradle', group: 'Build, Execution, Deployment', label: 'Build Tools → Gradle', keywords: 'gradle wrapper gradle_user_home 构建', icon: <Wrench size={13} color="#10b981" /> },
  { id: 'java', group: 'Build, Execution, Deployment', label: 'Java / JDK (JAVA_HOME)', keywords: 'java jdk java_home compiler jvm', icon: <Coffee size={13} color="#fb923c" /> },
  { id: 'python', group: 'Languages & Frameworks', label: 'Python Interpreter (解释器)', keywords: 'python pycharm venv conda pip interpreter 虚拟环境', icon: <Terminal size={13} color="#38bdf8" /> },
  { id: 'git', group: 'Version Control', label: 'Git (可执行路径与账号)', keywords: 'git version control user.name user.email clone ssh', icon: <GitBranch size={13} color="#f472b6" /> },
  { id: 'system', group: 'System Settings', label: 'HTTP Proxy & Memory (代理与内存)', keywords: 'proxy http https memory gc ram 内存 代理', icon: <HardDrive size={13} color="#94a3b8" /> },
];

export const IntelliJSettingsModal: React.FC<IntelliJSettingsModalProps> = ({
  open,
  initialSection,
  appState,
  importedThemes,
  onClose,
  onStateSaved,
  onThemeChange,
  onImportThemeFile,
  onOpenFileInEditor,
  onTrimMemory,
}) => {
  const [activeNode, setActiveNode] = useState<SettingsNodeId>((initialSection as SettingsNodeId) || 'maven');
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncingJB, setSyncingJB] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  // Editable draft of AppState
  const [draft, setDraft] = useState<any>({});
  const [mavenInfo, setMavenInfo] = useState<MavenSettingsInfo | null>(null);
  const [pyInfo, setPyInfo] = useState<{ active?: string; candidates?: { path: string; version: string; source: string }[] }>({});
  const [gitCfg, setGitCfg] = useState<{ userName: string; userEmail: string; version: string; gitBin: string }>({
    userName: '',
    userEmail: '',
    version: '',
    gitBin: 'git',
  });

  useEffect(() => {
    if (!open) return;
    if (initialSection) {
      setActiveNode(initialSection as SettingsNodeId);
    }
    setDraft({
      activeTheme: appState?.activeTheme || 'darcula',
      keymap: appState?.keymap || 'intellij-mac',
      fontSize: appState?.fontSize || 13,
      fontFamily: appState?.fontFamily || 'JetBrains Mono',
      lineHeight: appState?.lineHeight || 1.5,
      tabSize: appState?.tabSize || 4,
      insertSpaces: appState?.insertSpaces !== false,
      wordWrap: appState?.wordWrap || 'off',
      minimap: Boolean(appState?.minimap),
      formatOnSave: Boolean(appState?.formatOnSave),
      autoSave: appState?.autoSave || 'off',
      trimTrailingWhitespace: Boolean(appState?.trimTrailingWhitespace),
      terminalShell: appState?.terminalShell || '',
      pythonInterpreter: appState?.pythonInterpreter || '',
      javaHome: appState?.javaHome || '',
      mavenHome: appState?.mavenHome || '',
      mavenSettingsPath: appState?.mavenSettingsPath || '',
      mavenLocalRepo: appState?.mavenLocalRepo || '',
      mavenVmOptions: appState?.mavenVmOptions || '',
      mavenOffline: Boolean(appState?.mavenOffline),
      gradleHome: appState?.gradleHome || '',
      gradleUserHome: appState?.gradleUserHome || '',
      gitPath: appState?.gitPath || '',
      defaultCloneDir: appState?.defaultCloneDir || '',
      httpProxy: appState?.httpProxy || '',
    });
    setStatusMsg('');

    api<MavenSettingsInfo>('/api/maven/settings').then(setMavenInfo).catch(() => {});
    api<any>('/api/python/inspect').then(setPyInfo).catch(() => {});
    api<any>('/api/git/config').then((c) => c && setGitCfg((prev) => ({ ...prev, ...c }))).catch(() => {});
  }, [open, initialSection, appState?.mavenHome, appState?.mavenSettingsPath, appState?.mavenLocalRepo, appState?.javaHome]);

  const filteredTree = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return SETTINGS_TREE;
    return SETTINGS_TREE.filter(
      (n) =>
        n.label.toLowerCase().includes(q) ||
        n.group.toLowerCase().includes(q) ||
        n.keywords.toLowerCase().includes(q)
    );
  }, [filter]);

  useEffect(() => {
    if (filteredTree.length > 0 && !filteredTree.some((n) => n.id === activeNode)) {
      setActiveNode(filteredTree[0].id);
    }
  }, [filteredTree, activeNode]);

  if (!open) return null;

  const browseFolder = async (field: string) => {
    if (window.jetlite?.openFolderDialog) {
      const picked = await window.jetlite.openFolderDialog();
      if (picked) setDraft((prev: any) => ({ ...prev, [field]: picked }));
    }
  };

  const browseFile = async (field: string, filters?: { name: string; extensions: string[] }[]) => {
    if (window.jetlite?.openFileDialog) {
      const picked = await window.jetlite.openFileDialog(filters);
      if (picked) setDraft((prev: any) => ({ ...prev, [field]: picked }));
    }
  };

  const handleGenerateSettingsXml = async (aliyunMirror: boolean, openInEditorAfter: boolean) => {
    try {
      const target = draft.mavenSettingsPath || mavenInfo?.effectiveSettings || mavenInfo?.defaultSettingsPath || '';
      const res = await api<{ ok: boolean; path: string }>('/api/maven/init-settings', {
        method: 'POST',
        body: JSON.stringify({
          path: target,
          localRepository: draft.mavenLocalRepo || '',
          aliyunMirror,
        }),
      });
      if (res?.path) {
        setDraft((prev: any) => ({ ...prev, mavenSettingsPath: res.path }));
        const refreshed = await api<MavenSettingsInfo>('/api/maven/settings');
        setMavenInfo(refreshed);
        setStatusMsg(`✓ 已准备 settings.xml: ${res.path}`);
        if (openInEditorAfter) {
          await saveSettings(false, { ...draft, mavenSettingsPath: res.path });
          onOpenFileInEditor(res.path);
          onClose();
        }
      }
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    }
  };

  const saveSettings = async (closeModal: boolean, overrideDraft?: any) => {
    const payload = overrideDraft || draft;
    setSaving(true);
    setStatusMsg('');
    try {
      const nextState = await api<any>('/api/workspace/state', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (payload.activeTheme && payload.activeTheme !== appState?.activeTheme) {
        onThemeChange(payload.activeTheme);
      }
      if (gitCfg.userName || gitCfg.userEmail) {
        await api('/api/git/config', {
          method: 'POST',
          body: JSON.stringify({
            userName: gitCfg.userName,
            userEmail: gitCfg.userEmail,
            global: true,
          }),
        }).catch(() => {});
      }
      onStateSaved(nextState);
      const refreshedMvn = await api<MavenSettingsInfo>('/api/maven/settings').catch(() => null);
      if (refreshedMvn) setMavenInfo(refreshedMvn);
      setStatusMsg('✓ 设置已保存并立即生效');
      if (closeModal) onClose();
    } catch (e: any) {
      setStatusMsg(`保存失败: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const groups = Array.from(new Set(filteredTree.map((t) => t.group)));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="intellij-settings-modal"
        style={{ width: 900, maxWidth: '96vw', height: 610, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="panel-header" style={{ padding: '10px 14px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700 }}>
            <Settings size={14} color="var(--accent-text)" /> Settings (设置 · {fmtShortcut('Ctrl+Alt+S')})
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>

        {/* Body: Left IntelliJ Searchable Tree + Right Settings Form */}
        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '255px 1fr' }}>
          {/* Left Category Tree */}
          <div
            style={{
              borderRight: '1px solid var(--border)',
              background: 'var(--bg-panel-alt)',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <div style={{ padding: 8, borderBottom: '1px solid var(--border)' }}>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Search size={12.5} color="var(--text-muted)" style={{ position: 'absolute', left: 8 }} />
                <input
                  className="input"
                  data-testid="settings-search-input"
                  style={{ width: '100%', paddingLeft: 26, height: 27, fontSize: 11.5 }}
                  placeholder="搜索设置 (如 maven / settings.xml / jdk)..."
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {groups.map((grp) => (
                <div key={grp} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', padding: '2px 6px', display: 'flex', alignItems: 'center', gap: 3 }}>
                    <ChevronRight size={10} /> {grp}
                  </div>
                  {filteredTree
                    .filter((t) => t.group === grp)
                    .map((item) => {
                      const active = activeNode === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`settings-nav-${item.id}`}
                          onClick={() => setActiveNode(item.id)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '6px 10px',
                            borderRadius: 6,
                            border: 'none',
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontSize: 12,
                            fontWeight: active ? 600 : 400,
                            background: active ? 'var(--bg-active)' : 'transparent',
                            color: active ? 'var(--accent-text)' : 'var(--text-primary)',
                            boxShadow: active ? 'inset 2px 0 0 var(--accent)' : 'none',
                          }}
                        >
                          {item.icon}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                        </button>
                      );
                    })}
                </div>
              ))}
            </div>
          </div>

          {/* Right Settings Content Pane */}
          <div style={{ padding: '16px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* ==================== MAVEN ==================== */}
            {activeNode === 'maven' && (
              <>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>Build, Execution, Deployment › Build Tools › Maven</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                      配置 Maven 安装目录、<code className="mono">settings.xml</code> 配置文件与本地依赖仓库路径，运行 Maven 构建时自动注入 <code className="mono">-s</code> 与 <code className="mono">-Dmaven.repo.local</code>。
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid="maven-sync-jetbrains-btn"
                    disabled={syncingJB}
                    onClick={async () => {
                      setSyncingJB(true);
                      setStatusMsg('');
                      try {
                        const res = await api<{
                          ok: boolean;
                          source: string;
                          state: any;
                          mavenInfo: MavenSettingsInfo;
                          syncedFields: string[];
                        }>('/api/maven/sync-jetbrains', { method: 'POST', body: '{}' });
                        if (res?.state) {
                          onStateSaved(res.state);
                          setDraft((prev: any) => ({
                            ...prev,
                            mavenHome: res.state.mavenHome || prev.mavenHome || '',
                            mavenSettingsPath: res.state.mavenSettingsPath || prev.mavenSettingsPath || '',
                            mavenLocalRepo: res.state.mavenLocalRepo || prev.mavenLocalRepo || '',
                            mavenVmOptions: res.state.mavenVmOptions || prev.mavenVmOptions || '',
                            mavenOffline: Boolean(res.state.mavenOffline),
                            gradleHome: res.state.gradleHome || prev.gradleHome || '',
                            gradleUserHome: res.state.gradleUserHome || prev.gradleUserHome || '',
                            javaHome: res.state.javaHome || prev.javaHome || '',
                          }));
                        }
                        if (res?.mavenInfo) setMavenInfo(res.mavenInfo);
                        setStatusMsg(
                          res?.syncedFields?.length
                            ? `✓ 已从 ${res.source} 同步：${res.syncedFields.join('、')}`
                            : `已完成扫描（来源：${res?.source || '本机环境'}），未发现额外变更`
                        );
                      } catch (e: any) {
                        setStatusMsg(`同步失败: ${e.message}`);
                      } finally {
                        setSyncingJB(false);
                      }
                    }}
                    style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                  >
                    <RefreshCw size={12} className={syncingJB ? 'spin' : ''} /> {syncingJB ? '同步中...' : '从本机 IntelliJ 同步'}
                  </button>
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Maven home path (Maven 安装主目录或 mvn 可执行文件)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      data-testid="maven-home-input"
                      style={{ flex: 1 }}
                      placeholder={mavenInfo?.inferredMavenHome || mavenInfo?.detectedMavenHome || 'Bundled / Auto-detected from PATH (mvn / ./mvnw)'}
                      value={draft.mavenHome || ''}
                      onChange={(e) => setDraft({ ...draft, mavenHome: e.target.value })}
                    />
                    {window.jetlite?.openFolderDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFolder('mavenHome')}>
                        <FolderOpen size={12.5} /> 浏览
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 11, color: 'var(--text-muted)' }}>
                    <span>
                      当前探测到: <code className="mono" style={{ color: 'var(--accent-text)' }}>{mavenInfo?.detectedMavenBin || 'mvn'}</code>
                      {mavenInfo?.mavenVersion ? ` · ${mavenInfo.mavenVersion}` : ''}
                    </span>
                    {mavenInfo?.inferredMavenHome && draft.mavenHome !== mavenInfo.inferredMavenHome && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ height: 20, padding: '0 6px', fontSize: 10.5, color: 'var(--green-bright)' }}
                        onClick={() => setDraft((prev: any) => ({ ...prev, mavenHome: mavenInfo.inferredMavenHome }))}
                      >
                        ✓ 填入自动识别的 {mavenInfo.inferredMavenHome}
                      </button>
                    )}
                  </div>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>User settings file (<code className="mono">settings.xml</code> 路径)</span>
                    <span className={`pill ${mavenInfo?.settingsExists ? 'pill-green' : 'pill-orange'}`} style={{ fontSize: 10 }}>
                      {mavenInfo?.settingsExists ? '✓ 文件已就绪' : '未创建（可一键生成）'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      data-testid="maven-settings-path-input"
                      style={{ flex: 1 }}
                      placeholder={mavenInfo?.defaultSettingsPath || '~/.m2/settings.xml'}
                      value={draft.mavenSettingsPath || ''}
                      onChange={(e) => setDraft({ ...draft, mavenSettingsPath: e.target.value })}
                    />
                    {window.jetlite?.openFileDialog && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => browseFile('mavenSettingsPath', [{ name: 'Maven Settings XML', extensions: ['xml'] }])}
                      >
                        <FolderOpen size={12.5} /> 选择文件
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleGenerateSettingsXml(false, true)}
                    >
                      <FileCode2 size={12} color="var(--accent-text)" /> 在编辑器中打开 / 创建 settings.xml
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleGenerateSettingsXml(true, false)}
                    >
                      <Globe size={12} color="var(--cyan)" /> 一键生成阿里云镜像 settings.xml
                    </button>
                  </div>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Local repository (本地仓库目录 <code className="mono">.m2/repository</code>)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      data-testid="maven-local-repo-input"
                      style={{ flex: 1 }}
                      placeholder={mavenInfo?.effectiveLocalRepo || mavenInfo?.defaultLocalRepo || '~/.m2/repository'}
                      value={draft.mavenLocalRepo || ''}
                      onChange={(e) => setDraft({ ...draft, mavenLocalRepo: e.target.value })}
                    />
                    {window.jetlite?.openFolderDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFolder('mavenLocalRepo')}>
                        <FolderOpen size={12.5} /> 浏览
                      </button>
                    )}
                  </div>
                  {mavenInfo?.parsedRepoFromXml && (
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 11, color: 'var(--green-bright)' }}>
                      <span>
                        已从 settings.xml 自动识别 &lt;localRepository&gt;: <code className="mono">{mavenInfo.parsedRepoFromXml}</code>
                      </span>
                      {draft.mavenLocalRepo !== mavenInfo.parsedRepoFromXml && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 20, padding: '0 6px', fontSize: 10.5, color: 'var(--green-bright)' }}
                          onClick={() => setDraft((prev: any) => ({ ...prev, mavenLocalRepo: mavenInfo.parsedRepoFromXml }))}
                        >
                          ✓ 填入此路径
                        </button>
                      )}
                    </div>
                  )}
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'end' }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>VM options (<code className="mono">MAVEN_OPTS</code>)</span>
                    <input
                      className="input mono"
                      placeholder="-Xmx1024m -Dfile.encoding=UTF-8"
                      value={draft.mavenVmOptions || ''}
                      onChange={(e) => setDraft({ ...draft, mavenVmOptions: e.target.value })}
                    />
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, paddingBottom: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(draft.mavenOffline)}
                      onChange={(e) => setDraft({ ...draft, mavenOffline: e.target.checked })}
                    />
                    Work offline (<code className="mono">-o</code>)
                  </label>
                </div>
              </>
            )}

            {/* ==================== APPEARANCE ==================== */}
            {activeNode === 'appearance' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>Appearance &amp; Behavior › Appearance</div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>UI Theme (主题皮肤 · 自动同步系统深色/浅色标题栏)</span>
                  <select
                    className="select"
                    value={draft.activeTheme || 'darcula'}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDraft({ ...draft, activeTheme: next });
                      onThemeChange(next);
                    }}
                  >
                    <option value="darcula">JetBrains Darcula (默认深色)</option>
                    <option value="islands-dark">Midnight Obsidian (深邃黑曜石)</option>
                    <option value="intellij-light">IntelliJ Light (清爽浅色)</option>
                    {importedThemes.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} (导入主题)
                      </option>
                    ))}
                  </select>
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>编辑器字号 (Font Size)</span>
                    <input
                      className="input"
                      type="number"
                      min={10}
                      max={26}
                      value={draft.fontSize || 13}
                      onChange={(e) => setDraft({ ...draft, fontSize: Number(e.target.value) })}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>导入 JetBrains / VS Code 主题 (.icls / .theme.json)</span>
                    <label className="btn" style={{ justifyContent: 'center', cursor: 'pointer' }}>
                      选择主题文件导入
                      <input
                        type="file"
                        accept=".icls,.xml,.json"
                        style={{ display: 'none' }}
                        onChange={(e) => e.target.files?.[0] && onImportThemeFile(e.target.files[0])}
                      />
                    </label>
                  </label>
                </div>
              </>
            )}

            {/* ==================== KEYMAP ==================== */}
            {activeNode === 'keymap' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>Appearance &amp; Behavior › Keymap</div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>预设快捷键方案 (Keymap Preset)</span>
                  <select
                    className="select"
                    value={draft.keymap || 'intellij-mac'}
                    onChange={(e) => setDraft({ ...draft, keymap: e.target.value })}
                  >
                    <option value="intellij-mac">IntelliJ IDEA / PyCharm (macOS)</option>
                    <option value="intellij-win">IntelliJ IDEA / PyCharm (Windows / Linux)</option>
                    <option value="vscode">Visual Studio Code</option>
                    <option value="eclipse">Eclipse IDE</option>
                  </select>
                </label>
                <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, background: 'var(--bg-panel-alt)', fontSize: 12, lineHeight: 1.85, color: 'var(--text-secondary)' }}>
                  <div><b>Double Shift</b>：Search Everywhere（全局类/文件/符号/命令）</div>
                  <div><b>{fmtShortcut('Ctrl+Alt+S')} / {fmtShortcut('⌘,')}</b>：打开 Settings 设置中心</div>
                  <div><b>{fmtShortcut('⌘B')} / {fmtShortcut('⌘')}+Click</b>：跳转到定义或查找引用 (Go to Declaration/Usages)</div>
                  <div><b>{fmtShortcut('⌘I')}</b>：编辑器光标处 AI 可视化内联改代码</div>
                  <div><b>点击编辑器左侧任意行号</b>：查看该行 Git Blame（修改人、时间、Commit Diff）</div>
                </div>
              </>
            )}

            {/* ==================== EDITOR ==================== */}
            {activeNode === 'editor' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>Editor › General &amp; Code Style</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 0.8fr 0.8fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>字体族 (Font Family)</span>
                    <input className="input mono" value={draft.fontFamily || ''} onChange={(e) => setDraft({ ...draft, fontFamily: e.target.value })} />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>行高倍数 (Line Height)</span>
                    <input className="input" type="number" step="0.1" min={1.1} max={2.2} value={draft.lineHeight || 1.5} onChange={(e) => setDraft({ ...draft, lineHeight: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Tab 缩进宽度</span>
                    <input className="input" type="number" min={1} max={8} value={draft.tabSize || 4} onChange={(e) => setDraft({ ...draft, tabSize: Number(e.target.value) })} />
                  </label>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>自动换行 (Word Wrap)</span>
                    <select className="select" value={draft.wordWrap || 'off'} onChange={(e) => setDraft({ ...draft, wordWrap: e.target.value })}>
                      <option value="off">不自动换行 (Off)</option>
                      <option value="on">自动换行 (On)</option>
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>自动保存 (Auto Save)</span>
                    <select className="select" value={draft.autoSave || 'off'} onChange={(e) => setDraft({ ...draft, autoSave: e.target.value })}>
                      <option value="off">手动保存 ({fmtShortcut('⌘S')})</option>
                      <option value="afterDelay">编辑停止后自动保存 (IntelliJ 风格)</option>
                      <option value="onFocusChange">切换窗口失焦时自动保存 (On Focus Change)</option>
                    </select>
                  </label>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 12 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.insertSpaces)} onChange={(e) => setDraft({ ...draft, insertSpaces: e.target.checked })} />
                    使用空格代替 Tab (Insert Spaces)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.formatOnSave)} onChange={(e) => setDraft({ ...draft, formatOnSave: e.target.checked })} />
                    保存时自动格式化代码 (Format on Save)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.trimTrailingWhitespace)} onChange={(e) => setDraft({ ...draft, trimTrailingWhitespace: e.target.checked })} />
                    保存时清理行尾多余空格
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.minimap)} onChange={(e) => setDraft({ ...draft, minimap: e.target.checked })} />
                    显示右侧代码缩略图 (Minimap，关闭更省内存)
                  </label>
                </div>
              </>
            )}

            {/* ==================== GRADLE ==================== */}
            {activeNode === 'gradle' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>Build, Execution, Deployment › Build Tools › Gradle</div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Gradle user home (<code className="mono">GRADLE_USER_HOME</code>)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder={mavenInfo?.defaultGradleUserDir || '~/.gradle'}
                      value={draft.gradleUserHome || ''}
                      onChange={(e) => setDraft({ ...draft, gradleUserHome: e.target.value })}
                    />
                    {window.jetlite?.openFolderDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFolder('gradleUserHome')}>
                        <FolderOpen size={12.5} /> 浏览
                      </button>
                    )}
                  </div>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Gradle distribution home (留空默认优先使用工程 <code className="mono">./gradlew</code>)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder="Use Gradle Wrapper (recommended)"
                      value={draft.gradleHome || ''}
                      onChange={(e) => setDraft({ ...draft, gradleHome: e.target.value })}
                    />
                    {window.jetlite?.openFolderDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFolder('gradleHome')}>
                        <FolderOpen size={12.5} /> 浏览
                      </button>
                    )}
                  </div>
                </label>
              </>
            )}

            {/* ==================== JAVA / JDK ==================== */}
            {activeNode === 'java' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>Build, Execution, Deployment › Java / JDK</div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Project JDK Home (<code className="mono">JAVA_HOME</code>)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder={mavenInfo?.detectedJavaHome || 'Auto-detect from JAVA_HOME / PATH'}
                      value={draft.javaHome || ''}
                      onChange={(e) => setDraft({ ...draft, javaHome: e.target.value })}
                    />
                    {window.jetlite?.openFolderDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFolder('javaHome')}>
                        <FolderOpen size={12.5} /> 浏览 JDK 目录
                      </button>
                    )}
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    当前探测版本: <code className="mono" style={{ color: 'var(--accent-text)' }}>{mavenInfo?.detectedJavaVersion || '未检测到 java'}</code>
                  </span>
                </label>
              </>
            )}

            {/* ==================== PYTHON ==================== */}
            {activeNode === 'python' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>Languages &amp; Frameworks › Python Interpreter</div>
                {pyInfo.candidates && pyInfo.candidates.length > 0 && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>本机与项目虚拟环境自动探测列表</span>
                    <select
                      className="select mono"
                      value={draft.pythonInterpreter || ''}
                      onChange={(e) => setDraft({ ...draft, pythonInterpreter: e.target.value })}
                    >
                      <option value="">自动选择项目 .venv 或系统默认 ({pyInfo.active || 'python3'})</option>
                      {pyInfo.candidates.map((c) => (
                        <option key={c.path} value={c.path}>
                          {c.version} — {c.path} ({c.source})
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>自定义 Python 可执行文件路径</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder={pyInfo.active || '/usr/bin/python3'}
                      value={draft.pythonInterpreter || ''}
                      onChange={(e) => setDraft({ ...draft, pythonInterpreter: e.target.value })}
                    />
                    {window.jetlite?.openFileDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFile('pythonInterpreter')}>
                        <FolderOpen size={12.5} /> 选择
                      </button>
                    )}
                  </div>
                </label>
              </>
            )}

            {/* ==================== GIT ==================== */}
            {activeNode === 'git' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>Version Control › Git</div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Path to Git executable</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder={mavenInfo?.detectedGitBin || 'git'}
                      value={draft.gitPath || ''}
                      onChange={(e) => setDraft({ ...draft, gitPath: e.target.value })}
                    />
                    {window.jetlite?.openFileDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFile('gitPath')}>
                        <FolderOpen size={12.5} /> 选择
                      </button>
                    )}
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    当前探测: <code className="mono" style={{ color: 'var(--green-bright)' }}>{gitCfg.version || mavenInfo?.detectedGitVersion || 'git'}</code>
                  </span>
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Git user.name (提交署名)</span>
                    <input
                      className="input"
                      placeholder="Your Name"
                      value={gitCfg.userName}
                      onChange={(e) => setGitCfg({ ...gitCfg, userName: e.target.value })}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Git user.email (提交邮箱)</span>
                    <input
                      className="input mono"
                      placeholder="you@example.com"
                      value={gitCfg.userEmail}
                      onChange={(e) => setGitCfg({ ...gitCfg, userEmail: e.target.value })}
                    />
                  </label>
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>默认克隆项目存放目录 (Default Git Clone Directory)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder="~/Projects"
                      value={draft.defaultCloneDir || ''}
                      onChange={(e) => setDraft({ ...draft, defaultCloneDir: e.target.value })}
                    />
                    {window.jetlite?.openFolderDialog && (
                      <button type="button" className="btn btn-sm" onClick={() => browseFolder('defaultCloneDir')}>
                        <FolderOpen size={12.5} /> 浏览
                      </button>
                    )}
                  </div>
                </label>
              </>
            )}

            {/* ==================== SYSTEM ==================== */}
            {activeNode === 'system' && (
              <>
                <div style={{ fontSize: 14, fontWeight: 700 }}>System Settings › HTTP Proxy &amp; Memory</div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>HTTP / HTTPS Proxy (用于 Maven、Git、插件市场与云端大模型访问)</span>
                  <input
                    className="input mono"
                    placeholder="例如 http://127.0.0.1:7890（直连请留空）"
                    value={draft.httpProxy || ''}
                    onChange={(e) => setDraft({ ...draft, httpProxy: e.target.value })}
                  />
                </label>

                <div
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-panel-alt)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>超轻量内存引擎 (&lt;100MB 架构优化已开启)</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                      Go 原生内核软上限 48MB + Monaco/XTerm 按需懒加载 + 单进程 GPU 共享内存回收
                    </div>
                  </div>
                  {onTrimMemory && (
                    <button type="button" className="btn btn-sm" onClick={onTrimMemory}>
                      <Cpu size={12} color="var(--green-bright)" /> 立即释放空闲内存 (GC)
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* IntelliJ Standard Footer: Status + Cancel / Apply / OK */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 11.5, color: statusMsg.startsWith('Error') || statusMsg.startsWith('保存失败') ? 'var(--red)' : 'var(--green-bright)' }}>
            {statusMsg}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              取消 (Cancel)
            </button>
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => saveSettings(false)}
            >
              应用 (Apply)
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="settings-ok-btn"
              disabled={saving}
              onClick={() => saveSettings(true)}
            >
              <Check size={13} /> 确定 (OK)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default IntelliJSettingsModal;
