import React, { useEffect, useMemo, useState } from 'react';
import {
  Blocks, Check, ChevronDown, ChevronRight, Code2, Coffee, Cpu, Database,
  Download, FileCode2, FileText, FolderOpen, GitBranch, Globe, HardDrive,
  Keyboard, Layers, Palette, Play, Plus, RefreshCw, RotateCcw, Search,
  Settings, Sparkles, Terminal, Trash2, Type, Upload, Wrench, X,
} from 'lucide-react';
import { api } from '../../api/client';
import { ImportedTheme, LiveTemplate, NodeProjectInfo, PluginManifest, ProjectModel, RoleColorRule } from '../../types';
import { DEFAULT_ROLE_COLOR_RULES, resolveRoleRules } from '../../editor/roleColorizer';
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
  workspaceName?: string;
  workspaceRoot?: string;
  projectModel?: ProjectModel | null;
  onClose: () => void;
  onStateSaved: (nextState: any) => void;
  onThemeChange: (themeId: string) => void;
  onImportThemeFile: (file: File) => void;
  onOpenFileInEditor: (filePath: string) => void;
  onTrimMemory?: () => void;
  onOpenMigrate?: () => void;
  onOpenUpdates?: () => void;
  onOpenPluginWindow?: (pluginId: string) => void;
  onActivateJoyCode?: () => void;
  onOpenAiHub?: () => void;
  onOpenPythonConsole?: () => void;
  onOpenTestRunner?: () => void;
  onImportDbFromJetBrains?: () => void;
  onPluginsChanged?: () => void;
  onTemplatesChanged?: () => void;
}

export type SettingsNodeId =
  | 'appearance'
  | 'system-general'
  | 'system'
  | 'updates'
  | 'ide-settings'
  | 'keymap'
  | 'editor'
  | 'editor-font'
  | 'color-scheme'
  | 'code-style'
  | 'file-encodings'
  | 'file-types'
  | 'live-templates'
  | 'inspections'
  | 'plugins'
  | 'project-structure'
  | 'python'
  | 'git'
  | 'git-commit'
  | 'maven'
  | 'gradle'
  | 'java'
  | 'python-console-settings'
  | 'test-runner-settings'
  | 'nodejs'
  | 'typescript'
  | 'database-settings'
  | 'jupyter-markdown'
  | 'terminal-settings'
  | 'actions-on-save'
  | 'ai-settings'
  | 'web-preview-settings';

interface TreeGroup {
  id: string;
  label: string;
  standaloneNode?: SettingsNodeId;
  icon?: React.ReactNode;
  keywords?: string;
  children?: {
    id: SettingsNodeId;
    label: string;
    breadcrumb: string;
    keywords: string;
    icon: React.ReactNode;
  }[];
}

const KEYMAP_REFERENCE: { group: string; action: string; shortcut: string }[] = [
  { group: 'Main Menu', action: 'Search Everywhere (Classes / Files / Symbols / Actions)', shortcut: 'Double Shift' },
  { group: 'Main Menu', action: 'Settings / Preferences', shortcut: 'Ctrl+Alt+S / ⌘,' },
  { group: 'Main Menu', action: 'Project Structure', shortcut: 'Ctrl+Alt+Shift+S / ⌘;' },
  { group: 'Main Menu', action: 'Find Action / Command Palette', shortcut: '⌘⇧A' },
  { group: 'Main Menu', action: 'Recent Files', shortcut: '⌘E' },
  { group: 'Navigation', action: 'Go to File', shortcut: '⌘⇧O' },
  { group: 'Navigation', action: 'Go to Declaration / Usages', shortcut: '⌘B / ⌘+Click' },
  { group: 'Navigation', action: 'Go to Implementation(s)', shortcut: '⌘⌥B' },
  { group: 'Navigation', action: 'File Structure Popup', shortcut: '⌘F12' },
  { group: 'Navigation', action: 'Navigate Back / Forward', shortcut: '⌘[ / ⌘]' },
  { group: 'Navigation', action: 'Find in Files (Global Search)', shortcut: '⌘⇧F' },
  { group: 'Editor', action: 'Show Context Actions / Quick-Fix', shortcut: '⌥Enter' },
  { group: 'Editor', action: 'Reformat Code', shortcut: '⌘⌥L' },
  { group: 'Editor', action: 'Optimize Imports', shortcut: '⌃⌥O' },
  { group: 'Editor', action: 'Rename Symbol (Project-Wide)', shortcut: '⇧F6' },
  { group: 'Editor', action: 'Duplicate Line / Delete Line', shortcut: '⌘D / ⌘⌫' },
  { group: 'Editor', action: 'Toggle Line Comment', shortcut: '⌘/' },
  { group: 'Editor', action: 'Split Right', shortcut: '⌘\\' },
  { group: 'Version Control', action: 'Commit Tool Window', shortcut: '⌘K' },
  { group: 'Version Control', action: 'Update Project (Git Pull)', shortcut: '⌘T' },
  { group: 'Version Control', action: 'Push Commits', shortcut: '⌘⇧K' },
  { group: 'Run & Tools', action: 'Run Selected Configuration', shortcut: '⌃R / Shift+F10' },
  { group: 'Run & Tools', action: 'Toggle Embedded Terminal', shortcut: '⌥F12' },
  { group: 'AI & JoyCode', action: 'Inline AI Edit / Generate at Cursor', shortcut: '⌘I' },
  { group: 'AI & JoyCode', action: 'Toggle AI Studio / JoyCode Panel', shortcut: '⌘⇧I' },
];

export const IntelliJSettingsModal: React.FC<IntelliJSettingsModalProps> = ({
  open,
  initialSection,
  appState,
  importedThemes,
  workspaceName,
  workspaceRoot,
  projectModel,
  onClose,
  onStateSaved,
  onThemeChange,
  onImportThemeFile,
  onOpenFileInEditor,
  onTrimMemory,
  onOpenMigrate,
  onOpenUpdates,
  onOpenPluginWindow,
  onActivateJoyCode,
  onOpenAiHub,
  onOpenPythonConsole,
  onOpenTestRunner,
  onImportDbFromJetBrains,
  onPluginsChanged,
  onTemplatesChanged,
}) => {
  const [activeNode, setActiveNode] = useState<SettingsNodeId>((initialSection as SettingsNodeId) || 'appearance');
  const [filter, setFilter] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    'grp-appearance': true,
    'grp-editor': true,
    'grp-project': true,
    'grp-vcs': true,
    'grp-build': true,
    'grp-lang': true,
    'grp-tools': true,
  });

  const [saving, setSaving] = useState(false);
  const [syncingJB, setSyncingJB] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  // Editable draft of AppState
  const [draft, setDraft] = useState<any>({});
  const [mavenInfo, setMavenInfo] = useState<MavenSettingsInfo | null>(null);
  const [pyInfo, setPyInfo] = useState<any>({});
  const [nodeProjects, setNodeProjects] = useState<NodeProjectInfo[]>([]);
  const [plugins, setPlugins] = useState<PluginManifest[]>([]);
  const [pluginFilter, setPluginFilter] = useState('');
  const [templates, setTemplates] = useState<LiveTemplate[]>([]);
  const [tplFilter, setTplFilter] = useState('');
  const [newTpl, setNewTpl] = useState({ abbrev: '', language: 'java', description: '', template: '' });
  const [keymapFilter, setKeymapFilter] = useState('');
  const [newAssocExt, setNewAssocExt] = useState('');
  const [newAssocLang, setNewAssocLang] = useState('html');
  const [newGlob, setNewGlob] = useState('');
  const [newRoleDraft, setNewRoleDraft] = useState<{ name: string; color: string; keywords: string }>({ name: '', color: '#fb7185', keywords: '' });
  const [pipPkgName, setPipPkgName] = useState('');
  const [pipBusy, setPipBusy] = useState(false);
  const [venvBusy, setVenvBusy] = useState(false);
  const [gitCfg, setGitCfg] = useState<{ userName: string; userEmail: string; version: string; gitBin: string }>({
    userName: '',
    userEmail: '',
    version: '',
    gitBin: 'git',
  });

  const projectLabel = workspaceName ? `Project: ${workspaceName}` : 'Project';

  const settingsTree: TreeGroup[] = useMemo(() => [
    {
      id: 'grp-appearance',
      label: 'Appearance & Behavior',
      children: [
        { id: 'appearance', label: 'Appearance', breadcrumb: 'Appearance & Behavior › Appearance', keywords: 'theme dark light darcula compact ui 外观 主题 黑暗模式 浅色', icon: <Palette size={12.5} color="#60a5fa" /> },
        { id: 'system-general', label: 'System Settings', breadcrumb: 'Appearance & Behavior › System Settings', keywords: 'reopen startup project directory autosave memory ram 系统 内存 启动', icon: <HardDrive size={12.5} color="#94a3b8" /> },
        { id: 'system', label: 'HTTP Proxy', breadcrumb: 'Appearance & Behavior › System Settings › HTTP Proxy', keywords: 'proxy http https network 代理 网络', icon: <Globe size={12.5} color="#38bdf8" /> },
        { id: 'updates', label: 'Updates', breadcrumb: 'Appearance & Behavior › System Settings › Updates', keywords: 'update upgrade auto check version 更新 升级', icon: <Download size={12.5} color="#34d399" /> },
        { id: 'ide-settings', label: 'Manage IDE Settings', breadcrumb: 'Appearance & Behavior › Manage IDE Settings', keywords: 'import export reset default settings migrate intellij vscode eclipse 导入 导出 重置', icon: <Layers size={12.5} color="#a78bfa" /> },
      ],
    },
    {
      id: 'grp-keymap',
      label: 'Keymap',
      standaloneNode: 'keymap',
      icon: <Keyboard size={12.5} color="#a78bfa" />,
      keywords: 'keymap shortcut keybinding intellij pycharm webstorm vscode eclipse 快捷键 键位',
    },
    {
      id: 'grp-editor',
      label: 'Editor',
      children: [
        { id: 'editor', label: 'General', breadcrumb: 'Editor › General', keywords: 'editor wrap minimap autosave sticky scroll line numbers brackets 编辑器 换行 缩略图 行号', icon: <Code2 size={12.5} color="#34d399" /> },
        { id: 'editor-font', label: 'Font', breadcrumb: 'Editor › Font', keywords: 'font family size line height ligatures monospace jetbrains mono 字体 字号 连字 行高', icon: <Type size={12.5} color="#60a5fa" /> },
        { id: 'color-scheme', label: 'Color Scheme', breadcrumb: 'Editor › Color Scheme', keywords: 'color scheme syntax theme icls semantic role highlight scope 配色 语法高亮 语义 职能 着色 分层', icon: <Palette size={12.5} color="#f472b6" /> },
        { id: 'code-style', label: 'Code Style', breadcrumb: 'Editor › Code Style', keywords: 'code style tab spaces indent eol lf crlf format 代码风格 缩进 换行符', icon: <FileCode2 size={12.5} color="#38bdf8" /> },
        { id: 'file-encodings', label: 'File Encodings', breadcrumb: 'Editor › File Encodings', keywords: 'encoding utf-8 gbk bom charset 文件编码', icon: <FileText size={12.5} color="#fbbf24" /> },
        { id: 'file-types', label: 'File Types', breadcrumb: 'Editor › File Types', keywords: 'file types association extension ignore excluded globs 文件类型 关联 排除', icon: <FileCode2 size={12.5} color="#94a3b8" /> },
        { id: 'live-templates', label: 'Live Templates', breadcrumb: 'Editor › Live Templates', keywords: 'live templates snippets psvm sout pytest ifmain 代码模板 片段', icon: <Sparkles size={12.5} color="#f59e0b" /> },
        { id: 'inspections', label: 'Inlay Hints & Inspections', breadcrumb: 'Editor › Inlay Hints & Inspections', keywords: 'inspections diagnostics inlay hints gutter icons blame 检查 提示', icon: <Check size={12.5} color="#34d399" /> },
      ],
    },
    {
      id: 'grp-plugins',
      label: 'Plugins',
      standaloneNode: 'plugins',
      icon: <Blocks size={12.5} color="#38bdf8" />,
      keywords: 'plugins marketplace joycode devhelper jcef jar vsix extension 插件 扩展',
    },
    {
      id: 'grp-project',
      label: projectLabel,
      children: [
        { id: 'project-structure', label: 'Project Structure', breadcrumb: `${projectLabel} › Project Structure`, keywords: 'project structure modules sources resources excluded sdk 项目结构 模块 源码目录', icon: <FolderOpen size={12.5} color="#fbbf24" /> },
        { id: 'python', label: 'Python Interpreter', breadcrumb: `${projectLabel} › Python Interpreter`, keywords: 'python pycharm venv conda poetry pyenv pip packages interpreter 解释器 虚拟环境 包管理', icon: <Terminal size={12.5} color="#38bdf8" /> },
      ],
    },
    {
      id: 'grp-vcs',
      label: 'Version Control',
      children: [
        { id: 'git', label: 'Git', breadcrumb: 'Version Control › Git', keywords: 'git executable path user.name user.email clone ssh 版本控制', icon: <GitBranch size={12.5} color="#f472b6" /> },
        { id: 'git-commit', label: 'Commit & Ignored Files', breadcrumb: 'Version Control › Commit', keywords: 'commit devhelper joycode unversioned gitignore reformat 提交 规范', icon: <GitBranch size={12.5} color="#34d399" /> },
      ],
    },
    {
      id: 'grp-build',
      label: 'Build, Execution, Deployment',
      children: [
        { id: 'maven', label: 'Build Tools › Maven', breadcrumb: 'Build, Execution, Deployment › Build Tools › Maven', keywords: 'maven mvn settings.xml localRepository m2 mirror aliyun vm options offline 仓库', icon: <Wrench size={12.5} color="#f59e0b" /> },
        { id: 'gradle', label: 'Build Tools › Gradle', breadcrumb: 'Build, Execution, Deployment › Build Tools › Gradle', keywords: 'gradle wrapper gradle_user_home 构建', icon: <Wrench size={12.5} color="#10b981" /> },
        { id: 'java', label: 'Compiler & Java / JDK', breadcrumb: 'Build, Execution, Deployment › Compiler & Java / JDK', keywords: 'java jdk java_home compiler sdk jvm', icon: <Coffee size={12.5} color="#fb923c" /> },
        { id: 'python-console-settings', label: 'Console › Python Console', breadcrumb: 'Build, Execution, Deployment › Console › Python Console', keywords: 'python console sciview repl matplotlib dataframe 控制台', icon: <Terminal size={12.5} color="#38bdf8" /> },
        { id: 'test-runner-settings', label: 'Test Runner', breadcrumb: 'Build, Execution, Deployment › Test Runner', keywords: 'pytest unittest test runner vitest jest go test 测试运行器', icon: <Play size={12.5} color="#34d399" /> },
      ],
    },
    {
      id: 'grp-lang',
      label: 'Languages & Frameworks',
      children: [
        { id: 'nodejs', label: 'Node.js & npm', breadcrumb: 'Languages & Frameworks › Node.js', keywords: 'node npm pnpm yarn bun webstorm package.json', icon: <Code2 size={12.5} color="#34d399" /> },
        { id: 'typescript', label: 'TypeScript & JavaScript', breadcrumb: 'Languages & Frameworks › TypeScript', keywords: 'typescript javascript tsc eslint prettier webstorm', icon: <Code2 size={12.5} color="#60a5fa" /> },
        { id: 'database-settings', label: 'SQL Dialects & Database', breadcrumb: 'Languages & Frameworks › SQL Dialects', keywords: 'sql mysql postgresql sqlite redis elasticsearch datagrip dbeaver 数据库 方言', icon: <Database size={12.5} color="#38bdf8" /> },
        { id: 'jupyter-markdown', label: 'Jupyter & Markdown', breadcrumb: 'Languages & Frameworks › Jupyter & Markdown', keywords: 'jupyter ipynb notebook markdown mermaid preview 笔记本', icon: <FileText size={12.5} color="#a78bfa" /> },
      ],
    },
    {
      id: 'grp-tools',
      label: 'Tools',
      children: [
        { id: 'terminal-settings', label: 'Terminal', breadcrumb: 'Tools › Terminal', keywords: 'terminal shell zsh bash powershell cmd 终端', icon: <Terminal size={12.5} color="#94a3b8" /> },
        { id: 'actions-on-save', label: 'Actions on Save', breadcrumb: 'Tools › Actions on Save', keywords: 'actions on save reformat optimize imports trim whitespace 保存时操作 自动格式化 优化导入', icon: <Check size={12.5} color="#34d399" /> },
        { id: 'ai-settings', label: 'AI Assistant & JoyCode', breadcrumb: 'Tools › AI Assistant & JoyCode', keywords: 'ai assistant joycode devhelper claude codex antigravity deepseek gemini 模型', icon: <Sparkles size={12.5} color="#a78bfa" /> },
        { id: 'web-preview-settings', label: 'Web Browsers & Preview', breadcrumb: 'Tools › Web Browsers & Preview', keywords: 'web preview browser viewport responsive webstorm 预览 浏览器', icon: <Globe size={12.5} color="#60a5fa" /> },
      ],
    },
  ], [projectLabel]);

  const hydrateDraftFromState = (st: any) => ({
    activeTheme: st?.activeTheme || 'darcula',
    keymap: st?.keymap || 'intellij-mac',
    fontSize: st?.fontSize || 13,
    fontFamily: st?.fontFamily || 'JetBrains Mono',
    lineHeight: st?.lineHeight || 1.5,
    tabSize: st?.tabSize || 4,
    insertSpaces: st?.insertSpaces !== false,
    wordWrap: st?.wordWrap || 'off',
    minimap: Boolean(st?.minimap),
    formatOnSave: Boolean(st?.formatOnSave),
    optimizeImportsOnSave: Boolean(st?.optimizeImportsOnSave),
    autoSave: st?.autoSave || 'off',
    trimTrailingWhitespace: Boolean(st?.trimTrailingWhitespace),
    encoding: st?.encoding || 'UTF-8',
    defaultEol: st?.defaultEol || 'LF',
    terminalShell: st?.terminalShell || '',
    pythonInterpreter: st?.pythonInterpreter || '',
    javaHome: st?.javaHome || '',
    mavenHome: st?.mavenHome || '',
    mavenSettingsPath: st?.mavenSettingsPath || '',
    mavenLocalRepo: st?.mavenLocalRepo || '',
    mavenVmOptions: st?.mavenVmOptions || '',
    mavenOffline: Boolean(st?.mavenOffline),
    gradleHome: st?.gradleHome || '',
    gradleUserHome: st?.gradleUserHome || '',
    gitPath: st?.gitPath || '',
    defaultCloneDir: st?.defaultCloneDir || '',
    httpProxy: st?.httpProxy || '',
    excludedGlobs: Array.isArray(st?.excludedGlobs) ? st.excludedGlobs : ['node_modules', 'target', 'dist', '.venv', '__pycache__'],
    fileAssociations: st?.fileAssociations ? { ...st.fileAssociations } : {},
    fontLigatures: st?.fontLigatures !== false,
    stickyScroll: st?.stickyScroll !== false,
    bracketColorization: st?.bracketColorization !== false,
    showLineNumbers: st?.showLineNumbers !== false,
    reopenLastProject: st?.reopenLastProject !== false,
    autoCheckUpdates: st?.autoCheckUpdates !== false,
    defaultCommitStyle: st?.defaultCommitStyle || 'jd-devhelper',
    commitReformat: Boolean(st?.commitReformat),
    commitOptimizeImports: Boolean(st?.commitOptimizeImports),
    defaultTestRunner: st?.defaultTestRunner || 'auto',
    nodePath: st?.nodePath || '',
    packageManager: st?.packageManager || 'auto',
    sqlDefaultLimit: st?.sqlDefaultLimit || 500,
    markdownDefaultView: st?.markdownDefaultView || 'split',
    compactUi: Boolean(st?.compactUi),
    semanticHighlighting: st?.semanticHighlighting !== false,
    semanticVarColors: Boolean(st?.semanticVarColors),
    roleHighlightEnabled: st?.roleHighlightEnabled !== false,
    roleHighlightStyle: st?.roleHighlightStyle || 'both',
    scopeFileColors: st?.scopeFileColors !== false,
    customRoleColors: resolveRoleRules(st?.customRoleColors),
  });

  const initialThemeRef = React.useRef<string>(appState?.activeTheme || 'darcula');

  const refreshPlugins = () => api<PluginManifest[]>('/api/jetbrains/plugins').then((l) => setPlugins(l || [])).catch(() => {});
  const refreshTemplates = () => api<LiveTemplate[]>('/api/jetbrains/live-templates').then((l) => setTemplates(l || [])).catch(() => {});
  const refreshPython = (pyPath?: string) =>
    api<any>(`/api/python/inspect${pyPath ? `?python=${encodeURIComponent(pyPath)}` : ''}`).then((d) => d && setPyInfo(d)).catch(() => {});

  const handleCancel = React.useCallback(() => {
    const origTheme = initialThemeRef.current;
    if (origTheme && draft?.activeTheme && draft.activeTheme !== origTheme) {
      onThemeChange(origTheme);
    }
    onClose();
  }, [draft?.activeTheme, onThemeChange, onClose]);

  useEffect(() => {
    if (!open) return;
    initialThemeRef.current = appState?.activeTheme || 'darcula';
    if (initialSection) {
      setActiveNode(initialSection as SettingsNodeId);
    }
    setDraft(hydrateDraftFromState(appState));
    setStatusMsg('');
    setConfirmReset(false);

    api<MavenSettingsInfo>('/api/maven/settings').then(setMavenInfo).catch(() => {});
    refreshPython(appState?.pythonInterpreter);
    api<any>('/api/git/config').then((c) => c && setGitCfg((prev) => ({ ...prev, ...c }))).catch(() => {});
    api<NodeProjectInfo[]>('/api/node/inspect').then((n) => setNodeProjects(n || [])).catch(() => {});
    refreshPlugins();
    refreshTemplates();
  }, [open, initialSection, appState?.mavenHome, appState?.mavenSettingsPath, appState?.mavenLocalRepo, appState?.javaHome]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, handleCancel]);

  const filteredTree = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return settingsTree;
    const out: TreeGroup[] = [];
    for (const grp of settingsTree) {
      if (grp.standaloneNode) {
        const hay = `${grp.label} ${grp.keywords || ''}`.toLowerCase();
        if (hay.includes(q)) out.push(grp);
      } else if (grp.children) {
        const grpMatch = grp.label.toLowerCase().includes(q);
        const kids = grpMatch
          ? grp.children
          : grp.children.filter((c) => `${c.label} ${c.breadcrumb} ${c.keywords}`.toLowerCase().includes(q));
        if (kids.length > 0) out.push({ ...grp, children: kids });
      }
    }
    return out;
  }, [filter, settingsTree]);

  const allVisibleNodeIds = useMemo(() => {
    const ids: SettingsNodeId[] = [];
    for (const g of filteredTree) {
      if (g.standaloneNode) ids.push(g.standaloneNode);
      if (g.children) g.children.forEach((c) => ids.push(c.id));
    }
    return ids;
  }, [filteredTree]);

  useEffect(() => {
    if (allVisibleNodeIds.length > 0 && !allVisibleNodeIds.includes(activeNode)) {
      setActiveNode(allVisibleNodeIds[0]);
    }
  }, [allVisibleNodeIds, activeNode]);

  const activeBreadcrumb = useMemo(() => {
    for (const g of settingsTree) {
      if (g.standaloneNode === activeNode) return g.label;
      const found = g.children?.find((c) => c.id === activeNode);
      if (found) return found.breadcrumb;
    }
    return 'Settings';
  }, [activeNode, settingsTree]);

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
      if (payload.activeTheme) {
        initialThemeRef.current = payload.activeTheme;
        if (payload.activeTheme !== appState?.activeTheme) {
          onThemeChange(payload.activeTheme);
        }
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

  const handleResetDefaults = async () => {
    setSaving(true);
    try {
      const nextState = await api<any>('/api/workspace/state/reset', { method: 'POST', body: '{}' });
      const nextTheme = nextState.activeTheme || 'darcula';
      initialThemeRef.current = nextTheme;
      setDraft(hydrateDraftFromState(nextState));
      onThemeChange(nextTheme);
      onStateSaved(nextState);
      setConfirmReset(false);
      setStatusMsg('✓ 已恢复 JetBrains 默认设置（最近工程与书签已保留）');
    } catch (e: any) {
      setStatusMsg(`恢复失败: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleExportSettingsJSON = () => {
    const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'masterbrain-settings.json';
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg('✓ 已导出 masterbrain-settings.json');
  };

  const handleAddTemplate = async () => {
    if (!newTpl.abbrev.trim() || !newTpl.template.trim()) return;
    try {
      const list = await api<LiveTemplate[]>('/api/jetbrains/live-templates', {
        method: 'POST',
        body: JSON.stringify(newTpl),
      });
      setTemplates(list || []);
      setNewTpl({ abbrev: '', language: newTpl.language, description: '', template: '' });
      onTemplatesChanged?.();
      setStatusMsg(`✓ 已添加 Live Template: ${newTpl.abbrev}`);
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    }
  };

  const handleDeleteTemplate = async (lang: string, abbrev: string) => {
    try {
      const list = await api<LiveTemplate[]>(
        `/api/jetbrains/live-templates?language=${encodeURIComponent(lang)}&abbrev=${encodeURIComponent(abbrev)}`,
        { method: 'DELETE' }
      );
      setTemplates(list || []);
      onTemplatesChanged?.();
      setStatusMsg(`已移除模板 ${abbrev}`);
    } catch {}
  };

  const handleTogglePlugin = async (p: PluginManifest) => {
    try {
      await api('/api/jetbrains/plugins', {
        method: 'POST',
        body: JSON.stringify({ id: p.id, enabled: !p.enabled }),
      });
      await refreshPlugins();
      onPluginsChanged?.();
    } catch {}
  };

  const handleDeletePlugin = async (id: string) => {
    try {
      await api(`/api/jetbrains/plugins?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      await refreshPlugins();
      onPluginsChanged?.();
      setStatusMsg(`已卸载插件 ${id}`);
    } catch {}
  };

  const handleInstallPluginFile = async (file: File) => {
    try {
      const fd = new FormData();
      fd.append('file', file);
      await api('/api/plugins/install-file', { method: 'POST', body: fd });
      await refreshPlugins();
      onPluginsChanged?.();
      setStatusMsg(`✓ 已安装插件包 ${file.name}`);
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    }
  };

  const handleCreateVenv = async () => {
    setVenvBusy(true);
    try {
      const res = await api<{ ok: boolean; pythonPath?: string; interpreter?: string; pythonInfo?: any }>('/api/python/venv/create', {
        method: 'POST',
        body: JSON.stringify({ basePython: draft.pythonInterpreter || pyInfo.activePython || '', dirName: '.venv', activate: true }),
      });
      const pyBin = res?.pythonPath || res?.interpreter;
      if (pyBin) {
        setDraft((prev: any) => ({ ...prev, pythonInterpreter: pyBin }));
        if (res?.pythonInfo) setPyInfo(res.pythonInfo);
        else await refreshPython(pyBin);
        setStatusMsg(`✓ 已创建项目虚拟环境: ${pyBin}`);
      }
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    } finally {
      setVenvBusy(false);
    }
  };

  const handlePipOp = async (op: 'install' | 'upgrade' | 'uninstall', pkg: string) => {
    const name = pkg.trim();
    if (!name) return;
    setPipBusy(true);
    try {
      const targetPy = draft.pythonInterpreter || pyInfo.activePython || '';
      await api('/api/python/packages', {
        method: 'POST',
        body: JSON.stringify({ op, package: name, pythonBin: targetPy }),
      });
      setPipPkgName('');
      await refreshPython(targetPy);
      setStatusMsg(`✓ pip ${op} ${name} 完成`);
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    } finally {
      setPipBusy(false);
    }
  };

  const filteredPlugins = plugins.filter((p) => {
    const q = pluginFilter.trim().toLowerCase();
    if (!q) return true;
    return `${p.name} ${p.id} ${p.description} ${p.sourceIde || ''}`.toLowerCase().includes(q);
  });

  const filteredTemplates = templates.filter((t) => {
    const q = tplFilter.trim().toLowerCase();
    if (!q) return true;
    return `${t.abbrev} ${t.language} ${t.description} ${t.template}`.toLowerCase().includes(q);
  });

  const filteredKeymap = KEYMAP_REFERENCE.filter((k) => {
    const q = keymapFilter.trim().toLowerCase();
    if (!q) return true;
    return `${k.group} ${k.action} ${k.shortcut}`.toLowerCase().includes(q);
  });

  return (
    <div className="modal-backdrop" onClick={handleCancel}>
      <div
        className="modal-box"
        data-testid="intellij-settings-modal"
        style={{ width: 980, maxWidth: '96vw', height: 640, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Uniform 38px JetBrains Modal Header */}
        <div className="panel-header" style={{ height: 38, padding: '0 14px', flexShrink: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700 }}>
            <Settings size={14} color="var(--accent-text)" />
            <span>Settings</span>
            <span className="pill" style={{ fontSize: 10 }}>{fmtShortcut('Ctrl+Alt+S')}</span>
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleCancel} title="Close (Esc)">
            <X size={13} />
          </button>
        </div>

        {/* Body: Authentic Collapsible Multi-Level JetBrains Tree + Content Pane */}
        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '268px 1fr' }}>
          {/* Left Tree Navigation */}
          <div
            data-testid="settings-tree-sidebar"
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
                  style={{ width: '100%', paddingLeft: 26, paddingRight: filter ? 24 : 8, height: 27, fontSize: 11.5 }}
                  placeholder="搜索设置 (Maven / Python / Font / Plugins)..."
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
                {filter && (
                  <button
                    type="button"
                    onClick={() => setFilter('')}
                    style={{
                      position: 'absolute', right: 6, background: 'none', border: 'none',
                      color: 'var(--text-muted)', cursor: 'pointer', padding: 2, display: 'flex',
                    }}
                    title="Clear search"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '6px 6px', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {filteredTree.map((grp) => {
                if (grp.standaloneNode) {
                  const active = activeNode === grp.standaloneNode;
                  return (
                    <button
                      key={grp.id}
                      type="button"
                      data-testid={`settings-nav-${grp.standaloneNode}`}
                      onClick={() => setActiveNode(grp.standaloneNode!)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 7,
                        padding: '6px 10px 6px 22px',
                        borderRadius: 6,
                        border: 'none',
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                        background: active ? 'var(--bg-active)' : 'transparent',
                        color: active ? 'var(--accent-text)' : 'var(--text-primary)',
                        boxShadow: active ? 'inset 2px 0 0 var(--accent)' : 'none',
                      }}
                    >
                      {grp.icon}
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{grp.label}</span>
                      {grp.standaloneNode === 'plugins' && plugins.length > 0 && (
                        <span className="pill" style={{ fontSize: 9.5, padding: '0 5px' }}>{plugins.length}</span>
                      )}
                    </button>
                  );
                }

                const isOpen = Boolean(filter.trim()) || expandedGroups[grp.id] !== false;
                return (
                  <div key={grp.id} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <button
                      type="button"
                      data-testid={`settings-group-${grp.id}`}
                      onClick={() => setExpandedGroups((prev) => ({ ...prev, [grp.id]: !isOpen }))}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '5px 6px',
                        borderRadius: 5,
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{grp.label}</span>
                    </button>
                    {isOpen && grp.children?.map((item) => {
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
                            gap: 7,
                            padding: '5px 10px 5px 24px',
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
                );
              })}
              {filteredTree.length === 0 && (
                <div style={{ padding: 14, fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'center' }}>
                  无匹配设置项
                </div>
              )}
            </div>
          </div>

          {/* Right Settings Content Pane */}
          <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
            {/* Authentic JetBrains Breadcrumb Strip */}
            <div
              data-testid="settings-breadcrumb"
              style={{
                padding: '9px 20px',
                borderBottom: '1px solid var(--border)',
                background: 'var(--bg-panel)',
                fontSize: 12.5,
                fontWeight: 600,
                color: 'var(--text-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexShrink: 0,
              }}
            >
              <span>{activeBreadcrumb}</span>
              {activeNode === 'maven' && (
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
                          : `已完成扫描（来源：${res?.source || '本机环境'}）`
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
              )}
            </div>

            <div style={{ flex: 1, padding: '16px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* ==================== APPEARANCE ==================== */}
              {activeNode === 'appearance' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Theme (UI 主题 · 自动同步系统深浅标题栏)</span>
                    <select
                      className="select"
                      data-testid="settings-theme-select"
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
                        <option key={t.id} value={t.id}>{t.name} (导入主题)</option>
                      ))}
                    </select>
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Editor Font Size (全局字号)</span>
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
                      <span style={{ fontSize: 12, fontWeight: 600 }}>导入主题 (.icls / .theme.json)</span>
                      <label className="btn" style={{ justifyContent: 'center', cursor: 'pointer' }}>
                        <Upload size={12} /> 选择主题文件导入
                        <input
                          type="file"
                          accept=".icls,.xml,.json"
                          style={{ display: 'none' }}
                          onChange={(e) => e.target.files?.[0] && onImportThemeFile(e.target.files[0])}
                        />
                      </label>
                    </label>
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(draft.compactUi)}
                      onChange={(e) => setDraft({ ...draft, compactUi: e.target.checked })}
                    />
                    Compact Mode (JetBrains New UI 紧凑间距模式)
                  </label>
                </>
              )}

              {/* ==================== SYSTEM SETTINGS (GENERAL) ==================== */}
              {activeNode === 'system-general' && (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={draft.reopenLastProject !== false}
                      onChange={(e) => setDraft({ ...draft, reopenLastProject: e.target.checked })}
                    />
                    Reopen projects on startup (启动时自动恢复上次打开的工程与标签页)
                  </label>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Default project directory (新建/克隆工程默认目录)</span>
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

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Autosave (文件自动保存策略)</span>
                    <select className="select" value={draft.autoSave || 'off'} onChange={(e) => setDraft({ ...draft, autoSave: e.target.value })}>
                      <option value="off">Manual ({fmtShortcut('⌘S')})</option>
                      <option value="afterDelay">Save files if IDE is idle (IntelliJ 默认)</option>
                      <option value="onFocusChange">Save files when switching to a different application</option>
                    </select>
                  </label>

                  <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Memory Management</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>按需加载内核 · 目标冷启动 &lt;100MB</div>
                    </div>
                    {onTrimMemory && (
                      <button type="button" className="btn btn-sm" onClick={onTrimMemory}>
                        <Cpu size={12} color="var(--green-bright)" /> 立即释放内存
                      </button>
                    )}
                  </div>
                </>
              )}

              {/* ==================== HTTP PROXY (system) ==================== */}
              {activeNode === 'system' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Manual HTTP / HTTPS Proxy (Maven / Git / 插件市场 / 云端大模型)</span>
                    <input
                      className="input mono"
                      placeholder="http://127.0.0.1:7890（留空表示 No Proxy 直连）"
                      value={draft.httpProxy || ''}
                      onChange={(e) => setDraft({ ...draft, httpProxy: e.target.value })}
                    />
                  </label>
                  <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>内存管理</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>按需加载内核 · 目标常驻 &lt;100MB</div>
                    </div>
                    {onTrimMemory && (
                      <button type="button" className="btn btn-sm" onClick={onTrimMemory}>
                        <Cpu size={12} color="var(--green-bright)" /> 释放内存
                      </button>
                    )}
                  </div>
                </>
              )}

              {/* ==================== UPDATES ==================== */}
              {activeNode === 'updates' && (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={draft.autoCheckUpdates !== false}
                      onChange={(e) => setDraft({ ...draft, autoCheckUpdates: e.target.checked })}
                    />
                    Check IDE updates automatically (每小时执行版本号 + 构建时间戳双校验并主动弹窗)
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {onOpenUpdates && (
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => { onClose(); onOpenUpdates(); }}>
                        <Download size={12} /> 立即检查更新与无感升级
                      </button>
                    )}
                  </div>
                </>
              )}

              {/* ==================== MANAGE IDE SETTINGS ==================== */}
              {activeNode === 'ide-settings' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Import Settings &amp; Plugins</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>一键导入 IntelliJ IDEA / PyCharm / WebStorm / DataGrip / VS Code / Eclipse 全套配置、主题、数据库与插件。</div>
                      {onOpenMigrate && (
                        <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { onClose(); onOpenMigrate(); }}>
                          <Layers size={12} /> 打开导入向导
                        </button>
                      )}
                    </div>
                    <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Export Settings</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>将当前全部偏好设置导出为标准 JSON 备份文件。</div>
                      <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={handleExportSettingsJSON}>
                        <Download size={12} /> 导出 settings.json
                      </button>
                    </div>
                  </div>
                  <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Restore Default Settings</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>恢复 JetBrains 默认偏好设置（完整保留最近打开的工程与书签）。</div>
                    </div>
                    {!confirmReset ? (
                      <button type="button" className="btn btn-sm" data-testid="settings-reset-btn" onClick={() => setConfirmReset(true)}>
                        <RotateCcw size={12} /> 恢复默认
                      </button>
                    ) : (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="btn btn-sm" onClick={() => setConfirmReset(false)}>取消</button>
                        <button type="button" className="btn btn-primary btn-sm" data-testid="settings-reset-confirm-btn" onClick={handleResetDefaults}>确认恢复</button>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* ==================== KEYMAP ==================== */}
              {activeNode === 'keymap' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Keymap Preset (快捷键方案)</span>
                      <select
                        className="select"
                        data-testid="settings-keymap-select"
                        value={draft.keymap || 'intellij-mac'}
                        onChange={(e) => setDraft({ ...draft, keymap: e.target.value })}
                      >
                        <option value="intellij-mac">macOS (IntelliJ IDEA / PyCharm / WebStorm)</option>
                        <option value="intellij-win">Windows / Linux (IntelliJ IDEA / PyCharm)</option>
                        <option value="vscode">Visual Studio Code</option>
                        <option value="eclipse">Eclipse IDE</option>
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Filter Actions (搜索快捷键)</span>
                      <input
                        className="input"
                        placeholder="搜索命令名或快捷键..."
                        value={keymapFilter}
                        onChange={(e) => setKeymapFilter(e.target.value)}
                      />
                    </label>
                  </div>
                  <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                    <div style={{ maxHeight: 330, overflowY: 'auto' }}>
                      {filteredKeymap.map((k, idx) => (
                        <div
                          key={`${k.group}-${k.action}`}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                            padding: '6px 10px', fontSize: 11.5,
                            borderTop: idx > 0 ? '1px solid var(--border)' : 'none',
                            background: idx % 2 === 0 ? 'var(--bg-panel)' : 'var(--bg-panel-alt)',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <span className="pill" style={{ fontSize: 9.5, flexShrink: 0 }}>{k.group}</span>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{k.action}</span>
                          </div>
                          <code className="mono" style={{ fontSize: 11, color: 'var(--accent-text)', flexShrink: 0 }}>{fmtShortcut(k.shortcut)}</code>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* ==================== EDITOR -> GENERAL ==================== */}
              {activeNode === 'editor' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Soft-Wrap (自动换行)</span>
                      <select className="select" value={draft.wordWrap || 'off'} onChange={(e) => setDraft({ ...draft, wordWrap: e.target.value })}>
                        <option value="off">Off (不自动换行)</option>
                        <option value="on">On (自动换行)</option>
                        <option value="bounded">Bounded (按标尺列换行)</option>
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Auto Save (自动保存)</span>
                      <select className="select" value={draft.autoSave || 'off'} onChange={(e) => setDraft({ ...draft, autoSave: e.target.value })}>
                        <option value="off">Manual ({fmtShortcut('⌘S')})</option>
                        <option value="afterDelay">After Delay (IntelliJ 风格)</option>
                        <option value="onFocusChange">On Focus Change</option>
                      </select>
                    </label>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 12 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                      <input type="checkbox" checked={draft.showLineNumbers !== false} onChange={(e) => setDraft({ ...draft, showLineNumbers: e.target.checked })} />
                      Show line numbers (显示行号)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                      <input type="checkbox" checked={draft.stickyScroll !== false} onChange={(e) => setDraft({ ...draft, stickyScroll: e.target.checked })} />
                      Show sticky lines while scrolling (Sticky Scroll)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                      <input type="checkbox" checked={draft.bracketColorization !== false} onChange={(e) => setDraft({ ...draft, bracketColorization: e.target.checked })} />
                      Bracket pair colorization (彩虹括号配对)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                      <input type="checkbox" checked={Boolean(draft.minimap)} onChange={(e) => setDraft({ ...draft, minimap: e.target.checked })} />
                      Show Minimap (右侧代码缩略图，关闭更省内存)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                      <input type="checkbox" checked={Boolean(draft.trimTrailingWhitespace)} onChange={(e) => setDraft({ ...draft, trimTrailingWhitespace: e.target.checked })} />
                      Strip trailing spaces on Save (保存清理行尾空格)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                      <input type="checkbox" checked={Boolean(draft.formatOnSave)} onChange={(e) => setDraft({ ...draft, formatOnSave: e.target.checked })} />
                      Reformat code on Save (保存自动格式化)
                    </label>
                  </div>
                </>
              )}

              {/* ==================== EDITOR -> FONT ==================== */}
              {activeNode === 'editor-font' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 0.75fr 0.75fr', gap: 10 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Font (字体族)</span>
                      <input className="input mono" data-testid="settings-font-family-input" value={draft.fontFamily || ''} onChange={(e) => setDraft({ ...draft, fontFamily: e.target.value })} />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Size (字号)</span>
                      <input className="input" type="number" min={10} max={26} value={draft.fontSize || 13} onChange={(e) => setDraft({ ...draft, fontSize: Number(e.target.value) })} />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Line height (行高)</span>
                      <input className="input" type="number" step="0.1" min={1.1} max={2.2} value={draft.lineHeight || 1.5} onChange={(e) => setDraft({ ...draft, lineHeight: Number(e.target.value) })} />
                    </label>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      data-testid="settings-font-ligatures-checkbox"
                      checked={draft.fontLigatures !== false}
                      onChange={(e) => setDraft({ ...draft, fontLigatures: e.target.checked })}
                    />
                    Enable ligatures (启用编程连字，如 <code className="mono">-&gt; != === &gt;=</code>)
                  </label>
                  <div
                    data-testid="settings-font-preview"
                    style={{
                      padding: 14, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-editor)',
                      fontFamily: `${draft.fontFamily || 'JetBrains Mono'}, monospace`,
                      fontSize: draft.fontSize || 13,
                      lineHeight: draft.lineHeight || 1.5,
                      fontVariantLigatures: draft.fontLigatures !== false ? 'normal' : 'none',
                      whiteSpace: 'pre',
                    }}
                  >
{`def compute_score(items: list[int]) -> float:
    return sum(x for x in items if x >= 0) / max(len(items), 1)  # != 0 => ok`}
                  </div>
                </>
              )}

              {/* ==================== EDITOR -> COLOR SCHEME ==================== */}
              {activeNode === 'color-scheme' && (() => {
                const roleList: RoleColorRule[] = Array.isArray(draft.customRoleColors) && draft.customRoleColors.length > 0
                  ? draft.customRoleColors
                  : resolveRoleRules(null);
                const builtInIds = new Set(DEFAULT_ROLE_COLOR_RULES.map((r) => r.id));
                const updateRoleAt = (idx: number, patch: Partial<RoleColorRule>) => {
                  const next = roleList.map((r, i) => (i === idx ? { ...r, ...patch } : r));
                  setDraft({ ...draft, customRoleColors: next });
                };
                const removeRoleAt = (idx: number) => {
                  setDraft({ ...draft, customRoleColors: roleList.filter((_, i) => i !== idx) });
                };
                const addCustomRole = () => {
                  const name = newRoleDraft.name.trim();
                  const kws = newRoleDraft.keywords.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
                  if (!name || kws.length === 0) return;
                  const id = `custom_${Date.now().toString(36)}`;
                  setDraft({
                    ...draft,
                    customRoleColors: [...roleList, { id, name, color: newRoleDraft.color || '#fb7185', keywords: kws, enabled: true }],
                  });
                  setNewRoleDraft({ name: '', color: '#fb7185', keywords: '' });
                };
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="settings-color-scheme-panel">
                    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10 }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1 }}>
                        <span style={{ fontSize: 12, fontWeight: 600 }}>Scheme (语法配色方案)</span>
                        <select
                          className="select"
                          value={draft.activeTheme || 'darcula'}
                          onChange={(e) => {
                            setDraft({ ...draft, activeTheme: e.target.value });
                            onThemeChange(e.target.value);
                          }}
                        >
                          <option value="darcula">Darcula (JetBrains Classic Dark)</option>
                          <option value="islands-dark">Midnight Obsidian (High-Contrast Dark)</option>
                          <option value="intellij-light">IntelliJ Light (Daylight)</option>
                          {importedThemes.map((t) => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                        </select>
                      </label>
                      <label className="btn btn-sm" style={{ cursor: 'pointer', height: 30 }}>
                        <Upload size={12} /> Import (.icls / .theme.json)
                        <input type="file" accept=".icls,.xml,.json" style={{ display: 'none' }} onChange={(e) => e.target.files?.[0] && onImportThemeFile(e.target.files[0])} />
                      </label>
                    </div>

                    {/* Semantic Syntax Highlighting */}
                    <div style={{ padding: 12, borderRadius: 8, background: 'var(--bg-surface-2)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-bright)' }}>
                        Semantic Syntax Highlighting (语义语法增强高亮)
                      </div>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          data-testid="settings-semantic-highlight-toggle"
                          checked={draft.semanticHighlighting !== false}
                          onChange={(e) => setDraft({ ...draft, semanticHighlighting: e.target.checked })}
                        />
                        <span>区分接口 / 类 / 枚举 / 注解 / 方法声明 / 字段 / 常量 / 泛型参数着色</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          data-testid="settings-semantic-var-toggle"
                          checked={Boolean(draft.semanticVarColors)}
                          onChange={(e) => setDraft({ ...draft, semanticVarColors: e.target.checked })}
                        />
                        <span>Semantic Highlighting · 局部变量与参数按名称分配 6 色独立着色</span>
                      </label>
                    </div>

                    {/* Architectural / Functional Role-Based Code Coloring */}
                    <div style={{ padding: 12, borderRadius: 8, background: 'var(--bg-surface-2)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-bright)' }}>
                          Functional Role Code Coloring (不同职能代码分层着色)
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: 11 }}
                          onClick={() => setDraft({ ...draft, customRoleColors: resolveRoleRules(null) })}
                        >
                          <RotateCcw size={11} /> 恢复默认配色
                        </button>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            data-testid="settings-role-highlight-toggle"
                            checked={draft.roleHighlightEnabled !== false}
                            onChange={(e) => setDraft({ ...draft, roleHighlightEnabled: e.target.checked })}
                          />
                          <span>按代码职能着装编辑器代码块</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            data-testid="settings-scope-colors-toggle"
                            checked={draft.scopeFileColors !== false}
                            onChange={(e) => setDraft({ ...draft, scopeFileColors: e.target.checked })}
                          />
                          <span>同步着色项目树与编辑器标签页 (File Colors)</span>
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                          <span style={{ color: 'var(--text-muted)' }}>着色风格</span>
                          <select
                            className="select"
                            data-testid="settings-role-style-select"
                            style={{ height: 26, fontSize: 11.5, padding: '0 8px' }}
                            value={draft.roleHighlightStyle || 'both'}
                            onChange={(e) => setDraft({ ...draft, roleHighlightStyle: e.target.value })}
                          >
                            <option value="both">左侧职能色条 + 柔和背景微晕</option>
                            <option value="gutter">仅左侧 3px 职能色条</option>
                            <option value="tint">仅柔和职能背景色</option>
                          </select>
                        </label>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {roleList.map((rule, idx) => (
                          <div
                            key={rule.id}
                            data-testid={`settings-role-row-${rule.id}`}
                            style={{
                              display: 'grid',
                              gridTemplateColumns: '20px 28px 185px 1fr 24px',
                              alignItems: 'center',
                              gap: 7,
                              padding: '5px 8px',
                              borderRadius: 6,
                              background: 'var(--bg-surface)',
                              border: '1px solid var(--border)',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={rule.enabled !== false}
                              onChange={(e) => updateRoleAt(idx, { enabled: e.target.checked })}
                            />
                            <input
                              type="color"
                              value={rule.color}
                              onChange={(e) => updateRoleAt(idx, { color: e.target.value })}
                              style={{ width: 24, height: 22, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                            />
                            <input
                              className="input"
                              style={{ height: 24, fontSize: 11.5, padding: '0 6px' }}
                              value={rule.name}
                              onChange={(e) => updateRoleAt(idx, { name: e.target.value })}
                            />
                            <input
                              className="input mono"
                              style={{ height: 24, fontSize: 11, padding: '0 6px' }}
                              value={(rule.keywords || []).join(', ')}
                              placeholder="逗号分隔注解/类后缀/路径关键词"
                              onChange={(e) =>
                                updateRoleAt(idx, {
                                  keywords: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
                                })
                              }
                            />
                            {!builtInIds.has(rule.id) ? (
                              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={() => removeRoleAt(idx)} title="删除自定义职能">
                                <Trash2 size={12} color="var(--red)" />
                              </button>
                            ) : <span />}
                          </div>
                        ))}
                      </div>

                      {/* Add Custom Role Row */}
                      <div style={{ display: 'grid', gridTemplateColumns: '28px 170px 1fr auto', gap: 6, alignItems: 'center', paddingTop: 4 }}>
                        <input
                          type="color"
                          value={newRoleDraft.color}
                          onChange={(e) => setNewRoleDraft((p) => ({ ...p, color: e.target.value }))}
                          style={{ width: 24, height: 24, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                        />
                        <input
                          className="input"
                          data-testid="settings-new-role-name"
                          style={{ height: 26, fontSize: 11.5 }}
                          placeholder="新增职能名，如 消息队列/MQ"
                          value={newRoleDraft.name}
                          onChange={(e) => setNewRoleDraft((p) => ({ ...p, name: e.target.value }))}
                        />
                        <input
                          className="input mono"
                          data-testid="settings-new-role-keywords"
                          style={{ height: 26, fontSize: 11 }}
                          placeholder="匹配关键词，如 @KafkaListener, Consumer, Producer, mq/"
                          value={newRoleDraft.keywords}
                          onChange={(e) => setNewRoleDraft((p) => ({ ...p, keywords: e.target.value }))}
                        />
                        <button type="button" className="btn btn-primary btn-sm" data-testid="settings-add-role-btn" style={{ height: 26 }} onClick={addCustomRole}>
                          <Plus size={12} /> 添加职能
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ==================== EDITOR -> CODE STYLE ==================== */}
              {activeNode === 'code-style' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Tab / Indent Size (缩进宽度)</span>
                      <input className="input" type="number" min={1} max={8} value={draft.tabSize || 4} onChange={(e) => setDraft({ ...draft, tabSize: Number(e.target.value) })} />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Line separator (默认换行符)</span>
                      <select className="select" value={draft.defaultEol || 'LF'} onChange={(e) => setDraft({ ...draft, defaultEol: e.target.value })}>
                        <option value="LF">Unix and macOS (\n · LF)</option>
                        <option value="CRLF">Windows (\r\n · CRLF)</option>
                      </select>
                    </label>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={draft.insertSpaces !== false} onChange={(e) => setDraft({ ...draft, insertSpaces: e.target.checked })} />
                    Use spaces instead of tab character (空格代替 Tab)
                  </label>
                </>
              )}

              {/* ==================== EDITOR -> FILE ENCODINGS ==================== */}
              {activeNode === 'file-encodings' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Global &amp; Project Encoding (文件编码)</span>
                    <select className="select" value={draft.encoding || 'UTF-8'} onChange={(e) => setDraft({ ...draft, encoding: e.target.value })}>
                      <option value="UTF-8">UTF-8 (Recommended)</option>
                      <option value="GBK">GBK / GB18030</option>
                      <option value="ISO-8859-1">ISO-8859-1</option>
                      <option value="UTF-16">UTF-16</option>
                    </select>
                  </label>
                </>
              )}

              {/* ==================== EDITOR -> FILE TYPES ==================== */}
              {activeNode === 'file-types' && (
                <>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>File Name Patterns → Language Associations</div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input mono"
                        data-testid="settings-assoc-pattern-input"
                        style={{ flex: 1 }}
                        placeholder="如 *.wxml 或 *.conf"
                        value={newAssocExt}
                        onChange={(e) => setNewAssocExt(e.target.value)}
                      />
                      <select className="select" value={newAssocLang} onChange={(e) => setNewAssocLang(e.target.value)} style={{ width: 130 }}>
                        <option value="html">HTML</option>
                        <option value="xml">XML</option>
                        <option value="json">JSON</option>
                        <option value="yaml">YAML</option>
                        <option value="typescript">TypeScript</option>
                        <option value="python">Python</option>
                        <option value="java">Java</option>
                        <option value="sql">SQL</option>
                        <option value="ini">Properties/INI</option>
                      </select>
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid="settings-assoc-add-btn"
                        onClick={() => {
                          const p = newAssocExt.trim();
                          if (!p) return;
                          setDraft((prev: any) => ({
                            ...prev,
                            fileAssociations: { ...(prev.fileAssociations || {}), [p]: newAssocLang },
                          }));
                          setNewAssocExt('');
                        }}
                      >
                        <Plus size={12} /> 添加
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {Object.entries(draft.fileAssociations || {}).map(([pat, lang]) => (
                        <span key={pat} className="pill" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                          <code className="mono">{pat}</code> → {String(lang)}
                          <X
                            size={10}
                            style={{ cursor: 'pointer' }}
                            onClick={() => {
                              const next = { ...(draft.fileAssociations || {}) };
                              delete next[pat];
                              setDraft((prev: any) => ({ ...prev, fileAssociations: next }));
                            }}
                          />
                        </span>
                      ))}
                      {Object.keys(draft.fileAssociations || {}).length === 0 && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>暂无自定义文件类型映射</span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>Ignored Files and Folders (搜索/索引排除规则)</div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input mono"
                        data-testid="settings-glob-input"
                        style={{ flex: 1 }}
                        placeholder="如 build / .cache / *.min.js"
                        value={newGlob}
                        onChange={(e) => setNewGlob(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid="settings-glob-add-btn"
                        onClick={() => {
                          const g = newGlob.trim();
                          if (!g) return;
                          const cur: string[] = draft.excludedGlobs || [];
                          if (!cur.includes(g)) setDraft((prev: any) => ({ ...prev, excludedGlobs: [...cur, g] }));
                          setNewGlob('');
                        }}
                      >
                        <Plus size={12} /> 添加
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {(draft.excludedGlobs || []).map((g: string) => (
                        <span key={g} className="pill" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                          <code className="mono">{g}</code>
                          <X
                            size={10}
                            style={{ cursor: 'pointer' }}
                            onClick={() => setDraft((prev: any) => ({ ...prev, excludedGlobs: (prev.excludedGlobs || []).filter((x: string) => x !== g) }))}
                          />
                        </span>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* ==================== EDITOR -> LIVE TEMPLATES ==================== */}
              {activeNode === 'live-templates' && (
                <>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      placeholder="筛选模板缩写或语言 (psvm / sout / pytest / ifmain)..."
                      value={tplFilter}
                      onChange={(e) => setTplFilter(e.target.value)}
                    />
                  </div>
                  <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 600 }}>新建 Live Template</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '110px 110px 1fr', gap: 6 }}>
                      <input className="input mono" data-testid="settings-tpl-abbrev" placeholder="缩写 (如 logi)" value={newTpl.abbrev} onChange={(e) => setNewTpl({ ...newTpl, abbrev: e.target.value })} />
                      <select className="select" value={newTpl.language} onChange={(e) => setNewTpl({ ...newTpl, language: e.target.value })}>
                        <option value="java">java</option>
                        <option value="python">python</option>
                        <option value="typescript">typescript</option>
                        <option value="go">go</option>
                        <option value="sql">sql</option>
                      </select>
                      <input className="input" placeholder="说明" value={newTpl.description} onChange={(e) => setNewTpl({ ...newTpl, description: e.target.value })} />
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="input mono" data-testid="settings-tpl-body" style={{ flex: 1 }} placeholder='模板内容，如 log.info("$1");$0' value={newTpl.template} onChange={(e) => setNewTpl({ ...newTpl, template: e.target.value })} />
                      <button type="button" className="btn btn-primary btn-sm" data-testid="settings-tpl-add-btn" onClick={handleAddTemplate}>
                        <Plus size={12} /> 添加
                      </button>
                    </div>
                  </div>
                  <div data-testid="settings-live-templates-list" style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 230, overflowY: 'auto' }}>
                    {filteredTemplates.map((t, idx) => (
                      <div key={`${t.language}-${t.abbrev}-${idx}`} style={{ padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <code className="mono" style={{ fontWeight: 700, color: 'var(--accent-text)' }}>{t.abbrev}</code>
                            <span className="pill" style={{ fontSize: 9.5 }}>{t.language}</span>
                            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{t.description}</span>
                          </div>
                          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {t.template.replace(/\n/g, ' ↵ ')}
                          </div>
                        </div>
                        <button type="button" className="btn btn-ghost btn-sm" title="删除自定义模板" onClick={() => handleDeleteTemplate(t.language, t.abbrev)}>
                          <Trash2 size={11.5} />
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* ==================== EDITOR -> INSPECTIONS ==================== */}
              {activeNode === 'inspections' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
                  <div style={{ padding: 11, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontWeight: 600 }}>Gutter Icons &amp; Live Diagnostics</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                      <div>✓ <b>↓ / ↑ Implementation &amp; Super Gutter Icons</b>：Java / Kotlin / TypeScript / Go / MyBatis XML 自动显示可点击跳转箭头。</div>
                      <div>✓ <b>▶ Runnable Entry &amp; Test Gutter Icons</b>：自动识别 <code className="mono">main()</code>、<code className="mono">@Test</code>、<code className="mono">def test_*</code>、<code className="mono">it()</code> 一键运行。</div>
                      <div>✓ <b>Show Context Actions ({fmtShortcut('⌥Enter')})</b>：快速修复未用导入、提取变量/函数与 AI 智能修复。</div>
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== PLUGINS ==================== */}
              {activeNode === 'plugins' && (
                <>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      placeholder="搜索已安装插件..."
                      value={pluginFilter}
                      onChange={(e) => setPluginFilter(e.target.value)}
                    />
                    {onActivateJoyCode && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-testid="settings-activate-joycode-btn"
                        onClick={() => { onActivateJoyCode(); refreshPlugins(); }}
                      >
                        <Sparkles size={12} /> 启用 JoyCode
                      </button>
                    )}
                    <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                      <Upload size={12} /> 安装 .jar / .vsix
                      <input
                        type="file"
                        accept=".jar,.zip,.vsix"
                        style={{ display: 'none' }}
                        onChange={(e) => e.target.files?.[0] && handleInstallPluginFile(e.target.files[0])}
                      />
                    </label>
                  </div>
                  <div data-testid="settings-plugins-list" style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 370, overflowY: 'auto' }}>
                    {filteredPlugins.map((p) => (
                      <div key={p.id} style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                          {p.iconDataUrl ? (
                            <img src={p.iconDataUrl} alt="" style={{ width: 22, height: 22, borderRadius: 4, flexShrink: 0 }} />
                          ) : (
                            <Blocks size={18} color="var(--accent-text)" style={{ flexShrink: 0 }} />
                          )}
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 600, fontSize: 12 }}>{p.name}</span>
                              {p.version && <span className="pill" style={{ fontSize: 9.5 }}>v{p.version}</span>}
                              {p.hasWebView && <span className="pill pill-green" style={{ fontSize: 9.5 }}>JCEF UI</span>}
                              {p.uiAdapter === 'joycode' && <span className="pill pill-blue" style={{ fontSize: 9.5 }}>1:1 ToolWindow</span>}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {p.description || p.id}
                            </div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          {(p.hasWebView || p.uiAdapter === 'joycode' || (p.toolWindows && p.toolWindows.length > 0)) && onOpenPluginWindow && (
                            <button type="button" className="btn btn-sm" onClick={() => { onOpenPluginWindow(p.id); onClose(); }}>
                              打开窗口
                            </button>
                          )}
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, cursor: 'pointer' }}>
                            <input type="checkbox" checked={p.enabled !== false} onChange={() => handleTogglePlugin(p)} />
                            启用
                          </label>
                          <button type="button" className="btn btn-ghost btn-sm" title="卸载插件" onClick={() => handleDeletePlugin(p.id)}>
                            <Trash2 size={12} color="var(--red)" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {filteredPlugins.length === 0 && (
                      <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
                        暂无已安装插件，可点击上方安装 `.jar` / `.vsix` 或启用 JoyCode。
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* ==================== PROJECT STRUCTURE ==================== */}
              {activeNode === 'project-structure' && (
                <>
                  <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', fontSize: 12 }}>
                    <div style={{ fontWeight: 600 }}>{workspaceName || 'No workspace open'}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{workspaceRoot || '—'}</div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>Detected Modules ({projectModel?.modules?.length || 0})</div>
                    {(projectModel?.modules || []).length > 0 ? (
                      projectModel!.modules.map((m) => (
                        <div key={m.absPath} style={{ padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                          <div>
                            <span style={{ fontWeight: 600 }}>{m.name}</span>
                            <span className="mono" style={{ marginLeft: 8, color: 'var(--text-muted)', fontSize: 10.5 }}>{m.relPath || '.'}</span>
                          </div>
                          <span className="pill pill-blue">{m.kind}</span>
                        </div>
                      ))
                    ) : (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>未识别到多模块构建描述符，可在工程目录树右键目录使用 Mark Directory as 标记 Sources / Excluded。</div>
                    )}
                  </div>
                </>
              )}

              {/* ==================== PYTHON INTERPRETER (PyCharm Pro) ==================== */}
              {activeNode === 'python' && (() => {
                const pyEnvs: any[] = pyInfo.environments || pyInfo.candidates || [];
                const pyPkgs: any[] = pyInfo.installedPackages || pyInfo.packages || [];
                return (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Python Interpreter (PyCharm 解释器与虚拟环境)</span>
                      <button type="button" className="btn btn-sm" data-testid="settings-create-venv-btn" disabled={venvBusy} onClick={handleCreateVenv}>
                        <Plus size={12} /> {venvBusy ? '创建中...' : '创建项目 .venv'}
                      </button>
                    </div>
                    {pyEnvs.length > 0 && (
                      <select
                        className="select mono"
                        data-testid="settings-python-env-select"
                        value={draft.pythonInterpreter || ''}
                        onChange={(e) => {
                          setDraft({ ...draft, pythonInterpreter: e.target.value });
                          refreshPython(e.target.value);
                        }}
                      >
                        <option value="">自动选择项目 .venv 或系统默认 ({pyInfo.activePython || 'python3'})</option>
                        {pyEnvs.map((c: any) => (
                          <option key={c.path} value={c.path}>
                            {c.version || c.name || 'Python'} — {c.path} ({c.kind || c.source || 'env'})
                          </option>
                        ))}
                      </select>
                    )}
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input mono"
                        data-testid="settings-python-path-input"
                        style={{ flex: 1 }}
                        placeholder={pyInfo.activePython || '/usr/bin/python3'}
                        value={draft.pythonInterpreter || ''}
                        onChange={(e) => setDraft({ ...draft, pythonInterpreter: e.target.value })}
                      />
                      {window.jetlite?.openFileDialog && (
                        <button type="button" className="btn btn-sm" onClick={() => browseFile('pythonInterpreter')}>
                          <FolderOpen size={12.5} /> 选择
                        </button>
                      )}
                    </div>

                    {/* PyCharm Packages Table */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 600 }} data-testid="settings-python-pkgs-count">
                          Installed Packages ({pyPkgs.length})
                        </span>
                        <div style={{ display: 'flex', gap: 5 }}>
                          <input
                            className="input mono"
                            style={{ width: 170, height: 26, fontSize: 11 }}
                            placeholder="pip install 包名..."
                            value={pipPkgName}
                            onChange={(e) => setPipPkgName(e.target.value)}
                          />
                          <button type="button" className="btn btn-primary btn-sm" disabled={pipBusy || !pipPkgName.trim()} onClick={() => handlePipOp('install', pipPkgName)}>
                            <Plus size={11} /> 安装
                          </button>
                        </div>
                      </div>
                      <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 7 }}>
                        {pyPkgs.slice(0, 100).map((pk: any, idx: number) => (
                          <div key={pk.name} className="mono" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '5px 10px', fontSize: 11, borderTop: idx > 0 ? '1px solid var(--border)' : 'none' }}>
                            <span>{pk.name}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ color: 'var(--text-muted)' }}>{pk.version}</span>
                              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '0 4px', fontSize: 10 }} disabled={pipBusy} onClick={() => handlePipOp('upgrade', pk.name)}>↑</button>
                              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '0 4px', fontSize: 10, color: 'var(--red)' }} disabled={pipBusy} onClick={() => handlePipOp('uninstall', pk.name)}>×</button>
                            </div>
                          </div>
                        ))}
                        {pyPkgs.length === 0 && (
                          <div style={{ padding: 14, textAlign: 'center', fontSize: 11.5, color: 'var(--text-muted)' }}>
                            当前环境未列出已安装的第三方 pip 包
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                );
              })()}

              {/* ==================== GIT ==================== */}
              {activeNode === 'git' && (
                <>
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
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Git user.name</span>
                      <input className="input" placeholder="Your Name" value={gitCfg.userName} onChange={(e) => setGitCfg({ ...gitCfg, userName: e.target.value })} />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Git user.email</span>
                      <input className="input mono" placeholder="you@example.com" value={gitCfg.userEmail} onChange={(e) => setGitCfg({ ...gitCfg, userEmail: e.target.value })} />
                    </label>
                  </div>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Default Git Clone Directory</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="input mono" style={{ flex: 1 }} placeholder="~/Projects" value={draft.defaultCloneDir || ''} onChange={(e) => setDraft({ ...draft, defaultCloneDir: e.target.value })} />
                      {window.jetlite?.openFolderDialog && (
                        <button type="button" className="btn btn-sm" onClick={() => browseFolder('defaultCloneDir')}>
                          <FolderOpen size={12.5} /> 浏览
                        </button>
                      )}
                    </div>
                  </label>
                </>
              )}

              {/* ==================== GIT -> COMMIT ==================== */}
              {activeNode === 'git-commit' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Default AI Commit Message Style</span>
                    <select className="select" value={draft.defaultCommitStyle || 'jd-devhelper'} onChange={(e) => setDraft({ ...draft, defaultCommitStyle: e.target.value })}>
                      <option value="jd-devhelper">京东 DevHelper 中文规范</option>
                      <option value="joycode">JoyCode 变更详述</option>
                      <option value="zh-short">极简中文单行</option>
                      <option value="conventional">Conventional Commits (EN)</option>
                    </select>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.commitReformat)} onChange={(e) => setDraft({ ...draft, commitReformat: e.target.checked })} />
                    Before Commit: Reformat code (提交前格式化代码)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.commitOptimizeImports)} onChange={(e) => setDraft({ ...draft, commitOptimizeImports: e.target.checked })} />
                    Before Commit: Optimize imports (提交前优化导入)
                  </label>
                </>
              )}

              {/* ==================== MAVEN ==================== */}
              {activeNode === 'maven' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Maven home path</span>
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
                      <span style={{ fontSize: 12, fontWeight: 600 }}>User settings file (<code className="mono">settings.xml</code>)</span>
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
                      <button type="button" className="btn btn-sm" onClick={() => handleGenerateSettingsXml(false, true)}>
                        <FileCode2 size={12} color="var(--accent-text)" /> 在编辑器中打开 / 创建 settings.xml
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => handleGenerateSettingsXml(true, false)}>
                        <Globe size={12} color="var(--cyan)" /> 一键生成阿里云镜像 settings.xml
                      </button>
                    </div>
                  </label>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Local repository (<code className="mono">.m2/repository</code>)</span>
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
                        <span>已从 settings.xml 自动识别 &lt;localRepository&gt;: <code className="mono">{mavenInfo.parsedRepoFromXml}</code></span>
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
                      <input className="input mono" placeholder="-Xmx1024m -Dfile.encoding=UTF-8" value={draft.mavenVmOptions || ''} onChange={(e) => setDraft({ ...draft, mavenVmOptions: e.target.value })} />
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, paddingBottom: 6, cursor: 'pointer' }}>
                      <input type="checkbox" checked={Boolean(draft.mavenOffline)} onChange={(e) => setDraft({ ...draft, mavenOffline: e.target.checked })} />
                      Work offline (<code className="mono">-o</code>)
                    </label>
                  </div>
                </>
              )}

              {/* ==================== GRADLE ==================== */}
              {activeNode === 'gradle' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Gradle user home (<code className="mono">GRADLE_USER_HOME</code>)</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="input mono" style={{ flex: 1 }} placeholder={mavenInfo?.defaultGradleUserDir || '~/.gradle'} value={draft.gradleUserHome || ''} onChange={(e) => setDraft({ ...draft, gradleUserHome: e.target.value })} />
                      {window.jetlite?.openFolderDialog && (
                        <button type="button" className="btn btn-sm" onClick={() => browseFolder('gradleUserHome')}>
                          <FolderOpen size={12.5} /> 浏览
                        </button>
                      )}
                    </div>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Gradle distribution home (留空优先使用 <code className="mono">./gradlew</code>)</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="input mono" style={{ flex: 1 }} placeholder="Use Gradle Wrapper (recommended)" value={draft.gradleHome || ''} onChange={(e) => setDraft({ ...draft, gradleHome: e.target.value })} />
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
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Project JDK Home (<code className="mono">JAVA_HOME</code>)</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="input mono" style={{ flex: 1 }} placeholder={mavenInfo?.detectedJavaHome || 'Auto-detect from JAVA_HOME / PATH'} value={draft.javaHome || ''} onChange={(e) => setDraft({ ...draft, javaHome: e.target.value })} />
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
                  {(appState?.importedSdks || []).length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>Imported SDKs</div>
                      {(appState.importedSdks || []).map((sdk: any, idx: number) => (
                        <div key={idx} className="mono" style={{ padding: '5px 9px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 11, display: 'flex', justifyContent: 'space-between' }}>
                          <span>{sdk.name} ({sdk.kind})</span>
                          <span style={{ color: 'var(--text-muted)' }}>{sdk.path}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ==================== PYTHON CONSOLE ==================== */}
              {activeNode === 'python-console-settings' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                    PyCharm 持久化交互式 Python Console + SciView 变量表与 DataFrame 二维表检视器，自动捕获 Matplotlib 图像。
                  </div>
                  {onOpenPythonConsole && (
                    <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { onOpenPythonConsole(); onClose(); }}>
                      <Terminal size={12} /> 打开 Python Console &amp; SciView
                    </button>
                  )}
                </div>
              )}

              {/* ==================== TEST RUNNER ==================== */}
              {activeNode === 'test-runner-settings' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Default Python Test Runner</span>
                    <select className="select" value={draft.defaultTestRunner || 'auto'} onChange={(e) => setDraft({ ...draft, defaultTestRunner: e.target.value })}>
                      <option value="auto">Autodetect (pytest → unittest)</option>
                      <option value="pytest">pytest</option>
                      <option value="unittest">unittest</option>
                    </select>
                  </label>
                  {onOpenTestRunner && (
                    <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { onOpenTestRunner(); onClose(); }}>
                      <Play size={12} color="var(--green-bright)" /> 打开可视化测试运行器
                    </button>
                  )}
                </>
              )}

              {/* ==================== NODE.JS & NPM (WebStorm) ==================== */}
              {activeNode === 'nodejs' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 10 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Node interpreter</span>
                      <input className="input mono" placeholder="Auto-detect from PATH (node)" value={draft.nodePath || ''} onChange={(e) => setDraft({ ...draft, nodePath: e.target.value })} />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Package manager</span>
                      <select className="select" value={draft.packageManager || 'auto'} onChange={(e) => setDraft({ ...draft, packageManager: e.target.value })}>
                        <option value="auto">Autodetect (lockfile)</option>
                        <option value="npm">npm</option>
                        <option value="pnpm">pnpm</option>
                        <option value="yarn">yarn</option>
                        <option value="bun">bun</option>
                      </select>
                    </label>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>Detected package.json ({nodeProjects.length})</div>
                    {nodeProjects.map((np) => (
                      <div key={np.packageJsonPath} style={{ padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <span style={{ fontWeight: 600 }}>{np.name} {np.version ? `v${np.version}` : ''}</span>
                        <div style={{ display: 'flex', gap: 5 }}>
                          <span className="pill pill-blue">{np.packageManager}</span>
                          {np.framework && <span className="pill pill-green">{np.framework}</span>}
                          {np.hasTypeScript && <span className="pill">TS</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* ==================== TYPESCRIPT & JS ==================== */}
              {activeNode === 'typescript' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.formatOnSave)} onChange={(e) => setDraft({ ...draft, formatOnSave: e.target.checked })} />
                    Run formatter (Prettier / Built-in) on Save
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={Boolean(draft.optimizeImportsOnSave)} onChange={(e) => setDraft({ ...draft, optimizeImportsOnSave: e.target.checked })} />
                    Optimize TypeScript / JavaScript imports on Save
                  </label>
                </div>
              )}

              {/* ==================== SQL DIALECTS & DATABASE ==================== */}
              {activeNode === 'database-settings' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Default Result Page Size (默认查询单页行数)</span>
                    <input className="input" type="number" min={50} max={10000} value={draft.sqlDefaultLimit || 500} onChange={(e) => setDraft({ ...draft, sqlDefaultLimit: Number(e.target.value) })} />
                  </label>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    默认驱动首位：MySQL / MariaDB（同时内置 PostgreSQL / SQLite / Redis / Elasticsearch，支持生产环境写操作二次安全防护）。
                  </div>
                  {onImportDbFromJetBrains && (
                    <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { onImportDbFromJetBrains(); onClose(); }}>
                      <Database size={12} color="var(--cyan)" /> 从本机 IntelliJ / DataGrip 导入数据源
                    </button>
                  )}
                </>
              )}

              {/* ==================== JUPYTER & MARKDOWN ==================== */}
              {activeNode === 'jupyter-markdown' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Default Markdown Editor Layout</span>
                  <select className="select" value={draft.markdownDefaultView || 'split'} onChange={(e) => setDraft({ ...draft, markdownDefaultView: e.target.value })}>
                    <option value="split">Editor and Preview (Split 分屏 · JetBrains 默认)</option>
                    <option value="editor">Editor Only (纯代码)</option>
                    <option value="preview">Preview Only (纯预览)</option>
                  </select>
                </label>
              )}

              {/* ==================== TOOLS -> TERMINAL ==================== */}
              {activeNode === 'terminal-settings' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Shell path (内置终端默认 Shell)</span>
                  <input
                    className="input mono"
                    data-testid="settings-terminal-shell-input"
                    placeholder="留空自动探测 (/bin/zsh, /bin/bash, powershell.exe)"
                    value={draft.terminalShell || ''}
                    onChange={(e) => setDraft({ ...draft, terminalShell: e.target.value })}
                  />
                </label>
              )}

              {/* ==================== TOOLS -> ACTIONS ON SAVE ==================== */}
              {activeNode === 'actions-on-save' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input type="checkbox" data-testid="settings-aos-reformat" checked={Boolean(draft.formatOnSave)} onChange={(e) => setDraft({ ...draft, formatOnSave: e.target.checked })} />
                    Reformat code (保存时自动格式化代码)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input type="checkbox" data-testid="settings-aos-optimize-imports" checked={Boolean(draft.optimizeImportsOnSave)} onChange={(e) => setDraft({ ...draft, optimizeImportsOnSave: e.target.checked })} />
                    Optimize imports (保存时自动清理未用导入并排序)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input type="checkbox" data-testid="settings-aos-trim-ws" checked={Boolean(draft.trimTrailingWhitespace)} onChange={(e) => setDraft({ ...draft, trimTrailingWhitespace: e.target.checked })} />
                    Strip trailing spaces on Save (清理行尾多余空白)
                  </label>
                </div>
              )}

              {/* ==================== TOOLS -> AI ASSISTANT & JOYCODE ==================== */}
              {activeNode === 'ai-settings' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                    支持直连本机 Claude Code / Codex / Antigravity Desktop CLI、云端主流模型（DeepSeek / 豆包 / MiniMax / Gemini / OpenAI / Anthropic）及京东 DevHelper / JoyCode 1:1 工具窗口。
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {onOpenAiHub && (
                      <button type="button" className="btn btn-sm" onClick={() => { onOpenAiHub(); onClose(); }}>
                        <Sparkles size={12} color="var(--accent-text)" /> 打开 AI Studio
                      </button>
                    )}
                    {onActivateJoyCode && (
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => { onActivateJoyCode(); onClose(); }}>
                        <Sparkles size={12} /> 打开 JoyCode 工具窗口
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* ==================== TOOLS -> WEB BROWSERS & PREVIEW ==================== */}
              {activeNode === 'web-preview-settings' && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                  内置 WebStorm 风格热预览服务（<code className="mono">/preview/&lt;token&gt;/</code>），支持 HTML/CSS/JS/React/Vue/SVG 140ms 零保存实时刷新与 Desktop / Tablet / Mobile 视口切换。
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Authentic JetBrains Standard Footer: Status + Cancel / Apply / OK */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexShrink: 0,
          }}
        >
          <div style={{ fontSize: 11.5, color: statusMsg.startsWith('Error') || statusMsg.startsWith('保存失败') ? 'var(--red)' : 'var(--green-bright)' }}>
            {statusMsg}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" data-testid="settings-cancel-btn" onClick={handleCancel}>取消 (Cancel)</button>
            <button type="button" className="btn" data-testid="settings-apply-btn" disabled={saving} onClick={() => saveSettings(false)}>应用 (Apply)</button>
            <button type="button" className="btn btn-primary" data-testid="settings-ok-btn" disabled={saving} onClick={() => saveSettings(true)}>
              <Check size={13} /> 确定 (OK)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default IntelliJSettingsModal;
