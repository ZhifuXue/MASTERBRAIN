import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen, FolderGit2, GitBranch, Search, Sparkles, Database, GitCompare, Terminal as TermIcon,
  Play, Square, Settings, Columns2, ListTree, Bookmark, Puzzle, GitCommit, Hammer,
  X, Check, FileCode, Eye, ChevronDown, ChevronRight, Download, DownloadCloud, Upload, RefreshCw,
  Plus, GitMerge, Zap, Clock, AlertCircle, AlertTriangle, History, Wand2, ListChecks,
  Sun, Moon, StickyNote, ArrowLeft, ArrowRight, ArrowLeftRight, Radio, Trash2, Send, Crosshair,
  ShieldCheck, Layers, MoreHorizontal, Rocket, LayoutGrid, Globe, Code2, Keyboard, Palette,
} from 'lucide-react';
import { api, streamSSE } from './api/client';
import { queueImportedTheme, queueLiveTemplates, queueSQLSchema } from './editor/monacoRegistry';
import { DEFAULT_ROLE_COLOR_RULES, detectFileRole, resolveRoleRules } from './editor/roleColorizer';
import { BrandLogo } from './components/BrandLogo';
import { MenuBar } from './components/MenuBar';
import { ProjectTreePanel } from './components/panels/ProjectTreePanel';
import type { SearchEverywhereScope } from './components/modals/SearchModals';
import { useDialog } from './components/modals/DialogContext';
import { fmtShortcut, defaultKeymapForPlatform, isMacPlatform, sameFilePath } from './utils/platform';
import { detectPreviewFlavor } from './utils/previewDetect';
import {
  AIProvider, ApplyPlanResult, BookmarkItem, CompileResult, DiagnosticItem, DiscoveredRunTarget, FileNode, FilePreviewMode, GitBlameLine, GitCheckoutResult, GitConsoleEntry, GitOpResult, GitStatusReport, GutterRunItem, ImportedTheme,
  LiveTemplate, OpenTab, PluginManifest, PortProcess, ProjectModel, RenameReport, RoleColorRule, RollbackResult, RunConfig, ScratchFile, SessionSnapshot, SessionTabSnapshot, SymbolItem, TodoItem, UpdateStatus, UsageItem, VisualEditPlan
} from './types';
import type { GitPullCompleteMeta } from './components/modals/GitWorkflowModals';

// Lazy-loaded heavy & on-demand modules (keeps 4MB Monaco, XTerm, AI Hub, Git/Maven/Search/Preview/Pro panels out of cold-boot entry!)
const AiAssistantPanel = lazy(() => import('./components/panels/AiAssistantPanel').then((m) => ({ default: m.AiAssistantPanel })));
const CodeEditor = lazy(() => import('./components/editor/CodeEditor').then((m) => ({ default: m.CodeEditor })));
const MonacoDiffView = lazy(() => import('./components/editor/CodeEditor').then((m) => ({ default: m.MonacoDiffView })));
const NotebookEditor = lazy(() => import('./components/editor/NotebookEditor').then((m) => ({ default: m.NotebookEditor })));
const LivePreviewPanel = lazy(() => import('./components/panels/LivePreviewPanel').then((m) => ({ default: m.LivePreviewPanel })));
const GitCommitPanel = lazy(() => import('./components/panels/GitPanel').then((m) => ({ default: m.GitCommitPanel })));
const GitLogPanel = lazy(() => import('./components/panels/GitPanel').then((m) => ({ default: m.GitLogPanel })));
const MavenPythonPanel = lazy(() => import('./components/panels/MavenPythonPanel').then((m) => ({ default: m.MavenPythonPanel })));
const PluginToolWindowHost = lazy(() => import('./components/panels/PluginToolWindowHost').then((m) => ({ default: m.PluginToolWindowHost })));
const PythonConsolePanel = lazy(() => import('./components/panels/PythonConsolePanel').then((m) => ({ default: m.PythonConsolePanel })));
const TestRunnerPanel = lazy(() => import('./components/panels/TestRunnerPanel').then((m) => ({ default: m.TestRunnerPanel })));
const GlobalSearchPanel = lazy(() => import('./components/modals/SearchModals').then((m) => ({ default: m.GlobalSearchPanel })));
const SearchEverywhereModal = lazy(() => import('./components/modals/SearchModals').then((m) => ({ default: m.SearchEverywhereModal })));
const RecentFilesModal = lazy(() => import('./components/modals/RecentFilesModal').then((m) => ({ default: m.RecentFilesModal })));
const RenameSymbolModal = lazy(() => import('./components/modals/RenameSymbolModal').then((m) => ({ default: m.RenameSymbolModal })));
const FileStructureModal = lazy(() => import('./components/modals/NavPopups').then((m) => ({ default: m.FileStructureModal })));
const SymbolPickerModal = lazy(() => import('./components/modals/NavPopups').then((m) => ({ default: m.SymbolPickerModal })));
const VcsPopupModal = lazy(() => import('./components/modals/NavPopups').then((m) => ({ default: m.VcsPopupModal })));
const SwitcherPopupModal = lazy(() => import('./components/modals/NavPopups').then((m) => ({ default: m.SwitcherPopupModal })));
const RefactorThisModal = lazy(() => import('./components/modals/NavPopups').then((m) => ({ default: m.RefactorThisModal })));
const QuickDefinitionModal = lazy(() => import('./components/modals/NavPopups').then((m) => ({ default: m.QuickDefinitionModal })));
const AboutMasterbrainModal = lazy(() => import('./components/modals/NavPopups').then((m) => ({ default: m.AboutMasterbrainModal })));
const BeyondComparePanel = lazy(() => import('./components/panels/BeyondComparePanel').then((m) => ({ default: m.BeyondComparePanel })));
const DatabasePanel = lazy(() => import('./components/panels/DatabasePanel').then((m) => ({ default: m.DatabasePanel })));
const TerminalPanel = lazy(() => import('./components/panels/TerminalPanel').then((m) => ({ default: m.TerminalPanel })));
const PluginsHttpPanel = lazy(() => import('./components/panels/PluginsHttpPanel').then((m) => ({ default: m.PluginsHttpPanel })));
const LocalHistoryModal = lazy(() => import('./components/modals/LocalHistoryModal').then((m) => ({ default: m.LocalHistoryModal })));
const MigrateIDEModal = lazy(() => import('./components/modals/MigrateIDEModal').then((m) => ({ default: m.MigrateIDEModal })));
const GitConflictModal = lazy(() => import('./components/modals/GitConflictModal').then((m) => ({ default: m.GitConflictModal })));
const BranchCompareModal = lazy(() => import('./components/modals/BranchCompareModal').then((m) => ({ default: m.BranchCompareModal })));
const VisualAiReviewModal = lazy(() => import('./components/modals/VisualAiReviewModal').then((m) => ({ default: m.VisualAiReviewModal })));
const GitCloneModal = lazy(() => import('./components/modals/GitCloneModal').then((m) => ({ default: m.GitCloneModal })));
const NewProjectModal = lazy(() => import('./components/modals/NewProjectModal').then((m) => ({ default: m.NewProjectModal })));
const IntelliJSettingsModal = lazy(() => import('./components/modals/IntelliJSettingsModal').then((m) => ({ default: m.IntelliJSettingsModal })));
const RunConfigModal = lazy(() => import('./components/modals/RunConfigModal').then((m) => ({ default: m.RunConfigModal })));
const FeatureMatrixModal = lazy(() => import('./components/modals/FeatureMatrixModal').then((m) => ({ default: m.FeatureMatrixModal })));
const UpdateCenterModal = lazy(() => import('./components/modals/UpdateCenterModal').then((m) => ({ default: m.UpdateCenterModal })));
const GitRemotesModal = lazy(() => import('./components/modals/GitWorkflowModals').then((m) => ({ default: m.GitRemotesModal })));
const GitCompareRevisionModal = lazy(() => import('./components/modals/GitWorkflowModals').then((m) => ({ default: m.GitCompareRevisionModal })));
const GitPatchModal = lazy(() => import('./components/modals/GitWorkflowModals').then((m) => ({ default: m.GitPatchModal })));
const GitBranchOpModal = lazy(() => import('./components/modals/GitWorkflowModals').then((m) => ({ default: m.GitBranchOpModal })));
const GitPullModal = lazy(() => import('./components/modals/GitWorkflowModals').then((m) => ({ default: m.GitPullModal })));

type LeftTool = 'project' | 'git' | 'search' | 'structure' | 'bookmarks' | 'scratches' | 'plugins' | null;
type RightTool = 'ai' | 'toolchain' | `plugin:${string}` | null;
type BottomTool = 'terminal' | 'pyconsole' | 'tests' | 'gitlog' | 'run' | 'problems' | 'todo' | 'usages' | 'sqlresult' | 'ports' | null;

const TAB_FILE_BADGES: Record<string, { label: string; bg: string; fg: string }> = {
  java: { label: 'J', bg: 'rgba(224, 145, 77, 0.2)', fg: '#eb9d56' },
  kt: { label: 'K', bg: 'rgba(84, 138, 247, 0.2)', fg: '#78abff' },
  py: { label: 'Py', bg: 'rgba(79, 192, 207, 0.2)', fg: '#5ec7d6' },
  ipynb: { label: 'NB', bg: 'rgba(251, 146, 60, 0.22)', fg: '#fb923c' },
  ts: { label: 'TS', bg: 'rgba(59, 124, 246, 0.22)', fg: '#78abff' },
  tsx: { label: 'TX', bg: 'rgba(59, 124, 246, 0.22)', fg: '#78abff' },
  js: { label: 'JS', bg: 'rgba(224, 176, 82, 0.2)', fg: '#e5ba5c' },
  go: { label: 'Go', bg: 'rgba(79, 192, 207, 0.22)', fg: '#5dc6d6' },
  rs: { label: 'Rs', bg: 'rgba(224, 145, 77, 0.2)', fg: '#e2a37a' },
  sql: { label: 'DB', bg: 'rgba(94, 194, 110, 0.2)', fg: '#6cc472' },
  xml: { label: '<>', bg: 'rgba(224, 176, 82, 0.16)', fg: '#e0b052' },
  json: { label: '{}', bg: 'rgba(152, 160, 176, 0.16)', fg: '#b8c0ce' },
  md: { label: 'MD', bg: 'rgba(53, 116, 240, 0.18)', fg: '#70a5ff' },
  svg: { label: 'SV', bg: 'rgba(63, 178, 115, 0.18)', fg: '#58c98a' },
  csv: { label: 'CS', bg: 'rgba(221, 176, 86, 0.18)', fg: '#ddb056' },
  sh: { label: '$_', bg: 'rgba(94, 194, 110, 0.2)', fg: '#6cc472' },
  yml: { label: 'Y', bg: 'rgba(236, 91, 103, 0.18)', fg: '#ec737e' },
  yaml: { label: 'Y', bg: 'rgba(236, 91, 103, 0.18)', fg: '#ec737e' },
  http: { label: 'HT', bg: 'rgba(94, 194, 110, 0.2)', fg: '#6cc472' },
  css: { label: '#', bg: 'rgba(59, 124, 246, 0.2)', fg: '#78abff' },
  html: { label: '<>', bg: 'rgba(224, 145, 77, 0.2)', fg: '#eb9d56' },
};

function renderTabIcon(tab: OpenTab) {
  if (tab.kind === 'webpreview') return <Globe size={12} color="var(--accent-text)" />;
  if (tab.kind === 'compare') return <GitCompare size={12} color="var(--cyan)" />;
  if (tab.kind === 'database') return <Database size={12} color="var(--orange)" />;
  if (tab.kind === 'diff') return <GitCompare size={12} color="var(--accent-text)" />;
  if (tab.title === 'pom.xml') {
    return (
      <span className="file-ext-badge" style={{ width: 15, height: 15, background: 'rgba(236, 91, 103, 0.2)', color: '#ee7580' }}>
        M
      </span>
    );
  }
  const ext = tab.title.split('.').pop()?.toLowerCase() || '';
  const badge = TAB_FILE_BADGES[ext];
  if (badge) {
    return (
      <span className="file-ext-badge" style={{ width: 15, height: 15, background: badge.bg, color: badge.fg }}>
        {badge.label}
      </span>
    );
  }
  return <FileCode size={12} color="var(--text-secondary)" />;
}

interface QuickRunTarget {
  id: string;
  label: string;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export const App: React.FC = () => {
  const { showPrompt, showConfirm } = useDialog();

  // Workspace & Preferences
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [workspaceName, setWorkspaceName] = useState('MASTERBRAIN');
  const [defaultProjectsDir, setDefaultProjectsDir] = useState('');
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>([]);
  const [ideaInfo, setIdeaInfo] = useState<any>(null);
  const [ecosystem, setEcosystem] = useState<any>(null);
  const [appState, setAppState] = useState<any>(null);
  const [pluginsTab, setPluginsTab] = useState<'plugins' | 'doctor' | 'http' | 'devtools'>('plugins');
  const [pluginRefreshKey, setPluginRefreshKey] = useState(0);
  const [installedPlugins, setInstalledPlugins] = useState<PluginManifest[]>([]);
  const [theme, setTheme] = useState('darcula');
  const [fontSize, setFontSize] = useState(13);
  const [tabSize, setTabSize] = useState(4);
  const [keymap, setKeymap] = useState(() => defaultKeymapForPlatform());
  const [importedThemes, setImportedThemes] = useState<ImportedTheme[]>([]);
  const [liveTemplates, setLiveTemplates] = useState<LiveTemplate[]>([]);

  // Islands Layout (bottomTool starts collapsed so PTY shell + XTerm only allocate when opened!)
  const [leftTool, setLeftTool] = useState<LeftTool>('project');
  const [rightTool, setRightTool] = useState<RightTool>('ai');
  const [bottomTool, setBottomTool] = useState<BottomTool>(null);
  const savedLayoutRef = useRef<{ left: LeftTool; right: RightTool; bottom: BottomTool }>({ left: 'project', right: 'ai', bottom: null });
  const [terminalVisited, setTerminalVisited] = useState(false);
  const [pyConsolePending, setPyConsolePending] = useState<{ code: string; nonce: number } | null>(null);
  const [testRunnerPending, setTestRunnerPending] = useState<{ framework?: string; targetFile?: string; testName?: string; nonce: number } | null>(null);
  const [joyCodePendingPrompt, setJoyCodePendingPrompt] = useState<{ text: string; nonce: number } | null>(null);
  const [showPyInterpreterPopover, setShowPyInterpreterPopover] = useState(false);
  const [statusPopover, setStatusPopover] = useState<'encoding' | 'eol' | 'indent' | null>(null);
  const [leftWidth, setLeftWidth] = useState(268);
  const [rightWidth, setRightWidth] = useState(345);
  const [bottomHeight, setBottomHeight] = useState(215);

  useEffect(() => {
    if (bottomTool === 'terminal') setTerminalVisited(true);
  }, [bottomTool]);

  const refreshInstalledPlugins = async () => {
    try {
      const list = await api<PluginManifest[]>('/api/jetbrains/plugins');
      setInstalledPlugins(Array.isArray(list) ? list : []);
    } catch {}
  };
  useEffect(() => { refreshInstalledPlugins(); }, [pluginRefreshKey]);

  const dockableRightPlugins = useMemo(
    () =>
      installedPlugins.filter(
        (p) =>
          p.enabled &&
          (p.hasWebView ||
            p.uiAdapter === 'joycode-native' ||
            p.uiAdapter === 'devhelper-native' ||
            p.uiAdapter === 'dongboot-native' ||
            (p.toolWindows && p.toolWindows.length > 0))
      ),
    [installedPlugins]
  );

  // Editor Tabs, Navigation History & Recent Files (Cmd+E)
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const tabsRef = useRef<OpenTab[]>([]);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const [splitTabId, setSplitTabId] = useState<string>('');
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | 'bottom' | null>(null);
  const [closedTabs, setClosedTabs] = useState<{ path: string; title: string }[]>([]);
  const [recentFiles, setRecentFiles] = useState<{ path: string; relPath: string; title: string }[]>([]);
  const [navHistory, setNavHistory] = useState<{ path: string; line?: number; col?: number }[]>([]);
  const [navIdx, setNavIdx] = useState(-1);
  const navHistoryRef = useRef<{ items: { path: string; line?: number; col?: number }[]; idx: number }>({ items: [], idx: -1 });
  const [tabCtxMenu, setTabCtxMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const [breadcrumbCtxMenu, setBreadcrumbCtxMenu] = useState<{ x: number; y: number; path: string; relPath: string; seg: string } | null>(null);
  const [runConsoleCtxMenu, setRunConsoleCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [problemsCtxMenu, setProblemsCtxMenu] = useState<{ x: number; y: number; path: string; line: number; text: string } | null>(null);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [selectedCode, setSelectedCode] = useState('');
  const [symbols, setSymbols] = useState<SymbolItem[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [scratches, setScratches] = useState<ScratchFile[]>([]);
  const [showBlame, setShowBlame] = useState(false);
  const [blameLines, setBlameLines] = useState<GitBlameLine[]>([]);
  const [diagnostics, setDiagnostics] = useState<DiagnosticItem[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [todoTagFilter, setTodoTagFilter] = useState('ALL');
  const [usages, setUsages] = useState<{ word: string; items: UsageItem[] }>({ word: '', items: [] });
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [ports, setPorts] = useState<PortProcess[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  // Deep DB Fusion State
  const [activeDb, setActiveDb] = useState<{ id: string; name: string } | null>(null);
  const [pendingDbSql, setPendingDbSql] = useState<{ id: number; sql: string } | null>(null);
  const [inlineSqlResult, setInlineSqlResult] = useState<{ sql: string; dbName: string; result?: any; error?: string; busy?: boolean } | null>(null);

  // Git + Top Toolbar Popovers + File History
  const [gitStatus, setGitStatus] = useState<GitStatusReport | null>(null);
  const [gitBranches, setGitBranches] = useState<any[]>([]);
  const [gitHistoryFile, setGitHistoryFile] = useState('');
  const [openPopover, setOpenPopover] = useState<'project' | 'git' | 'run' | 'settings' | 'highlight' | 'leftMore' | 'bottomMore' | null>(null);
  const [newRolePopover, setNewRolePopover] = useState<{ name: string; color: string; keywords: string }>({ name: '', color: '#fb7185', keywords: '' });
  const resolvedRoleRules = useMemo<RoleColorRule[]>(() => resolveRoleRules(appState?.customRoleColors), [appState?.customRoleColors]);
  const updateHighlightConfig = async (patch: Record<string, any>) => {
    setAppState((prev: any) => ({ ...(prev || {}), ...patch }));
    try {
      const saved = await api<any>('/api/workspace/state', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      if (saved) setAppState(saved);
    } catch {}
  };
  const [branchFilter, setBranchFilter] = useState('');
  const [newBranchInput, setNewBranchInput] = useState('');

  // Maven & Python & Project Model & Top Run Widget
  const [projectModel, setProjectModel] = useState<ProjectModel | null>(null);
  const [compileStatus, setCompileStatus] = useState<{ busy: boolean; ok?: boolean; summary?: string; errorCount?: number } | null>(null);
  const autoCompileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [mavenProjects, setMavenProjects] = useState<any[]>([]);
  const [pythonInfo, setPythonInfo] = useState<any>(null);
  const [activePython, setActivePython] = useState('');
  const [skipTests, setSkipTests] = useState(false);
  const [runConfigs, setRunConfigs] = useState<RunConfig[]>([]);
  const [selectedRunId, setSelectedRunId] = useState('');

  // Beyond Compare seed
  const [compareSeed, setCompareSeed] = useState<{ path?: string; text?: string; isDir: boolean } | null>(null);

  // AI & Terminal & Run Console
  const [aiProviderId, setAiProviderId] = useState('claude');
  const [pendingAI, setPendingAI] = useState<{ action: string; prompt: string; attachments?: any[] } | null>(null);
  const [termLaunch, setTermLaunch] = useState<{ id: string; title: string; cmd: string } | null>(null);
  const [runLog, setRunLog] = useState<{ title: string; taskId: string; running: boolean; text: string }>({
    title: 'Run', taskId: '', running: false, text: '',
  });
  const runAbortRef = useRef<AbortController | null>(null);

  // Modals, Git Workflows, Navigation Popups & Live Metrics
  const [showEverywhere, setShowEverywhere] = useState(false);
  const [searchScope, setSearchScope] = useState<SearchEverywhereScope>('all');
  const [showRecentFiles, setShowRecentFiles] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined);
  const [showNewProject, setShowNewProject] = useState(false);
  const [runConfigModal, setRunConfigModal] = useState<{ open: boolean; createNew?: boolean }>({ open: false });
  const [showMigrate, setShowMigrate] = useState(false);
  const [migrateTab, setMigrateTab] = useState<'auto' | 'manual' | 'marketplace'>('auto');
  const [showGitClone, setShowGitClone] = useState(false);
  const [newItemSignal, setNewItemSignal] = useState<{ nonce: number; isDir: boolean } | null>(null);
  const [conflictModal, setConflictModal] = useState<{ open: boolean; initialPath?: string }>({ open: false });
  const [compareBranchTarget, setCompareBranchTarget] = useState<string>('');
  const [showBranchCompareModal, setShowBranchCompareModal] = useState(false);
  const [compareBranchPathFilter, setCompareBranchPathFilter] = useState('');
  const [gitFocusRequest, setGitFocusRequest] = useState<{ pathPrefix: string; isDir: boolean; nonce: number } | null>(null);
  const [gitRemotesModal, setGitRemotesModal] = useState<{ open: boolean; repoRoot: string }>({ open: false, repoRoot: '' });
  const [gitCompareRevModal, setGitCompareRevModal] = useState<{ open: boolean; repoRoot: string; targetPath: string; isDir: boolean }>({ open: false, repoRoot: '', targetPath: '', isDir: false });
  const [gitPatchModal, setGitPatchModal] = useState<{ open: boolean; mode: 'create' | 'apply'; repoRoot: string; targetPaths: string[] }>({ open: false, mode: 'create', repoRoot: '', targetPaths: [] });
  const [gitBranchOpModal, setGitBranchOpModal] = useState<{ open: boolean; op: 'merge' | 'rebase'; repoRoot: string }>({ open: false, op: 'merge', repoRoot: '' });
  const [gitPullModal, setGitPullModal] = useState<{ open: boolean; repoRoot: string }>({ open: false, repoRoot: '' });
  const [gitLogSubTab, setGitLogSubTab] = useState<'log' | 'branches' | 'stash' | 'console'>('log');
  const [gitConsoleEntries, setGitConsoleEntries] = useState<GitConsoleEntry[]>([]);
  const [showFileStructure, setShowFileStructure] = useState(false);
  const [symbolPicker, setSymbolPicker] = useState<{ open: boolean; title: string; items: SymbolItem[] }>({ open: false, title: '', items: [] });
  const [gutterRefreshNonce, setGutterRefreshNonce] = useState(0);
  const [showVcsPopup, setShowVcsPopup] = useState(false);
  const [showSwitcher, setShowSwitcher] = useState(false);
  const [showRefactorThis, setShowRefactorThis] = useState(false);
  const [quickDefModal, setQuickDefModal] = useState<{
    open: boolean;
    symbolName: string;
    filePath: string;
    relPath: string;
    line: number;
    column?: number;
    snippet: string;
  }>({ open: false, symbolName: '', filePath: '', relPath: '', line: 1, snippet: '' });
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [locatePathOverride, setLocatePathOverride] = useState<string>('');
  const [lastEditLoc, setLastEditLoc] = useState<{ path: string; line: number } | null>(null);
  const [locateTreeSignal, setLocateTreeSignal] = useState(0);
  const [inlineAiSignal, setInlineAiSignal] = useState(0);
  const [visualAiReview, setVisualAiReview] = useState<{ open: boolean; plan: VisualEditPlan | null; initialPath?: string; summary?: string }>({ open: false, plan: null });
  const [metrics, setMetrics] = useState<{ coreMB: number; electronMB: number }>({ coreMB: 0, electronMB: 0 });
  const [toast, setToast] = useState<{
    id: number;
    title: string;
    detail?: string;
    level?: 'success' | 'info' | 'warning' | 'error';
    actions?: Array<{ label: string; onClick: () => void }>;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const dispatchEditorCmd = (cmd: string, extra?: Record<string, any>) => {
    window.dispatchEvent(new CustomEvent('mb:editor-command', { detail: { cmd, ...(extra || {}) } }));
  };

  const openEverywhere = (scope: SearchEverywhereScope = 'all') => {
    setSearchScope(scope);
    setShowEverywhere(true);
  };

  const openMigrate = (tab: 'auto' | 'manual' | 'marketplace' = 'auto') => {
    setMigrateTab(tab);
    setShowMigrate(true);
  };

  const appendGitConsole = (entry: { repoRoot?: string; command: string; output: string; ok: boolean }) => {
    const now = new Date();
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
    const repoPath = entry.repoRoot || gitStatus?.activeRepo || gitStatus?.root || workspaceRoot || 'repo';
    const repoName = repoPath.split(/[\\/]/).filter(Boolean).pop() || 'repo';
    setGitConsoleEntries((prev) => [
      ...prev.slice(-99),
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        time,
        repoName,
        command: entry.command,
        output: entry.output,
        ok: entry.ok,
      },
    ]);
  };

  const openGitConsole = () => {
    setGitLogSubTab('console');
    setBottomTool('gitlog');
  };

  const openGitLog = () => {
    setGitLogSubTab('log');
    setBottomTool('gitlog');
  };

  const showToast = (
    msg: string,
    opts?: {
      detail?: string;
      level?: 'success' | 'info' | 'warning' | 'error';
      actions?: Array<{ label: string; onClick: () => void }>;
      durationMs?: number;
    },
  ) => {
    // Sanitize unexpected raw multi-line CLI outputs so the bottom-right notification stays compact like IntelliJ IDEA
    const firstCleanLine = (msg || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    const title = firstCleanLine.length > 160 ? `${firstCleanLine.slice(0, 158)}…` : firstCleanLine;
    if (!title) return;
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToast({
      id,
      title,
      detail: opts?.detail,
      level: opts?.level || 'success',
      actions: opts?.actions,
    });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const ms = opts?.durationMs ?? (opts?.actions?.length ? 6500 : 3600);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, ms);
  };

  const openGitPullModal = (repoRootOverride?: string) => {
    if (!gitStatus?.isRepo && !repoRootOverride) {
      setShowGitClone(true);
      return;
    }
    const targetRepo = repoRootOverride || gitStatus?.activeRepo || gitStatus?.root || '';
    setGitPullModal({ open: true, repoRoot: targetRepo });
  };

  useEffect(() => {
    const close = () => {
      setOpenPopover(null);
      setTabCtxMenu(null);
      setBreadcrumbCtxMenu(null);
      setRunConsoleCtxMenu(null);
      setProblemsCtxMenu(null);
      setShowPyInterpreterPopover(false);
      setStatusPopover(null);
    };
    const onGlobalClose = (ev: Event) => {
      const src = (ev as CustomEvent)?.detail?.source;
      if (src !== 'app') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('mb:close-menus', onGlobalClose);
    };
  }, []);

  useEffect(() => {
    if (openPopover || tabCtxMenu || breadcrumbCtxMenu || runConsoleCtxMenu || problemsCtxMenu || showPyInterpreterPopover || statusPopover) {
      window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'app' } }));
    }
  }, [openPopover, tabCtxMenu, breadcrumbCtxMenu, runConsoleCtxMenu, problemsCtxMenu, showPyInterpreterPopover, statusPopover]);

  const applyThemeToDOM = (themeId: string, customThemes: ImportedTheme[]) => {
    const custom = customThemes.find((t) => t.id === themeId);
    const root = document.documentElement;
    ['--bg-editor', '--bg-panel', '--text-primary', '--accent'].forEach((v) => root.style.removeProperty(v));
    let isDark = themeId !== 'intellij-light';
    if (custom) {
      isDark = !!custom.dark;
      root.setAttribute('data-theme', custom.dark ? 'darcula' : 'intellij-light');
      Object.entries(custom.uiColors || {}).forEach(([k, v]) => root.style.setProperty(k, v));
    } else {
      root.setAttribute('data-theme', themeId);
    }
    root.style.colorScheme = isDark ? 'dark' : 'light';
    // Sync Electron native window frame & Windows 10/11 titleBarOverlay colors!
    const bgColor = !isDark ? '#f5f6f9' : themeId === 'islands-dark' ? '#12141a' : '#16181d';
    const symbolColor = !isDark ? '#171c26' : '#dfe3ec';
    window.jetlite?.setNativeTheme?.({ dark: isDark, bgColor, symbolColor }).catch(() => {});
  };

  const [showFeatureMatrix, setShowFeatureMatrix] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [grepScope, setGrepScope] = useState<{ glob: string; query?: string; replace?: boolean; nonce: number } | null>(null);
  const sessionReadyRef = useRef(false);
  const sessionRestoredOnceRef = useRef(false);

  const buildCurrentSessionSnapshot = (): SessionSnapshot => {
    const snapTabs: SessionTabSnapshot[] = tabs
      .filter((t) => t.kind !== 'diff')
      .map((t) => ({
        id: t.id,
        kind: t.kind,
        title: t.title,
        path: t.path,
        relPath: t.relPath,
        language: t.language,
        previewMode: t.previewMode,
        previewUrl: t.previewUrl,
        dirty: Boolean(t.dirty),
        // Preserve unsaved draft edits across seamless updates or accidental closes (capped at 512KB per tab)
        draftContent: t.dirty && t.content && t.content.length <= 512 * 1024 ? t.content : undefined,
        cursorLine: t.id === activeTabId ? cursor.line : t.jumpLine,
        cursorCol: t.id === activeTabId ? cursor.col : 1,
      }));
    return {
      activeWorkspace: workspaceRoot,
      openTabs: snapTabs,
      activeTabId,
      splitTabId,
      leftTool: leftTool || '',
      rightTool: rightTool || '',
      leftWidth,
      rightWidth,
    };
  };

  const flushSessionSnapshot = async () => {
    if (!sessionReadyRef.current) return;
    try {
      await api('/api/workspace/session', {
        method: 'POST',
        body: JSON.stringify(buildCurrentSessionSnapshot()),
      });
    } catch {}
  };

  // Debounced auto-save of open tabs, active workspace, layout & unsaved drafts + immediate beforeunload flush
  useEffect(() => {
    if (!sessionReadyRef.current) return;
    const timer = setTimeout(() => {
      flushSessionSnapshot();
    }, 1100);
    return () => clearTimeout(timer);
  }, [workspaceRoot, tabs, activeTabId, splitTabId, leftTool, rightTool, leftWidth, rightWidth]);

  const snapshotBuilderRef = useRef(buildCurrentSessionSnapshot);
  snapshotBuilderRef.current = buildCurrentSessionSnapshot;

  useEffect(() => {
    const onBeforeUnload = () => {
      if (!sessionReadyRef.current) return;
      try {
        const base = window.jetlite?.apiBase || '';
        const tok = window.jetlite?.token || '';
        fetch(`${base}/api/workspace/session`, {
          method: 'POST',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            ...(tok ? { 'X-JetLite-Token': tok } : {}),
          },
          body: JSON.stringify(snapshotBuilderRef.current()),
        }).catch(() => {});
      } catch {}
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const promptedUpdateKeyRef = useRef<string>('');
  const pendingUpdatePopupRef = useRef<string>('');
  const silentDownloadRequestedKeyRef = useRef<string>('');

  const getUpdateBuildKey = (st: UpdateStatus | null | undefined): string => {
    if (!st?.hasUpdate || !st.latestManifest) return '';
    return `${st.latestManifest.version || ''}@${st.latestManifest.buildTimestamp || st.latestManifest.commit || ''}`;
  };

  const isUpdateReadyToRestart = (st: UpdateStatus | null | undefined): boolean =>
    Boolean(st?.hasUpdate && st.downloadState === 'ready' && (st.readyToRestart || st.verifiedSha256));

  const getSkippedUpdateKey = (): string => {
    try {
      return window.localStorage.getItem('masterbrain:skippedUpdateKey') || '';
    } catch {
      return '';
    }
  };

  const handleDetectedUpdate = (st: UpdateStatus | null | undefined) => {
    if (!st) return;
    setUpdateStatus(st);
    const key = getUpdateBuildKey(st);
    if (!key) return;
    const skipped = getSkippedUpdateKey();
    if (key === skipped) return;

    // Silent Upgrade Policy: NEVER interrupt the user while downloading or idle.
    // Silently pull & SHA-256 verify the installer in the background first; ONLY pop up once ReadyToRestart!
    if (!isUpdateReadyToRestart(st)) {
      if (
        st.downloadState === 'idle' &&
        st.silentAutoDownload !== false &&
        silentDownloadRequestedKeyRef.current !== key &&
        st.latestManifest?.packages?.[st.recommendedKey]
      ) {
        silentDownloadRequestedKeyRef.current = key;
        (async () => {
          let proxyPayload: Record<string, any> = {};
          try {
            const p = await window.jetlite?.resolveProxy?.('https://evergreen-8b.vercel.app/masterbrain/manifest.json');
            if (p && typeof p.resolved === 'boolean') {
              proxyPayload = { proxyUrl: p.proxyUrl || '', proxyResolved: p.resolved };
            }
          } catch {}
          const next = await api<UpdateStatus>('/api/update/download', {
            method: 'POST',
            body: JSON.stringify({ packageKey: st.recommendedKey, ...proxyPayload }),
          });
          setUpdateStatus(next);
        })().catch(() => {});
      }
      return;
    }

    if (key === promptedUpdateKeyRef.current) return;
    promptedUpdateKeyRef.current = key;
    // If another modal is currently open, defer restart popup until it closes so we never interrupt typing
    if (document.querySelector('.modal-backdrop')) {
      pendingUpdatePopupRef.current = key;
      return;
    }
    setShowUpdateModal(true);
  };

  // Automatic 10-minute (600s) background dual-comparison silent update check + focus/online/wake triggers + local core sync.
  // Downloads & verifies the installer silently in the background, then pops up UpdateCenterModal to prompt restart!
  useEffect(() => {
    let lastCheckedAt = 0;
    let lastCheckHadError = false;
    let inFlight = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;

    const runSilentUpdateCheck = async (force = false, minGapMs = 580 * 1000) => {
      if (inFlight) return;
      if (!force && document.hidden) return;
      const effectiveGap = lastCheckHadError ? Math.min(minGapMs, 45 * 1000) : minGapMs;
      if (!force && lastCheckedAt > 0 && Date.now() - lastCheckedAt < effectiveGap) return;
      inFlight = true;
      try {
        let proxyPayload: Record<string, any> = {};
        try {
          const p = await window.jetlite?.resolveProxy?.('https://evergreen-8b.vercel.app/masterbrain/manifest.json');
          if (p && typeof p.resolved === 'boolean') {
            proxyPayload = { proxyUrl: p.proxyUrl || '', proxyResolved: p.resolved };
          }
        } catch {}
        const st = await api<UpdateStatus>('/api/update/check', {
          method: 'POST',
          body: JSON.stringify({
            autoDownload: true,
            skippedBuildKey: getSkippedUpdateKey(),
            ...proxyPayload,
          }),
        });
        lastCheckedAt = Date.now();
        lastCheckHadError = Boolean(st?.checkError && !st?.latestManifest);
        handleDetectedUpdate(st);
        if (lastCheckHadError && retryAttempt < 2) {
          retryAttempt += 1;
          const delayMs = retryAttempt === 1 ? 25000 : 90000;
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(() => runSilentUpdateCheck(true), delayMs);
        } else if (!lastCheckHadError) {
          retryAttempt = 0;
        }
      } catch {
        lastCheckHadError = true;
        if (retryAttempt < 2) {
          retryAttempt += 1;
          const delayMs = retryAttempt === 1 ? 25000 : 90000;
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(() => runSilentUpdateCheck(true), delayMs);
        }
      } finally {
        inFlight = false;
      }
    };

    const syncLocalCoreUpdateStatus = async (initial = false) => {
      try {
        const st = await api<UpdateStatus>('/api/update/status');
        if (!st) return;
        if (initial) {
          setUpdateStatus((prev) => prev || st);
        }
        if (st.hasUpdate || st.downloadState === 'downloading' || st.downloadState === 'ready') {
          handleDetectedUpdate(st);
        }
      } catch {}
    };

    const onVis = () => {
      if (!document.hidden) {
        runSilentUpdateCheck(false, 5 * 60 * 1000);
      }
    };
    const onFocus = () => {
      runSilentUpdateCheck(false, 5 * 60 * 1000);
    };
    const onOnline = () => {
      runSilentUpdateCheck(true);
    };
    const onExternalUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateStatus>)?.detail;
      if (detail) handleDetectedUpdate(detail);
    };

    // Hydrate cached status immediately (local 127.0.0.1 read, 0 external traffic),
    // then run first silent network check at 4s so cold-boot memory & startup latency stay untouched!
    syncLocalCoreUpdateStatus(true);
    const initTimer = setTimeout(() => runSilentUpdateCheck(true), 4000);
    const periodicTimer = setInterval(() => runSilentUpdateCheck(false, 580 * 1000), 10 * 60 * 1000);
    // Sync local Go Core background poll/download state every 20s (zero external network traffic)
    const coreSyncTimer = setInterval(() => {
      if (!document.hidden) syncLocalCoreUpdateStatus(false);
    }, 20 * 1000);

    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    window.addEventListener('mb:update-detected', onExternalUpdate);
    const unsubWake = window.jetlite?.onTriggerUpdateCheck?.(() => runSilentUpdateCheck(false, 60 * 1000));

    return () => {
      clearTimeout(initTimer);
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(periodicTimer);
      clearInterval(coreSyncTimer);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('mb:update-detected', onExternalUpdate);
      if (unsubWake) unsubWake();
    };
  }, []);

  // Quietly monitor silent background download progress until installer is SHA-256 verified & ready to restart
  useEffect(() => {
    if (!updateStatus?.hasUpdate || updateStatus.downloadState !== 'downloading') return;
    let alive = true;
    const poll = setInterval(async () => {
      try {
        const st = await api<UpdateStatus>('/api/update/status');
        if (!alive) return;
        handleDetectedUpdate(st);
      } catch {}
    }, 2200);
    return () => {
      alive = false;
      clearInterval(poll);
    };
  }, [updateStatus?.hasUpdate, updateStatus?.downloadState]);

  // Flush any deferred proactive update modal as soon as all other modals close
  useEffect(() => {
    if (!pendingUpdatePopupRef.current || showUpdateModal) return;
    const anyOtherModal =
      showEverywhere || showRecentFiles || showSettings || showNewProject ||
      runConfigModal.open || showMigrate || showGitClone || conflictModal.open ||
      Boolean(compareBranchTarget) || showBranchCompareModal || gitRemotesModal.open ||
      gitCompareRevModal.open || gitPatchModal.open || gitBranchOpModal.open || gitPullModal.open ||
      showFileStructure || symbolPicker.open ||
      showVcsPopup || showSwitcher || showRefactorThis || quickDefModal.open || showAboutModal ||
      renameTarget !== null || showHistory ||
      visualAiReview.open || showFeatureMatrix;
    if (!anyOtherModal) {
      pendingUpdatePopupRef.current = '';
      setShowUpdateModal(true);
    }
  }, [
    showUpdateModal, showEverywhere, showRecentFiles, showSettings, showNewProject,
    runConfigModal.open, showMigrate, showGitClone, conflictModal.open,
    compareBranchTarget, showBranchCompareModal, gitRemotesModal.open,
    gitCompareRevModal.open, gitPatchModal.open, gitBranchOpModal.open, gitPullModal.open,
    showFileStructure, symbolPicker.open, showVcsPopup,
    showSwitcher, showRefactorThis, quickDefModal.open, showAboutModal,
    renameTarget, showHistory, visualAiReview.open, showFeatureMatrix,
  ]);

  const restoreSavedTabs = async (sess: SessionSnapshot) => {
    if (!sess?.openTabs?.length) return;
    const restored: OpenTab[] = [];
    const seenPaths = new Set<string>();
    for (const st of sess.openTabs) {
      if (st.kind === 'file' && st.path) {
        try {
          const fc = await api<any>(`/api/fs/read?path=${encodeURIComponent(st.path)}`);
          if (seenPaths.has(fc.path)) continue;
          seenPaths.add(fc.path);
          const prevCap = detectPreviewFlavor(fc.path, fc.language, fc.isBinary);
          const hasDraft = Boolean(st.dirty && typeof st.draftContent === 'string');
          restored.push({
            id: `file:${fc.path}`,
            kind: 'file',
            title: fc.name,
            path: fc.path,
            relPath: fc.relPath,
            content: hasDraft ? st.draftContent : (fc.content || ''),
            savedContent: fc.content || '',
            language: fc.language || st.language || 'plaintext',
            eol: fc.eol || 'LF',
            encoding: fc.encoding || 'UTF-8',
            isBinary: fc.isBinary,
            dirty: hasDraft && st.draftContent !== (fc.content || ''),
            previewMode: st.previewMode || prevCap?.defaultMode,
            jumpLine: st.cursorLine || undefined,
            jumpNonce: st.cursorLine ? Date.now() : undefined,
          });
        } catch {}
      } else if (st.kind === 'database' || st.kind === 'compare' || st.kind === 'webpreview') {
        restored.push({
          id: st.id || `tool:${st.kind}`,
          kind: st.kind as any,
          title: st.title,
          previewUrl: st.previewUrl,
        });
      }
    }
    if (restored.length > 0) {
      setTabs(restored);
      const validActive = restored.find((t) => t.id === sess.activeTabId)?.id || restored[0].id;
      setActiveTabId(validActive);
      if (sess.splitTabId && restored.some((t) => t.id === sess.splitTabId)) {
        setSplitTabId(sess.splitTabId);
      }
    }
  };

  const cycleTheme = async () => {
    const order = ['darcula', 'islands-dark', 'intellij-light'];
    const labels: Record<string, string> = {
      darcula: 'Cyber Carbon (极简赛博碳黑)',
      'islands-dark': 'Tactical Onyx (战术黑曜石)',
      'intellij-light': 'Polar Cyber-Lab (极昼实验室)',
    };
    const next = order[(order.indexOf(theme) + 1) % order.length];
    setTheme(next);
    applyThemeToDOM(next, importedThemes);
    try {
      await api('/api/workspace/state', { method: 'POST', body: JSON.stringify({ activeTheme: next }) });
    } catch {}
    showToast(`Theme: ${labels[next || 'darcula'] || next}`);
  };

  const refreshToolchains = async () => {
    try {
      const [mvn, py, rcs] = await Promise.all([
        api<any[]>('/api/maven/inspect'),
        api<any>(`/api/python/inspect?python=${encodeURIComponent(activePython)}`),
        api<RunConfig[]>('/api/run/configs'),
      ]);
      setMavenProjects(mvn || []);
      setPythonInfo(py || null);
      if (!activePython && py?.activePython) setActivePython(py.activePython);
      const rcList = rcs || [];
      setRunConfigs(rcList);
      const selectedRc = rcList.find((r: any) => r?.selected);
      if (selectedRc) {
        setSelectedRunId((cur) => (!cur || !rcList.some((r) => r.id === cur) ? selectedRc.id : cur));
      }
    } catch {}
  };

  const reloadIdeaProject = async () => {
    if (!workspaceRoot) {
      showToast('请先打开包含 .idea 的本地工程目录');
      return;
    }
    try {
      await api('/api/jetbrains/reload-idea', { method: 'POST', body: '{}' });
      await refreshWorkspace();
      await Promise.all([
        refreshGit(),
        refreshToolchains(),
        refreshDefaultDB(),
        refreshProjectModel(false),
      ]);
      showToast('✓ 已直读同步 .idea / *.iml 工程模块、SDK、编码与运行配置');
    } catch (e: any) {
      showToast(`同步 .idea 配置失败: ${e?.message || e}`);
    }
  };

  const refreshGit = async () => {
    try {
      const st = await api<GitStatusReport>('/api/git/status');
      setGitStatus(st);
      if (st?.isRepo) {
        const br = await api<any[]>('/api/git/branches');
        setGitBranches(br || []);
      } else {
        setGitBranches([]);
      }
    } catch {
      setGitStatus(null);
      setGitBranches([]);
    }
  };

  const selectGitRepo = async (repoRoot: string) => {
    if (!repoRoot) return;
    try {
      const st = await api<GitStatusReport>('/api/git/select-repo', {
        method: 'POST',
        body: JSON.stringify({ repo: repoRoot }),
      });
      setGitStatus(st);
      if (st?.isRepo) {
        const br = await api<any[]>('/api/git/branches');
        setGitBranches(br || []);
      }
      const shortName = repoRoot.split(/[\\/]/).pop() || repoRoot;
      showToast(`已切换当前 Git 仓库：${shortName}${st?.branch ? ` (${st.branch})` : ''}`);
    } catch (e: any) {
      showToast(`切换 Git 仓库失败: ${e.message}`);
    }
  };

  const initGitInDir = async (dirPath?: string) => {
    try {
      const q = dirPath ? `?dir=${encodeURIComponent(dirPath)}` : '';
      await api(`/api/git/init${q}`, { method: 'POST' });
      await refreshGit();
      showToast(`已初始化 Git 仓库${dirPath ? ` (${dirPath.split(/[\\/]/).pop()})` : ''}`);
    } catch (e: any) {
      showToast(`初始化 Git 失败: ${e.message}`);
    }
  };

  const triggerProjectCompile = async (moduleRelPath?: string, silent = false) => {
    setCompileStatus({
      busy: true,
      summary: moduleRelPath ? `正在编译模块 ${moduleRelPath}...` : '正在自动编译识别工程...',
    });
    try {
      const res = await api<CompileResult>('/api/project/compile', {
        method: 'POST',
        body: JSON.stringify({ module: moduleRelPath || '' }),
      });
      setCompileStatus({
        busy: false,
        ok: res.ok,
        summary: res.summary,
        errorCount: res.errorCount,
      });
      if (res.diagnostics && res.diagnostics.length > 0) {
        setDiagnostics(res.diagnostics);
      }
      if (!silent) {
        const cmdLine = res.command ? `$ ${res.command}\n\n` : '';
        setRunLog({
          title: `Build · ${moduleRelPath || workspaceName || 'Project'}`,
          taskId: '',
          running: false,
          text: `${cmdLine}${res.output || res.summary}\n`,
        });
        if (!res.ok) {
          setBottomTool(res.diagnostics && res.diagnostics.length > 0 ? 'problems' : 'run');
          showToast(`编译未通过：${res.summary}`);
        } else {
          showToast(`✓ ${res.summary}`);
        }
      }
    } catch (e: any) {
      setCompileStatus({ busy: false, ok: false, summary: e.message || '编译失败', errorCount: 1 });
      if (!silent) showToast(`编译失败: ${e.message}`);
    }
  };

  const refreshProjectModel = async (autoCompile = false) => {
    if (autoCompileTimerRef.current) {
      clearTimeout(autoCompileTimerRef.current);
      autoCompileTimerRef.current = null;
    }
    try {
      const model = await api<ProjectModel>('/api/project/model');
      setProjectModel(model && model.workspaceRoot ? model : null);
      setCompileStatus(null);
      if (autoCompile && model?.workspaceRoot && model.autoCompileReady) {
        autoCompileTimerRef.current = setTimeout(() => {
          triggerProjectCompile(undefined, true);
        }, 450);
      }
    } catch {
      setProjectModel(null);
    }
  };

  const refreshWorkspace = async (): Promise<any | null> => {
    try {
      const info = await api<any>('/api/workspace/info');
      setWorkspaceRoot(info.root || '');
      setWorkspaceName(info.root ? info.name : 'MASTERBRAIN');
      if (info.defaultProjectsDir) setDefaultProjectsDir(info.defaultProjectsDir);
      setIdeaInfo(info.idea || null);
      setEcosystem(info.ecosystem || null);
      if (info.state) {
        setAppState(info.state);
        setRecentWorkspaces(info.state.recentWorkspaces || []);
        setBookmarks(info.state.bookmarks || []);
        setTheme(info.state.activeTheme || 'darcula');
        setFontSize(info.state.fontSize || 13);
        setTabSize(info.ecosystem?.recommendedTabSize || info.state.tabSize || 4);
        setKeymap(info.state.keymap || defaultKeymapForPlatform());
        if (info.state.fontFamily) {
          document.documentElement.style.setProperty('--font-mono', `${info.state.fontFamily}, "JetBrains Mono", Menlo, Consolas, monospace`);
        }
        if (!activePython && info.state.pythonInterpreter) {
          setActivePython(info.state.pythonInterpreter);
        }
      } else if (info.ecosystem?.recommendedTabSize) {
        setTabSize(info.ecosystem.recommendedTabSize);
      }
      if (!activePython && info.ecosystem?.vscode?.pythonInterpreter) {
        setActivePython(info.ecosystem.vscode.pythonInterpreter);
      }
      const [themes, tpls] = await Promise.all([
        api<ImportedTheme[]>('/api/jetbrains/themes'),
        api<LiveTemplate[]>('/api/jetbrains/live-templates'),
      ]);
      const tList = themes || [];
      setImportedThemes(tList);
      tList.forEach(queueImportedTheme);
      applyThemeToDOM(info.state?.activeTheme || 'darcula', tList);
      setLiveTemplates(tpls || []);
      queueLiveTemplates(tpls || []);

      // Restore previous open tabs & unsaved draft buffers once on startup when an active workspace was restored
      if (!sessionRestoredOnceRef.current) {
        sessionRestoredOnceRef.current = true;
        const sess: SessionSnapshot | undefined = info.state?.session;
        if (info.root && sess && sess.activeWorkspace === info.root && (sess.openTabs?.length || 0) > 0) {
          if (sess.leftWidth && sess.leftWidth >= 180) setLeftWidth(sess.leftWidth);
          if (sess.rightWidth && sess.rightWidth >= 220) setRightWidth(sess.rightWidth);
          await restoreSavedTabs(sess);
        }
        sessionReadyRef.current = true;
      }
      return info;
    } catch (e) {
      console.error('Bootstrap failed:', e);
      sessionReadyRef.current = true;
      return null;
    }
  };

  const handleMigrated = async (res: { report: any; state: any; commitPlugins?: any }) => {
    const info = await refreshWorkspace();
    await Promise.all([
      refreshDefaultDB(),
      refreshToolchains(),
      info?.root ? refreshProjectModel(false) : Promise.resolve(),
    ]);
    setPluginRefreshKey((k) => k + 1);
    const rep = res.report;
    if (rep) {
      const pCnt = rep.importedPlugins?.length || 0;
      const tCnt = rep.importedThemes?.length || 0;
      const sCnt = rep.templatesAdded || 0;
      const dbCnt = rep.dataSources?.length || 0;
      const mvnNote = rep.settings?.mavenSettingsPath || rep.settings?.mavenHome || rep.settings?.mavenLocalRepo ? ' · Maven 配置已同步' : '';
      const dbNote = dbCnt > 0 ? ` · 数据库 ${dbCnt}` : '';
      const cp = res.commitPlugins;
      const aiCommitNames = [
        cp?.dongBootDetected ? 'DongBoot AI总结/扫描' : '',
        cp?.devHelperDetected ? 'DevHelper' : '',
        cp?.joyCodeDetected ? 'JoyCode' : '',
      ].filter(Boolean);
      const aiCommitNote = aiCommitNames.length > 0 ? ` · ${aiCommitNames.join('/')}已接入` : '';
      showToast(`已从 ${rep.sourceProduct || rep.sourceFamily} 一键导入（插件 ${pCnt} · 主题 ${tCnt} · 模板 ${sCnt}${dbNote}${mvnNote}${aiCommitNote}）`);
    }
  };

  const refreshDefaultDB = async () => {
    try {
      const conns = await api<any[]>('/api/db/connections');
      if (conns?.length) {
        const first = conns[0];
        setActiveDb({ id: first.id, name: first.name });
        const tree = await api<any>(`/api/db/schema?id=${encodeURIComponent(first.id)}`);
        if (tree) queueSQLSchema(tree);
      }
    } catch {}
  };

  const loadScratches = async () => {
    try {
      const list = await api<ScratchFile[]>('/api/scratches');
      setScratches(list || []);
    } catch {}
  };

  const loadPorts = async () => {
    try {
      const list = await api<PortProcess[]>('/api/system/ports');
      setPorts(list || []);
    } catch {}
  };

  useEffect(() => {
    refreshWorkspace().then((info) => {
      refreshGit();
      refreshToolchains();
      refreshDefaultDB();
      loadScratches();
      if (info?.root) {
        refreshProjectModel(true);
      }
    });
    return () => {
      if (autoCompileTimerRef.current) clearTimeout(autoCompileTimerRef.current);
    };
  }, []);

  const metricsBusyRef = useRef(false);
  const pollMetrics = async (force = false) => {
    if (metricsBusyRef.current) return null;
    if (!force && document.hidden) return null;
    metricsBusyRef.current = true;
    try {
      const m = await api<any>('/api/metrics');
      const el = window.jetlite?.getMemoryInfo ? await window.jetlite.getMemoryInfo() : { electronMB: 0 };
      const coreVal = Math.round((m.activeMB ?? m.heapAllocMB ?? m.sysMB ?? 0) * 10) / 10;
      const uiVal = Math.round(el.privateMB ?? el.electronMB ?? 0);
      setMetrics((prev) => (prev.coreMB === coreVal && prev.electronMB === uiVal ? prev : { coreMB: coreVal, electronMB: uiVal }));
      return { coreMB: coreVal, electronMB: uiVal };
    } catch {
      return null;
    } finally {
      metricsBusyRef.current = false;
    }
  };

  const trimAllMemory = async () => {
    try {
      await api('/api/system/gc', { method: 'POST' });
      if (window.jetlite?.trimMemory) {
        await window.jetlite.trimMemory();
      }
      const latest = await pollMetrics(true);
      if (latest) {
        const total = Math.round((latest.coreMB + latest.electronMB) * 10) / 10;
        showToast(`⚡ 已释放空闲内存（总占用 ${total}MB · Core ${latest.coreMB}M${latest.electronMB > 0 ? ` · UI ${latest.electronMB}M` : ''}）`);
      } else {
        showToast('⚡ 已执行内存与缓存回收');
      }
    } catch {
      showToast('⚡ 已执行内存回收');
    }
  };

  useEffect(() => {
    pollMetrics(true);
    const id = setInterval(() => {
      if (!document.hidden) pollMetrics(false);
    }, 10000);
    const onVis = () => {
      if (!document.hidden) pollMetrics(false);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const splitTab = tabs.find((t) => t.id === splitTabId);

  // Auto-synthesized IntelliJ/PyCharm Run Widget targets (including .idea RunManager & auto-discovered Spring Boot / main() classes)!
  const quickRunTargets = useMemo<QuickRunTarget[]>(() => {
    const list: QuickRunTarget[] = [];
    const seen = new Set<string>();
    const pushUnique = (t: QuickRunTarget) => {
      if (seen.has(t.id)) return;
      seen.add(t.id);
      list.push(t);
    };
    // Prioritize .idea/workspace.xml & .idea/runConfigurations selected configuration first when present
    for (const rc of runConfigs) {
      if ((rc as any).selected) {
        pushUnique({ id: rc.id, label: rc.name, command: rc.command, args: rc.args || [], cwd: rc.cwd, env: rc.env });
      }
    }
    for (const rt of projectModel?.runTargets || []) {
      pushUnique({
        id: rt.id,
        label: rt.name,
        command: rt.command,
        args: rt.args || [],
        cwd: rt.cwd,
      });
    }
    if (activeTab?.kind === 'file' && activeTab.path?.endsWith('.py') && activePython) {
      pushUnique({
        id: `py:active`,
        label: `Python · ${activeTab.title}`,
        command: activePython,
        args: [activeTab.path],
      });
    }
    if (mavenProjects.length > 0) {
      const m = mavenProjects[0];
      const bin = m.mavenBin || 'mvn';
      const extra = skipTests ? ['-DskipTests'] : [];
      pushUnique({ id: 'mvn:compile', label: `Maven · ${m.artifactId} [compile]`, command: bin, args: ['-f', m.pomPath, 'compile', ...extra] });
      pushUnique({ id: 'mvn:test', label: `Maven · ${m.artifactId} [test]`, command: bin, args: ['-f', m.pomPath, 'test'] });
      pushUnique({ id: 'mvn:package', label: `Maven · ${m.artifactId} [package]`, command: bin, args: ['-f', m.pomPath, 'package', ...extra] });
    }
    if (activePython && (pythonInfo?.hasPyproject || pythonInfo?.hasRequirements || pythonInfo?.hasPytest)) {
      pushUnique({ id: 'py:pytest', label: 'Pytest · All Tests', command: activePython, args: ['-m', 'pytest', '-v'] });
    }
    for (const rc of runConfigs) {
      pushUnique({ id: rc.id, label: rc.name, command: rc.command, args: rc.args || [], cwd: rc.cwd, env: rc.env });
    }
    return list;
  }, [projectModel?.runTargets, activeTab?.path, activeTab?.title, activePython, mavenProjects, skipTests, pythonInfo, runConfigs]);

  useEffect(() => {
    if (quickRunTargets.length > 0 && !quickRunTargets.some((t) => t.id === selectedRunId)) {
      const ideaSel = runConfigs.find((r: any) => r?.selected);
      const preferred = ideaSel && quickRunTargets.some((t) => t.id === ideaSel.id)
        ? ideaSel.id
        : quickRunTargets[0].id;
      setSelectedRunId(preferred);
    }
  }, [quickRunTargets, selectedRunId, runConfigs]);

  const openWorkspaceFolder = async (folderPath?: string) => {
    let target = folderPath;
    if (!target) {
      if (window.jetlite?.openFolderDialog) {
        target = (await window.jetlite.openFolderDialog()) || '';
      } else {
        target =
          (await showPrompt({
            title: '打开本地工程目录 · Open Project Folder',
            message: '请输入要打开的本地工程目录绝对路径：',
            defaultValue: workspaceRoot || defaultProjectsDir || '',
            placeholder: '/path/to/project 或 C:\\Users\\...\\project',
            confirmText: '打开工程',
          })) || '';
      }
    }
    if (!target.trim()) return;
    target = target.trim();
    try {
      await api('/api/workspace/open', { method: 'POST', body: JSON.stringify({ path: target }) });
      setTabs([]);
      setActiveTabId('');
      setSplitTabId('');
      setRecentFiles([]);
      setOpenPopover(null);
      await refreshWorkspace();
      await Promise.all([refreshGit(), refreshToolchains(), refreshDefaultDB(), refreshProjectModel(true)]);
      showToast(`Opened ${target.split(/[\\/]/).pop()}`);
    } catch (e: any) {
      showToast(`Open failed: ${e.message}`);
    }
  };

  const runDiagnostics = async (filePath: string, content?: string) => {
    try {
      const list = await api<DiagnosticItem[]>('/api/diagnostics/check', {
        method: 'POST',
        body: JSON.stringify(content !== undefined ? { path: filePath, content } : { path: filePath }),
      });
      setDiagnostics(list || []);
    } catch {
      setDiagnostics([]);
    }
  };

  const scanTodos = async () => {
    try {
      const list = await api<TodoItem[]>('/api/workspace/todos');
      setTodos(list || []);
    } catch {
      setTodos([]);
    }
  };

  useEffect(() => {
    if (!activeTab || activeTab.kind !== 'file' || !activeTab.path) {
      setSymbols([]);
      setBlameLines([]);
      setDiagnostics([]);
      return;
    }
    api<SymbolItem[]>(`/api/symbols/outline?path=${encodeURIComponent(activeTab.path)}`)
      .then((s) => setSymbols(s || []))
      .catch(() => setSymbols([]));
    runDiagnostics(activeTab.path, activeTab.content);
    if (showBlame && (activeTab.relPath || activeTab.path)) {
      api<GitBlameLine[]>(`/api/git/blame?path=${encodeURIComponent(activeTab.relPath || activeTab.path)}`)
        .then((b) => setBlameLines(b || []))
        .catch(() => setBlameLines([]));
    } else {
      setBlameLines([]);
    }
  }, [activeTabId, activeTab?.path, showBlame]);

  const pushNavEntry = (path: string, line?: number, col?: number) => {
    const cur = navHistoryRef.current;
    let list = cur.idx >= 0 && cur.idx < cur.items.length - 1 ? cur.items.slice(0, cur.idx + 1) : [...cur.items];

    // Snapshot exact departure file & cursor line before jumping away (authentic IntelliJ Back behavior!)
    if (activeTab?.kind === 'file' && activeTab.path) {
      const depLine = cursor.line || 1;
      const depCol = cursor.col || 1;
      const tip = list[list.length - 1];
      if (!tip) {
        list.push({ path: activeTab.path, line: depLine, col: depCol });
      } else if (tip.path === activeTab.path) {
        list[list.length - 1] = { path: activeTab.path, line: depLine, col: depCol };
      } else if (activeTab.path !== path) {
        list.push({ path: activeTab.path, line: depLine, col: depCol });
      }
    }

    const last = list[list.length - 1];
    if (last && last.path === path && (line === undefined || Math.abs((last.line || 1) - (line || 1)) === 0)) {
      navHistoryRef.current = { items: list, idx: list.length - 1 };
      setNavHistory(list);
      setNavIdx(list.length - 1);
      return;
    }

    list = [...list, { path, line, col }].slice(-60);
    const nextIdx = list.length - 1;
    navHistoryRef.current = { items: list, idx: nextIdx };
    setNavHistory(list);
    setNavIdx(nextIdx);
  };

  const [editorScrollFrac, setEditorScrollFrac] = useState(0);
  const jumpSeqRef = useRef(1);
  const nextJumpNonce = () => ++jumpSeqRef.current;

  const activateExistingTab = (
    existing: OpenTab,
    inSplit: boolean,
    skipNav: boolean,
    jumpLine?: number,
    jumpCol?: number,
    forcePreviewMode?: FilePreviewMode,
  ) => {
    if (inSplit) setSplitTabId(existing.id);
    else setActiveTabId(existing.id);
    if (jumpLine || forcePreviewMode || jumpCol) {
      const nonce = nextJumpNonce();
      setTabs((prev) =>
        prev.map((t) =>
          t.id === existing.id
            ? {
                ...t,
                ...(jumpLine ? { jumpLine, jumpCol: jumpCol || 0, jumpNonce: nonce } : {}),
                ...(forcePreviewMode ? { previewMode: forcePreviewMode } : {}),
              }
            : t
        )
      );
    }
    if (!skipNav && existing.path) pushNavEntry(existing.path, jumpLine, jumpCol);
    setRecentFiles((prev) => [
      { path: existing.path!, relPath: existing.relPath || existing.title, title: existing.title },
      ...prev.filter((x) => !sameFilePath(x.path, existing.path)),
    ].slice(0, 25));
  };

  const openFile = async (
    filePath: string,
    jumpLine?: number,
    inSplit = false,
    skipNav = false,
    forcePreviewMode?: FilePreviewMode,
    jumpCol?: number,
  ) => {
    const raw = (filePath || '').trim();
    if (!raw) return;
    let candidate = raw;
    if (!raw.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(raw) && workspaceRoot) {
      const sep = workspaceRoot.includes('\\') ? '\\' : '/';
      candidate = `${workspaceRoot.replace(/[\\/]+$/, '')}${sep}${raw.replace(/^\.[\\/]/, '').replace(/[\\/]+/g, sep)}`;
    }
    const existingDirect = tabsRef.current.find(
      (t) => t.kind === 'file' && (sameFilePath(t.path, candidate) || sameFilePath(t.path, raw)),
    );
    if (existingDirect) {
      activateExistingTab(existingDirect, inSplit, skipNav, jumpLine, jumpCol, forcePreviewMode);
      return;
    }
    try {
      const fc = await api<any>(`/api/fs/read?path=${encodeURIComponent(candidate)}`);
      // Secondary deduplication by canonical fc.path (handles relative stack traces, symlinks, Windows case & race opens!)
      const existingCanon = tabsRef.current.find((t) => t.kind === 'file' && sameFilePath(t.path, fc.path));
      if (existingCanon) {
        activateExistingTab(existingCanon, inSplit, skipNav, jumpLine, jumpCol, forcePreviewMode);
        return;
      }
      const prevCap = detectPreviewFlavor(fc.path, fc.language, fc.isBinary);
      const tab: OpenTab = {
        id: `file:${fc.path}`,
        kind: 'file',
        title: fc.name,
        path: fc.path,
        relPath: fc.relPath,
        content: fc.content || '',
        savedContent: fc.content || '',
        language: fc.language || 'plaintext',
        dirty: false,
        isBinary: fc.isBinary,
        eol: fc.eol || 'LF',
        encoding: fc.encoding || 'UTF-8',
        lineCount: fc.lineCount || 1,
        jumpLine,
        jumpCol: jumpCol || 0,
        jumpNonce: jumpLine ? nextJumpNonce() : undefined,
        previewMode: forcePreviewMode || prevCap?.defaultMode || 'editor',
      };
      setTabs((prev) => (prev.some((x) => x.id === tab.id || sameFilePath(x.path, tab.path)) ? prev : [...prev, tab]));
      if (inSplit) setSplitTabId(tab.id);
      else setActiveTabId(tab.id);
      if (!skipNav) pushNavEntry(fc.path, jumpLine, jumpCol);
      setRecentFiles((prev) => [{ path: fc.path, relPath: fc.relPath || fc.name, title: fc.name }, ...prev.filter((x) => !sameFilePath(x.path, fc.path))].slice(0, 25));
    } catch (e: any) {
      showToast(`Cannot open file: ${e.message}`);
    }
  };

  const handleTreePathRenamed = (oldPath: string, newPath: string, isDir: boolean) => {
    if (!oldPath || !newPath || sameFilePath(oldPath, newPath)) return;
    const sep = oldPath.includes('\\') ? '\\' : '/';
    const normOldSlash = oldPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const evicted: string[] = [];
    const idMap = new Map<string, string>();
    setTabs((prev) =>
      prev.map((t) => {
        if (t.kind !== 'file' || !t.path) return t;
        let nextPath = '';
        const normTabSlash = t.path.replace(/\\/g, '/');
        if (!isDir && sameFilePath(t.path, oldPath)) {
          nextPath = newPath;
        } else if (
          isDir &&
          (sameFilePath(t.path, oldPath) ||
            normTabSlash.toLowerCase().startsWith(`${normOldSlash.toLowerCase()}/`))
        ) {
          nextPath = newPath.replace(/[\\/]+$/, '') + t.path.slice(oldPath.replace(/[\\/]+$/, '').length);
        }
        if (!nextPath) return t;
        evicted.push(t.path);
        const nextId = `file:${nextPath}`;
        idMap.set(t.id, nextId);
        const nextTitle = nextPath.split(/[\\/]/).pop() || t.title;
        const wsPrefix = workspaceRoot ? workspaceRoot.replace(/[\\/]+$/, '') + sep : '';
        const nextRel = wsPrefix && nextPath.toLowerCase().startsWith(wsPrefix.toLowerCase())
          ? nextPath.slice(wsPrefix.length).replace(/\\/g, '/')
          : t.relPath;
        return { ...t, id: nextId, path: nextPath, title: nextTitle, relPath: nextRel };
      })
    );
    evicted.forEach((p) => dispatchEditorCmd('evict-model', { path: p }));
    if (idMap.size > 0) {
      setActiveTabId((cur) => idMap.get(cur) || cur);
      setSplitTabId((cur) => idMap.get(cur) || cur);
    }
  };

  const handleTreePathDeleted = (deletedPath: string, isDir: boolean) => {
    if (!deletedPath) return;
    const normDelSlash = deletedPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const matches = (p?: string) =>
      Boolean(
        p &&
          (sameFilePath(p, deletedPath) ||
            (isDir && p.replace(/\\/g, '/').toLowerCase().startsWith(`${normDelSlash}/`))),
      );
    const removedTabs = tabsRef.current.filter((t) => t.kind === 'file' && matches(t.path));
    if (removedTabs.length === 0) return;
    removedTabs.forEach((t) => {
      if (t.path) dispatchEditorCmd('evict-model', { path: t.path });
    });
    const removedIds = new Set(removedTabs.map((t) => t.id));
    setTabs((prev) => {
      const next = prev.filter((t) => !removedIds.has(t.id));
      setActiveTabId((cur) => (removedIds.has(cur) ? (next[next.length - 1]?.id || '') : cur));
      setSplitTabId((cur) => (removedIds.has(cur) ? '' : cur));
      return next;
    });
  };

  const navigateBack = () => {
    const cur = navHistoryRef.current;
    if (cur.idx <= 0) return;
    const nextIdx = cur.idx - 1;
    const target = cur.items[nextIdx];
    if (target) {
      navHistoryRef.current = { items: cur.items, idx: nextIdx };
      setNavIdx(nextIdx);
      openFile(target.path, target.line, false, true, undefined, target.col);
    }
  };

  const navigateForward = () => {
    const cur = navHistoryRef.current;
    if (cur.idx < 0 || cur.idx >= cur.items.length - 1) return;
    const nextIdx = cur.idx + 1;
    const target = cur.items[nextIdx];
    if (target) {
      navHistoryRef.current = { items: cur.items, idx: nextIdx };
      setNavIdx(nextIdx);
      openFile(target.path, target.line, false, true, undefined, target.col);
    }
  };

  const jumpToLastEdit = () => {
    if (!lastEditLoc) {
      showToast('暂无最近编辑位置');
      return;
    }
    openFile(lastEditLoc.path, lastEditLoc.line);
  };

  const createScratch = async (ext: string, content = '', name = '') => {
    try {
      const sf = await api<ScratchFile>('/api/scratches', {
        method: 'POST',
        body: JSON.stringify({ ext, content, name }),
      });
      await loadScratches();
      await openFile(sf.path);
      showToast(`Created scratch: ${sf.name}`);
    } catch (e: any) {
      showToast(`Scratch error: ${e.message}`);
    }
  };

  const findUsagesForWord = async (word: string) => {
    if (!word.trim()) return;
    try {
      const items = await api<UsageItem[]>(`/api/symbols/usages?word=${encodeURIComponent(word)}`);
      setUsages({ word, items: items || [] });
      setBottomTool('usages');
      showToast(`Found ${items?.length || 0} usage(s) of "${word}"`);
    } catch (e: any) {
      showToast(`Find Usages error: ${e.message}`);
    }
  };

  const handleJumpToSymbols = (targets: SymbolItem[], title: string) => {
    if (!targets || targets.length === 0) return;
    if (targets.length === 1) {
      const target = targets[0];
      openFile(target.path, target.line, false, false, undefined, target.column);
      const label = target.container ? `${target.container}.${target.name}` : target.name;
      showToast(`↳ ${label} (${target.relPath}:${target.line})`);
      return;
    }
    setSymbolPicker({
      open: true,
      title,
      items: targets,
    });
  };

  // Authentic IntelliJ Cmd+B / Cmd+Click:
  // - If cursor is already ON an interface/abstract declaration or interface method -> jumps straight to its implementation(s)!
  // - If cursor is ON a concrete declaration with no subtypes -> auto-opens Find Usages!
  // - If 1 definition -> jumps directly
  // - If multiple definitions -> opens floating Symbol Picker!
  const handleGoToDefinition = async (
    word: string,
    currentLine?: number,
    column?: number,
    contentOverride?: string,
    fromOverride?: string,
  ) => {
    if (!word.trim()) return;
    try {
      const from = fromOverride || (activeTab?.kind === 'file' && activeTab.path ? activeTab.path : '');
      const lineParam = currentLine || 0;
      const colParam = column || 0;
      const sourceTab = from
        ? tabsRef.current.find((t) => t.kind === 'file' && sameFilePath(t.path, from))
        : activeTab;
      const liveContent = contentOverride !== undefined ? contentOverride : sourceTab?.content;
      const payload = {
        word,
        from,
        line: lineParam,
        column: colParam,
        ...(liveContent !== undefined ? { content: liveContent } : {}),
      };
      const defs = await api<SymbolItem[]>('/api/symbols/definition', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const isStandingOnDecl = Boolean(
        from &&
          lineParam > 0 &&
          defs &&
          defs.length > 0 &&
          sameFilePath(defs[0].path, from) &&
          defs[0].line === lineParam,
      );
      if (isStandingOnDecl) {
        const impls = await api<SymbolItem[]>('/api/symbols/implementations', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (impls && impls.length === 1) {
          const target = impls[0];
          openFile(target.path, target.line, false, false, undefined, target.column);
          const label = target.container ? `${target.container}.${target.name}` : target.name;
          showToast(`↳ 已跳转到实现: ${label} (按 Alt+F7 查看全部引用)`);
          return;
        }
        if (impls && impls.length > 1) {
          setSymbolPicker({
            open: true,
            title: `Choose Implementation of "${word}" (${impls.length})`,
            items: impls,
          });
          return;
        }
        await findUsagesForWord(word);
        return;
      }
      if (defs && defs.length === 1) {
        openFile(defs[0].path, defs[0].line, false, false, undefined, defs[0].column);
        return;
      }
      if (defs && defs.length > 1) {
        setSymbolPicker({
          open: true,
          title: `Choose Declaration of "${word}" (${defs.length})`,
          items: defs,
        });
        return;
      }
      // Fallback: check implementations first, then usages so Cmd+Click / Cmd+B never dead-ends!
      const fallbackImpls = await api<SymbolItem[]>('/api/symbols/implementations', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (fallbackImpls && fallbackImpls.length > 0) {
        handleJumpToSymbols(fallbackImpls, `Choose Implementation of "${word}" (${fallbackImpls.length})`);
        return;
      }
      const usageHits = await api<UsageItem[]>(`/api/symbols/usages?word=${encodeURIComponent(word)}`);
      if (usageHits && usageHits.length > 0) {
        setUsages({ word, items: usageHits });
        setBottomTool('usages');
        showToast(`No declaration found for "${word}" — showing ${usageHits.length} usage(s)`);
      } else {
        showToast(`No declaration or usages found for "${word}"`);
      }
    } catch (e: any) {
      showToast(`Navigate error: ${e.message}`);
    }
  };

  const handleGoToImplementation = async (
    word: string,
    currentLine?: number,
    column?: number,
    contentOverride?: string,
    fromOverride?: string,
  ) => {
    if (!word.trim()) return;
    try {
      const from = fromOverride || (activeTab?.kind === 'file' && activeTab.path ? activeTab.path : '');
      const lineParam = currentLine || cursor.line || 0;
      const colParam = column || 0;
      const sourceTab = from
        ? tabsRef.current.find((t) => t.kind === 'file' && sameFilePath(t.path, from))
        : activeTab;
      const liveContent = contentOverride !== undefined ? contentOverride : sourceTab?.content;
      const impls = await api<SymbolItem[]>('/api/symbols/implementations', {
        method: 'POST',
        body: JSON.stringify({
          word,
          from,
          line: lineParam,
          column: colParam,
          ...(liveContent !== undefined ? { content: liveContent } : {}),
        }),
      });
      if (impls && impls.length === 1) {
        const target = impls[0];
        openFile(target.path, target.line, false, false, undefined, target.column);
        const label = target.container ? `${target.container}.${target.name}` : target.name;
        showToast(`↳ 已跳转到实现: ${label}`);
      } else if (impls && impls.length > 1) {
        setSymbolPicker({
          open: true,
          title: `Choose Implementation of "${word}" (${impls.length})`,
          items: impls,
        });
      } else {
        showToast(`未找到 "${word}" 的实现类或实现方法`);
      }
    } catch (e: any) {
      showToast(`Implementation lookup error: ${e.message}`);
    }
  };

  const handleNextDiagnostic = (reverse = false) => {
    if (!activeTab || activeTab.kind !== 'file' || diagnostics.length === 0) {
      showToast('当前文件无语法/诊断问题');
      return;
    }
    const sorted = [...diagnostics].sort((a, b) => a.line - b.line);
    let target: DiagnosticItem | undefined;
    if (reverse) {
      target = [...sorted].reverse().find((d) => d.line < cursor.line) || sorted[sorted.length - 1];
    } else {
      target = sorted.find((d) => d.line > cursor.line) || sorted[0];
    }
    if (target) {
      const nonce = nextJumpNonce();
      setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, jumpLine: target!.line, jumpNonce: nonce } : t)));
      showToast(`${target.severity.toUpperCase()} L${target.line}: ${target.message}`);
    }
  };

  const executeSQLFromEditor = async (rawSql: string) => {
    const query = rawSql.trim();
    if (!query) return;
    let dbTarget = activeDb;
    if (!dbTarget) {
      try {
        const conns = await api<any[]>('/api/db/connections');
        if (conns?.length) {
          dbTarget = { id: conns[0].id, name: conns[0].name };
          setActiveDb(dbTarget);
        }
      } catch {}
    }
    if (!dbTarget) {
      showToast('No DB connection yet — opening Database Explorer to auto-discover or connect');
      setPendingDbSql({ id: Date.now(), sql: query });
      openSingletonTab('database', 'Database');
      return;
    }
    try {
      const safety = await api<{ dangerous: boolean; reason?: string }>('/api/db/check-safety', {
        method: 'POST',
        body: JSON.stringify({ query }),
      });
      if (safety?.dangerous) {
        const ok = await showConfirm({
          title: '⚠️ SQL Safety Guard',
          message: `${safety.reason}\n\n${query.slice(0, 260)}\n\n确定继续执行该 SQL 语句吗？`,
          confirmText: '确认执行',
          danger: true,
        });
        if (!ok) return;
      }
    } catch {}

    setBottomTool('sqlresult');
    setInlineSqlResult({ sql: query, dbName: dbTarget.name, busy: true });
    try {
      const res = await api<any>('/api/db/query', {
        method: 'POST',
        body: JSON.stringify({ connectionId: dbTarget.id, query, maxRows: 500 }),
      });
      setInlineSqlResult({ sql: query, dbName: dbTarget.name, result: res, busy: false });
      showToast(res.isSelect ? `SQL: ${res.rowCount} row(s) (${res.durationMs}ms)` : `${res.message} (${res.durationMs}ms)`);
    } catch (e: any) {
      setInlineSqlResult({ sql: query, dbName: dbTarget.name, error: e.message, busy: false });
    }
  };

  const sendActiveHttpFile = async (cursorLineOverride?: number) => {
    if (!activeTab || activeTab.kind !== 'file') return;
    setBottomTool('run');
    setRunLog({ title: `HTTP · ${activeTab.title}`, taskId: '', running: true, text: 'Sending HTTP request...\n' });
    try {
      const r = await api<any>('/api/jetbrains/http-exec', {
        method: 'POST',
        body: JSON.stringify({
          raw: activeTab.content || '',
          cursorLine: cursorLineOverride || cursor.line || 1,
          filePath: activeTab.path || '',
        }),
      });
      let body = r.body || '';
      try { body = JSON.stringify(JSON.parse(body), null, 2); } catch {}
      const hdrs = Object.entries(r.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
      setRunLog({
        title: `HTTP · ${activeTab.title}`,
        taskId: '',
        running: false,
        text: `HTTP ${r.statusCode} ${r.status}  (${r.durationMs}ms)\n${hdrs}\n\n${body}\n`,
      });
      showToast(`HTTP ${r.statusCode} (${r.durationMs}ms)`);
    } catch (e: any) {
      setRunLog({ title: `HTTP · ${activeTab.title}`, taskId: '', running: false, text: `HTTP Request Error: ${e.message}\n` });
    }
  };

  const reloadModifiedTabs = async (paths: string[]) => {
    const pathSet = new Set(paths);
    const toReload = tabsRef.current.filter((t) => t.kind === 'file' && t.path && pathSet.has(t.path));
    for (const t of toReload) {
      try {
        const fc = await api<any>(`/api/fs/read?path=${encodeURIComponent(t.path!)}`);
        setTabs((prev) =>
          prev.map((x) =>
            x.id === t.id
              ? {
                  ...x,
                  content: fc.content || '',
                  savedContent: fc.content || '',
                  dirty: false,
                  eol: fc.eol || x.eol,
                  encoding: fc.encoding || x.encoding,
                  lineCount: fc.lineCount || x.lineCount,
                }
              : x
          )
        );
      } catch {}
    }
  };

  const resolveRepoFilePath = (relOrPath: string): string => {
    const raw = (relOrPath || '').trim();
    if (!raw) return raw;
    if (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) return raw;
    const norm = raw.replace(/\\/g, '/');
    const matched = (gitStatus?.files || []).find((f) => f.path.replace(/\\/g, '/') === norm)
      || (gitStatus?.workspaceFiles || []).find((f) => f.path.replace(/\\/g, '/') === norm || (f.workspacePath || '').replace(/\\/g, '/') === norm);
    const base = matched?.workspacePath
      ? workspaceRoot
      : (gitStatus?.activeRepo || gitStatus?.root || workspaceRoot);
    const rel = matched?.workspacePath || raw;
    if (!base) return rel;
    const sep = base.includes('\\') ? '\\' : '/';
    return `${base.replace(/[\\/]+$/, '')}${sep}${rel.replace(/[\\/]+/g, sep).replace(/^[\\/]+/, '')}`;
  };

  // Authentic IntelliJ "Save All before VCS operation": flush dirty editor buffers to disk
  // so Commit, AI Message, Stage, Checkout, Merge, and Stash always see exact editor contents!
  const flushDirtyTabsForGit = async (_filterRelPaths?: string[]) => {
    const dirtyTabs = tabsRef.current.filter((t) => t.kind === 'file' && t.dirty && t.path && !t.isBinary);
    if (dirtyTabs.length === 0) return;
    for (const t of dirtyTabs) {
      const content = t.content || '';
      try {
        await api('/api/fs/write', {
          method: 'POST',
          body: JSON.stringify({ path: t.path, content, encoding: t.encoding }),
        });
        setTabs((prev) => prev.map((x) => (x.id === t.id ? { ...x, savedContent: content, dirty: false } : x)));
      } catch {}
    }
  };

  // Reload open editor tabs from disk after any working-tree-mutating Git action (Rollback, Pull, Checkout, Merge, Stash Pop/Apply, Revert, Reset, Conflict Resolve)
  const syncOpenTabsWithDisk = async (targetRelPaths?: string[], forceOverwriteDirty = false) => {
    const openFileTabs = tabsRef.current.filter((t) => t.kind === 'file' && t.path && !t.isBinary);
    if (openFileTabs.length === 0) return;
    const targetNormSet = new Set(
      (targetRelPaths || []).map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '')),
    );
    const closedIds: string[] = [];
    const closedPaths: string[] = [];
    let activeUpdatedPath = '';
    for (const t of openFileTabs) {
      const tNorm = (t.path || '').replace(/\\/g, '/');
      const rNorm = (t.relPath || '').replace(/\\/g, '/');
      const isTargeted = targetNormSet.size > 0 && (
        targetNormSet.has(rNorm)
        || [...targetNormSet].some((rel) => tNorm === rel || tNorm.endsWith('/' + rel))
      );
      const shouldForce = forceOverwriteDirty && (targetNormSet.size === 0 || isTargeted);
      if (t.dirty && !shouldForce) continue;
      try {
        const fc = await api<any>(`/api/fs/read?path=${encodeURIComponent(t.path!)}`);
        const nextContent = fc.content || '';
        if (nextContent !== t.content || t.dirty || fc.eol !== t.eol || (fc.encoding && fc.encoding !== t.encoding)) {
          setTabs((prev) => prev.map((x) => (
            x.id === t.id
              ? {
                  ...x,
                  content: nextContent,
                  savedContent: nextContent,
                  dirty: false,
                  eol: fc.eol || x.eol,
                  encoding: fc.encoding || x.encoding,
                  lineCount: fc.lineCount || x.lineCount,
                }
              : x
          )));
          if (t.id === activeTabId) activeUpdatedPath = t.path!;
        }
      } catch {
        // File no longer exists on disk (e.g. untracked deleted or removed on branch checkout)
        closedIds.push(t.id);
        if (t.path) closedPaths.push(t.path);
      }
    }
    if (closedIds.length > 0) {
      closedPaths.forEach((p) => dispatchEditorCmd('evict-model', { path: p }));
      const closedSet = new Set(closedIds);
      setTabs((prev) => {
        const next = prev.filter((x) => !closedSet.has(x.id));
        if (closedSet.has(activeTabId)) {
          setActiveTabId(next[next.length - 1]?.id || '');
        }
        return next;
      });
    }
    setGutterRefreshNonce((n) => n + 1);
    if (activeUpdatedPath) {
      runDiagnostics(activeUpdatedPath);
    }
  };

  const saveTab = async (tabId = activeTabId) => {
    const t = tabsRef.current.find((x) => x.id === tabId) || tabs.find((x) => x.id === tabId);
    if (!t || t.kind !== 'file' || !t.path) return;
    let finalContent = t.content || '';
    if (appState?.trimTrailingWhitespace) {
      finalContent = finalContent.replace(/[ \t]+(\r?\n)/g, '$1');
    }
    if (appState?.optimizeImportsOnSave) {
      try {
        const r = await api<{ content: string; changed: boolean }>('/api/workspace/code-action', {
          method: 'POST',
          body: JSON.stringify({ action: 'optimize-imports', path: t.path, language: t.language, content: finalContent }),
        });
        if (r?.changed && r?.content) finalContent = r.content;
      } catch {}
    }
    if (appState?.formatOnSave) {
      try {
        const r = await api<{ content: string }>('/api/fs/format', {
          method: 'POST',
          body: JSON.stringify({ path: t.path, language: t.language, content: finalContent }),
        });
        if (r?.content) finalContent = r.content;
      } catch {}
    }
    try {
      await api('/api/fs/write', {
        method: 'POST',
        body: JSON.stringify({ path: t.path, content: finalContent, encoding: t.encoding }),
      });
      setTabs((prev) => prev.map((x) => (x.id === t.id ? { ...x, content: finalContent, savedContent: finalContent, dirty: false } : x)));
      showToast(`Saved ${t.title} (Local History updated)`);
      runDiagnostics(t.path, finalContent);
      setGutterRefreshNonce((n) => n + 1);
      refreshGit();
    } catch (e: any) {
      showToast(`Save failed: ${e.message}`);
    }
  };

  const saveAllTabs = async () => {
    const dirtyTabs = tabsRef.current.filter((t) => t.kind === 'file' && t.dirty && t.path && !t.isBinary);
    if (dirtyTabs.length === 0) {
      if (activeTab?.kind === 'file' && activeTab.path) {
        await saveTab(activeTab.id);
      } else {
        showToast('所有打开的文件均已保存');
      }
      return;
    }
    let savedCount = 0;
    for (const t of dirtyTabs) {
      const content = t.content || '';
      try {
        await api('/api/fs/write', {
          method: 'POST',
          body: JSON.stringify({ path: t.path, content, encoding: t.encoding }),
        });
        savedCount++;
        setTabs((prev) => prev.map((x) => (x.id === t.id ? { ...x, savedContent: content, dirty: false } : x)));
      } catch {}
    }
    setGutterRefreshNonce((n) => n + 1);
    refreshGit();
    showToast(`✓ 已保存全部修改 (${savedCount} 个文件)`);
  };

  const changeActiveFileEncoding = async (enc: string, mode: 'reload' | 'convert') => {
    if (!activeTab || activeTab.kind !== 'file' || !activeTab.path || activeTab.isBinary) return;
    const targetId = activeTab.id;
    const targetPath = activeTab.path;
    try {
      if (mode === 'reload') {
        const fc = await api<any>(
          `/api/fs/read?path=${encodeURIComponent(targetPath)}&encoding=${encodeURIComponent(enc)}`,
        );
        const nextEnc = fc.encoding || enc;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === targetId
              ? {
                  ...t,
                  content: fc.content || '',
                  savedContent: fc.content || '',
                  encoding: nextEnc,
                  eol: fc.eol || t.eol,
                  dirty: false,
                }
              : t
          )
        );
        showToast(`✓ 已按 ${nextEnc} 编码重新加载 ${activeTab.title}`);
      } else {
        const content = activeTab.content || '';
        await api('/api/fs/write', {
          method: 'POST',
          body: JSON.stringify({ path: targetPath, content, encoding: enc }),
        });
        setTabs((prev) =>
          prev.map((t) =>
            t.id === targetId ? { ...t, savedContent: content, encoding: enc, dirty: false } : t
          )
        );
        refreshGit();
        showToast(`✓ 已将 ${activeTab.title} 无损转换并保存为 ${enc}`);
      }
    } catch (e: any) {
      showToast(`编码操作失败: ${e?.message || e}`);
    }
  };

  const changeActiveFileEol = (nextEol: 'LF' | 'CRLF') => {
    if (!activeTab || activeTab.kind !== 'file' || activeTab.isBinary) return;
    const targetId = activeTab.id;
    const raw = activeTab.content || '';
    const converted = raw.replace(/\r?\n/g, nextEol === 'CRLF' ? '\r\n' : '\n');
    setTabs((prev) =>
      prev.map((t) =>
        t.id === targetId
          ? { ...t, content: converted, eol: nextEol, dirty: converted !== t.savedContent || t.eol !== nextEol }
          : t
      )
    );
    showToast(`✓ 行尾分隔符已切换为 ${nextEol}`);
  };

  // IntelliJ-style Auto Save (afterDelay / onFocusChange) when enabled in Settings
  useEffect(() => {
    const mode = appState?.autoSave;
    if (!mode || mode === 'off') return;
    const dirtyFileTabs = tabs.filter((t) => t.kind === 'file' && t.dirty && t.path && !t.isBinary);
    if (dirtyFileTabs.length === 0) return;

    if (mode === 'afterDelay') {
      const timer = setTimeout(() => {
        dirtyFileTabs.forEach((t) => {
          saveTab(t.id);
        });
      }, 1200);
      return () => clearTimeout(timer);
    }

    if (mode === 'onFocusChange') {
      const onBlur = () => {
        dirtyFileTabs.forEach((t) => {
          saveTab(t.id);
        });
      };
      window.addEventListener('blur', onBlur);
      return () => window.removeEventListener('blur', onBlur);
    }
  }, [appState?.autoSave, tabs]);

  const removeRecentWorkspace = async (targetPath: string) => {
    try {
      const nextState = await api<any>(`/api/workspace/recent?path=${encodeURIComponent(targetPath)}`, {
        method: 'DELETE',
      });
      setRecentWorkspaces(nextState?.recentWorkspaces || []);
      showToast('已从最近工程列表中移除');
    } catch {}
  };

  const clearRecentWorkspaces = async () => {
    try {
      const nextState = await api<any>('/api/workspace/recent?all=true', {
        method: 'DELETE',
      });
      setRecentWorkspaces(nextState?.recentWorkspaces || []);
      showToast('已清空最近工程记录');
    } catch {}
  };

  const formatActiveFile = async () => {
    if (!activeTab || activeTab.kind !== 'file' || !activeTab.path) return;
    try {
      const r = await api<{ content: string; formatter: string }>('/api/fs/format', {
        method: 'POST',
        body: JSON.stringify({ path: activeTab.path, language: activeTab.language, content: activeTab.content || '' }),
      });
      setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, content: r.content, dirty: r.content !== t.savedContent } : t)));
      showToast(`Formatted via ${r.formatter}`);
    } catch (e: any) {
      showToast(`Format error: ${e.message}`);
    }
  };

  const compareActiveWithClipboard = async () => {
    if (!activeTab || activeTab.kind !== 'file') return;
    try {
      const clip = await navigator.clipboard.readText();
      openDiffTab({
        id: `diff:clip:${Date.now()}`,
        title: `Clipboard ↔ ${activeTab.title}`,
        original: clip,
        modified: activeTab.content || '',
        language: activeTab.language,
        readOnly: true,
      });
    } catch {
      showToast('Clipboard permission unavailable — paste directly in Beyond Compare');
      openSingletonTab('compare', 'Beyond Compare');
    }
  };

  const goToLinePrompt = async () => {
    if (!activeTab || activeTab.kind !== 'file') return;
    const val = await showPrompt({
      title: `跳转到行 · Go to Line (${activeTab.title})`,
      message: `请输入目标行号 (1–${activeTab.lineCount || 9999})，支持 line:column 格式：`,
      defaultValue: `${cursor.line}:${cursor.col}`,
      confirmText: '跳转',
    });
    if (!val) return;
    const [lnStr, colStr] = val.trim().split(':');
    const ln = Number(lnStr);
    const col = Number(colStr) || 1;
    if (ln > 0) {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id ? { ...t, jumpLine: ln, jumpCol: col, jumpNonce: Date.now() } : t
        )
      );
    }
  };

  const closeTab = (id: string) => {
    const idx = tabs.findIndex((t) => t.id === id);
    const closing = tabs[idx];
    if (closing?.kind === 'file' && closing.path) {
      setClosedTabs((prev) => [{ path: closing.path!, title: closing.title }, ...prev.filter((x) => x.path !== closing.path)].slice(0, 20));
    }
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    if (activeTabId === id) {
      const fallback = next[Math.min(Math.max(0, idx - 1), next.length - 1)] || next[next.length - 1];
      setActiveTabId(fallback ? fallback.id : '');
    }
    if (splitTabId === id) setSplitTabId('');
  };

  const togglePinTab = (id: string) => {
    setTabs((prev) => {
      const next = prev.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t));
      return [...next.filter((t) => t.pinned), ...next.filter((t) => !t.pinned)];
    });
  };

  const closeOtherTabs = (keepId: string) => {
    const kept = tabs.filter((t) => t.id === keepId || t.pinned);
    setTabs(kept);
    setActiveTabId(kept.length ? keepId : '');
    if (splitTabId && !kept.some((t) => t.id === splitTabId)) setSplitTabId('');
  };

  const closeTabsToLeft = (targetId: string) => {
    const idx = tabs.findIndex((t) => t.id === targetId);
    if (idx <= 0) return;
    const kept = tabs.filter((t, i) => i >= idx || t.pinned);
    setTabs(kept);
    if (!kept.some((t) => t.id === activeTabId)) setActiveTabId(targetId);
  };

  const closeTabsToRight = (targetId: string) => {
    const idx = tabs.findIndex((t) => t.id === targetId);
    if (idx < 0 || idx >= tabs.length - 1) return;
    const kept = tabs.filter((t, i) => i <= idx || t.pinned);
    setTabs(kept);
    if (!kept.some((t) => t.id === activeTabId)) setActiveTabId(targetId);
  };

  const reopenClosedTab = () => {
    if (closedTabs.length === 0) return;
    const [latest, ...rest] = closedTabs;
    setClosedTabs(rest);
    if (latest?.path) openFile(latest.path);
  };

  const closeAllTabs = () => {
    const kept = tabs.filter((t) => t.pinned);
    setTabs(kept);
    setActiveTabId(kept.length ? kept[0].id : '');
    if (!kept.some((t) => t.id === splitTabId)) setSplitTabId('');
  };

  const closeUnmodifiedTabs = () => {
    const kept = tabs.filter((t) => t.dirty || t.pinned);
    setTabs(kept);
    if (!kept.some((t) => t.id === activeTabId)) {
      setActiveTabId(kept.length ? kept[kept.length - 1].id : '');
    }
    if (splitTabId && !kept.some((t) => t.id === splitTabId)) {
      setSplitTabId('');
    }
  };

  const handleRunGutterTarget = (item: GutterRunItem) => {
    if (item.kind === 'http') {
      sendActiveHttpFile(item.line);
      return;
    }
    if (item.kind === 'test' && (item.framework === 'pytest' || item.framework === 'go' || item.framework === 'vitest')) {
      setBottomTool('tests');
      setTestRunnerPending({
        framework: item.framework,
        targetFile: activeTab?.path,
        testName: item.testName,
        nonce: Date.now(),
      });
      return;
    }
    const cmd = item.command === 'python3' && activePython ? activePython : item.command;
    runCommand(item.label, cmd, item.args || [], item.cwd);
  };

  const handleExecuteInPythonConsole = (snippet: string) => {
    setBottomTool('pyconsole');
    setPyConsolePending({ code: snippet, nonce: Date.now() });
  };

  const handleOptimizeActiveImports = async () => {
    if (!activeTab || activeTab.kind !== 'file' || !activeTab.path) return;
    try {
      const res = await api<any>('/api/workspace/code-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'optimize-imports',
          path: activeTab.path,
          language: activeTab.language,
          content: activeTab.content || '',
        }),
      });
      if (res?.content && res.content !== activeTab.content) {
        setTabs((prev) =>
          prev.map((t) => (t.id === activeTab.id ? { ...t, content: res.content, dirty: res.content !== t.savedContent } : t))
        );
        showToast(res.removedCount > 0 ? `已优化导入（移除 ${res.removedCount} 个未使用导入）` : '已排序并整理导入');
      } else {
        showToast('导入已是最佳状态');
      }
    } catch (e: any) {
      showToast(`Optimize Imports 失败: ${e?.message || e}`);
    }
  };

  const handleActivateJoyCode = async () => {
    try {
      const res = await api<any>('/api/plugins/activate-joycode', { method: 'POST', body: '{}' });
      await refreshInstalledPlugins();
      setPluginRefreshKey((k) => k + 1);
      if (res?.plugin?.id) {
        setRightTool(`plugin:${res.plugin.id}`);
        showToast(res.plugin.hasWebView ? '已打开 JoyCode 原版 JCEF 前端窗口' : '已打开 JoyCode 独立插件工作台');
      }
    } catch (e: any) {
      showToast(`挂载 JoyCode 失败: ${e?.message || e}`);
    }
  };

  const openSingletonTab = (kind: 'compare' | 'database' | 'webpreview', title: string, previewUrl?: string) => {
    const id = `tool:${kind}`;
    setTabs((prev) => {
      const existing = prev.find((t) => t.id === id);
      if (!existing) return [...prev, { id, kind, title, previewUrl }];
      if (previewUrl) return prev.map((t) => (t.id === id ? { ...t, previewUrl } : t));
      return prev;
    });
    setActiveTabId(id);
  };

  const openDiffTab = (cfg: {
    id: string; title: string; original: string; modified: string;
    language?: string; readOnly?: boolean; onApplyModified?: (val: string) => void;
  }) => {
    setTabs((prev) => {
      const filtered = prev.filter((t) => t.id !== cfg.id);
      return [...filtered, {
        id: cfg.id, kind: 'diff', title: cfg.title,
        language: cfg.language || 'plaintext',
        diffOriginal: cfg.original, diffModified: cfg.modified,
        diffReadOnly: cfg.readOnly ?? true, onApplyModified: cfg.onApplyModified,
      }];
    });
    setActiveTabId(cfg.id);
  };

  const handleOpenGitDiff = async (relPath: string, staged: boolean) => {
    try {
      const fd = await api<any>(`/api/git/diff?path=${encodeURIComponent(relPath)}&staged=${staged}`);
      const ext = relPath.split('.').pop() || '';
      const langMap: Record<string, string> = { java: 'java', py: 'python', ts: 'typescript', tsx: 'typescript', js: 'javascript', go: 'go', sql: 'sql', xml: 'xml', json: 'json', md: 'markdown' };
      openDiffTab({
        id: `diff:git:${relPath}:${staged}`,
        title: `${relPath.split('/').pop()} (${staged ? 'Staged' : 'Diff'})`,
        original: fd.original || '',
        modified: fd.modified || '',
        language: langMap[ext] || 'plaintext',
        readOnly: staged,
        onApplyModified: staged ? undefined : async (newText) => {
          const targetAbs = resolveRepoFilePath(relPath);
          await api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path: targetAbs, content: newText }) });
          await syncOpenTabsWithDisk([relPath], true);
          showToast(`Saved ${relPath}`);
          refreshGit();
        },
      });
    } catch (e: any) {
      showToast(`Diff error: ${e.message}`);
    }
  };

  const handleOpenCommitDiff = async (hash: string, relPath: string) => {
    try {
      const fd = await api<any>(`/api/git/commit-diff?hash=${hash}&path=${encodeURIComponent(relPath)}`);
      openDiffTab({
        id: `diff:commit:${hash}:${relPath}`,
        title: `${hash.slice(0, 7)} · ${relPath.split('/').pop()}`,
        original: fd.original || '',
        modified: fd.modified || '',
        readOnly: true,
      });
    } catch (e: any) {
      showToast(`Commit diff error: ${e.message}`);
    }
  };

  const handleOpenStashFileDiff = async (ref: string, relPath: string) => {
    try {
      const fd = await api<any>(`/api/git/stash-diff?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(relPath)}`);
      const ext = relPath.split('.').pop() || '';
      const langMap: Record<string, string> = { java: 'java', py: 'python', ts: 'typescript', tsx: 'typescript', js: 'javascript', go: 'go', sql: 'sql', xml: 'xml', json: 'json', md: 'markdown' };
      openDiffTab({
        id: `diff:stash:${ref}:${relPath}`,
        title: `${ref} · ${relPath.split('/').pop()}`,
        original: fd.original || '',
        modified: fd.modified || '',
        language: langMap[ext] || 'plaintext',
        readOnly: true,
      });
    } catch (e: any) {
      showToast(`Stash diff error: ${e.message}`);
    }
  };

  const handleOpenConflictResolver = async (initialPath?: string) => {
    await refreshGit();
    setConflictModal({ open: true, initialPath });
  };

  const handleAISmartMerge = async (
    relPath: string,
    ours: string,
    theirs: string,
    base: string,
    merged: string,
  ): Promise<string> => {
    return runOneShotAI(
      'refactor',
      `Resolve the Git merge conflict in "${relPath}" by intelligently preserving the intended logic from both OURS and THEIRS without losing features or leaving any <<<<<<< / ======= / >>>>>>> markers. Return ONLY the complete final resolved file content with no markdown explanation.`,
      [
        { kind: 'file', title: `OURS (Local) - ${relPath}`, content: ours.slice(0, 14000) },
        { kind: 'file', title: `THEIRS (Incoming) - ${relPath}`, content: theirs.slice(0, 14000) },
        ...(base ? [{ kind: 'file', title: `BASE (Common Ancestor) - ${relPath}`, content: base.slice(0, 10000) }] : []),
        { kind: 'file', title: `CONFLICTED FILE - ${relPath}`, content: merged.slice(0, 14000) },
      ],
    );
  };

  const runCommand = async (
    title: string,
    command: string,
    args: string[],
    cwd?: string,
    env?: Record<string, string>,
  ) => {
    runAbortRef.current?.abort();
    const ctrl = new AbortController();
    runAbortRef.current = ctrl;
    const taskId = `run-${Date.now()}`;
    setBottomTool('run');
    setRunLog({ title, taskId, running: true, text: '' });

    let pendingChunk = '';
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flushNow = (markStopped = false) => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      const chunk = pendingChunk;
      pendingChunk = '';
      if (!chunk && !markStopped) return;
      setRunLog((prev) => ({
        ...prev,
        ...(markStopped ? { running: false } : {}),
        ...(chunk ? { text: prev.text + chunk } : {}),
      }));
    };

    try {
      await streamSSE(
        '/api/run/stream',
        { taskId, command, args, cwd: cwd || workspaceRoot, ...(env && Object.keys(env).length > 0 ? { env } : {}) },
        (evt) => {
          if (evt.type === 'stdout' || evt.type === 'stderr' || evt.type === 'info' || evt.type === 'error') {
            pendingChunk += evt.data || '';
            if (!flushTimer) {
              flushTimer = setTimeout(() => flushNow(false), 36);
            }
          } else if (evt.type === 'exit') {
            flushNow(true);
          }
        },
        ctrl.signal,
      );
    } catch (e: any) {
      flushNow(false);
      if (e.name !== 'AbortError') {
        setRunLog((prev) => ({ ...prev, running: false, text: prev.text + `\n[Error] ${e.message}\n` }));
      }
    } finally {
      flushNow(true);
    }
  };

  const runSelectedTarget = () => {
    const tgt = quickRunTargets.find((t) => t.id === selectedRunId) || quickRunTargets[0];
    if (!tgt) {
      setRightTool('toolchain');
      showToast('Add a Run Configuration or open a Maven/Python project.');
      return;
    }
    runCommand(tgt.label, tgt.command, tgt.args, tgt.cwd, tgt.env);
  };

  const handlePullComplete = (res: GitOpResult, meta: GitPullCompleteMeta) => {
    const stratLabel = meta.strategy === 'rebase' ? 'Rebase' : meta.strategy === 'ff-only' ? 'Fast-Forward' : 'Merge';
    const refNote = `${meta.currentBranch} ← ${meta.remote}/${meta.branch} · ${stratLabel}`;
    if (res.ok) {
      const title = res.summary || (res.upToDate ? 'All files are up-to-date' : 'Pull Successful');
      const actions: Array<{ label: string; onClick: () => void }> = [];
      if (!res.upToDate) {
        actions.push({ label: 'View Commits', onClick: () => { setToast(null); openGitLog(); } });
      }
      actions.push({ label: 'Console', onClick: () => { setToast(null); openGitConsole(); } });
      showToast(title, {
        detail: refNote,
        level: 'success',
        actions,
      });
    } else if (res.hasConflicts) {
      const cnt = res.conflictList?.length || 1;
      showToast(`Pull 产生合并冲突 (${cnt} 个文件)`, {
        detail: `${refNote} · 已打开三路冲突解决器`,
        level: 'warning',
        actions: [
          { label: 'Resolve Conflicts', onClick: () => { setToast(null); setConflictModal({ open: true, initialPath: res.conflictList?.[0] }); } },
          { label: 'Console', onClick: () => { setToast(null); openGitConsole(); } },
        ],
      });
    }
  };

  const runQuickGitOp = async (op: 'pull' | 'push' | 'fetch', repoRootOverride?: string) => {
    const targetRepo = repoRootOverride || gitStatus?.activeRepo || gitStatus?.root || '';
    const opTitle = op === 'fetch' ? 'Fetching remotes...' : op === 'push' ? 'Pushing commits...' : 'Pulling changes...';
    showToast(opTitle, { level: 'info', durationMs: 2200 });
    try {
      if (op === 'pull' || op === 'push') {
        await flushDirtyTabsForGit();
      }
      const r = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op, repo: targetRepo }),
      });
      appendGitConsole({
        repoRoot: targetRepo,
        command: r.command || `git ${op}`,
        output: r.output || r.errorMessage || '',
        ok: Boolean(r.ok),
      });
      if (op === 'pull') {
        await syncOpenTabsWithDisk();
      }
      await refreshGit();
      if (r.ok) {
        const defaultTitle = op === 'fetch' ? 'Fetch Successful' : op === 'push' ? 'Push Successful' : 'Pull Successful';
        const actions: Array<{ label: string; onClick: () => void }> = [];
        if (op === 'pull' && !r.upToDate) {
          actions.push({ label: 'View Commits', onClick: () => { setToast(null); openGitLog(); } });
        }
        actions.push({ label: 'Console', onClick: () => { setToast(null); openGitConsole(); } });
        showToast(r.summary || defaultTitle, {
          detail: gitStatus?.branch ? `${gitStatus.branch}${gitStatus.upstream ? ` · ${gitStatus.upstream}` : ''}` : undefined,
          level: 'success',
          actions,
        });
      } else if (r.hasConflicts) {
        showToast(`Git ${op} 产生冲突 (${r.conflictList?.length || 1} 个文件)`, {
          detail: '已自动打开三路冲突解决器',
          level: 'warning',
          actions: [
            { label: 'Console', onClick: () => { setToast(null); openGitConsole(); } },
          ],
        });
        setConflictModal({ open: true, initialPath: r.conflictList?.[0] });
      } else if (r.pushRejected || r.noUpstream) {
        setLeftTool('git');
        showToast(
          r.noUpstream ? '当前分支尚未绑定远程上游' : 'Push 被远端拒绝',
          {
            detail: r.noUpstream ? '请在左侧 Commit 面板一键设置上游并推送' : '请在左侧 Commit 面板选择 Pull & Push',
            level: 'warning',
            actions: [{ label: 'Console', onClick: () => { setToast(null); openGitConsole(); } }],
          },
        );
      } else {
        showToast(`Git ${op} failed`, {
          detail: r.summary || r.errorMessage || '请查看 Git Console 获取详细输出',
          level: 'error',
          actions: [{ label: 'Console', onClick: () => { setToast(null); openGitConsole(); } }],
        });
      }
    } catch (e: any) {
      showToast(`Git ${op} failed`, {
        detail: e?.message || String(e),
        level: 'error',
        actions: [{ label: 'Console', onClick: () => { setToast(null); openGitConsole(); } }],
      });
    }
  };

  const handleShowGitPathDiff = async (repoRoot: string, repoRelPath: string, isDir: boolean) => {
    const cleanRel = (repoRelPath || '.').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || '.';
    if (!isDir) {
      await handleOpenGitDiff(cleanRel, false);
      return;
    }
    try {
      const targetRepo = repoRoot || gitStatus?.activeRepo || gitStatus?.root || '';
      const statusUrl = targetRepo ? `/api/git/status?dir=${encodeURIComponent(targetRepo)}` : '/api/git/status';
      const statusRep = await api<GitStatusReport>(statusUrl).catch(() => gitStatus);
      const matches = (statusRep?.files || []).filter((f) => {
        if (cleanRel === '.') return true;
        const fp = f.path.replace(/\\/g, '/');
        return fp === cleanRel || fp.startsWith(`${cleanRel}/`);
      });
      if (matches.length === 0) {
        showToast(`目录 ${cleanRel} 下当前无未提交修改`);
        return;
      }
      if (matches.length === 1) {
        const only = matches[0];
        await handleOpenGitDiff(only.path, Boolean(only.staged && !only.unstaged));
        return;
      }
      const res = await api<{ diff: string }>('/api/git/diff-all', {
        method: 'POST',
        body: JSON.stringify({
          repo: targetRepo,
          paths: cleanRel === '.' ? [] : [cleanRel],
          staged: false,
          includeUntracked: true,
        }),
      });
      if (!res?.diff?.trim()) {
        showToast(`目录 ${cleanRel} 下无差异文本`);
        return;
      }
      openDiffTab({
        id: `diff:dir:${cleanRel}:${Date.now()}`,
        title: `Diff: ${cleanRel === '.' ? 'Repo' : cleanRel.split('/').pop()} (${matches.length})`,
        original: '',
        modified: res.diff,
        language: 'diff',
        readOnly: true,
      });
    } catch (e: any) {
      showToast(`Diff error: ${e?.message || e}`);
    }
  };

  const handleGitTreeAction = async (
    action: string,
    payload: { node: { path: string; relPath: string; name: string; isDir: boolean }; repoRoot: string; repoRelPath: string },
  ) => {
    const { node, repoRoot, repoRelPath } = payload;
    const effectiveRepo = repoRoot || gitStatus?.activeRepo || gitStatus?.root || '';
    const rel = repoRelPath || node.relPath || '.';

    if (repoRoot && repoRoot !== (gitStatus?.activeRepo || gitStatus?.root) && action !== 'init' && action !== 'clone') {
      try {
        await selectGitRepo(repoRoot);
      } catch {}
    }

    switch (action) {
      case 'commit':
        setLeftTool('git');
        setGitFocusRequest({ pathPrefix: rel, isDir: node.isDir, nonce: Date.now() });
        break;
      case 'add':
        try {
          await flushDirtyTabsForGit();
          await api('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths: [rel], repo: effectiveRepo }) });
          await refreshGit();
          showToast(`Git Add 已暂存: ${rel}`);
        } catch (e: any) {
          showToast(`Git Add 失败: ${e?.message || e}`);
        }
        break;
      case 'unstage':
        try {
          await api('/api/git/unstage', { method: 'POST', body: JSON.stringify({ paths: [rel], repo: effectiveRepo }) });
          await refreshGit();
          showToast(`已取消暂存: ${rel}`);
        } catch (e: any) {
          showToast(`Unstage 失败: ${e?.message || e}`);
        }
        break;
      case 'rollback': {
        const ok = await showConfirm({
          title: 'Git Rollback · 放弃本地修改',
          message: `确定放弃 "${rel}" 未提交的修改并恢复到 HEAD 状态吗？此操作不可撤销。`,
          confirmText: '放弃修改',
          danger: true,
        });
        if (!ok) break;
        try {
          await api('/api/git/discard', { method: 'POST', body: JSON.stringify({ paths: [rel], repo: effectiveRepo }) });
          await syncOpenTabsWithDisk(node.isDir ? undefined : [rel], true);
          await refreshGit();
          showToast(`已回滚更改: ${rel}`);
        } catch (e: any) {
          showToast(`Git Rollback 失败: ${e?.message || e}`);
        }
        break;
      }
      case 'diff':
        await handleShowGitPathDiff(effectiveRepo, rel, node.isDir);
        break;
      case 'history':
        setGitHistoryFile(rel === '.' ? '' : rel);
        setGitLogSubTab('log');
        setBottomTool('gitlog');
        break;
      case 'blame':
        if (!node.isDir) {
          await openFile(node.path);
          setShowBlame(true);
        }
        break;
      case 'compare-rev':
        setGitCompareRevModal({ open: true, repoRoot: effectiveRepo, targetPath: rel, isDir: node.isDir });
        break;
      case 'compare-branch':
        setCompareBranchPathFilter(rel === '.' ? '' : rel);
        setCompareBranchTarget('');
        setShowBranchCompareModal(true);
        break;
      case 'new-branch': {
        const name = await showPrompt({
          title: '新建分支 · New Branch',
          message: '请输入新分支名称（将基于当前 HEAD 创建并切换）：',
          placeholder: 'feature/my-branch',
          confirmText: '创建并切换',
        });
        if (!name?.trim()) break;
        try {
          const res = await api<any>('/api/git/smart-checkout', {
            method: 'POST',
            body: JSON.stringify({ branch: name.trim(), create: true, smartStash: true }),
          });
          await refreshGit();
          showToast(res?.ok ? `已创建并切换到分支 ${name.trim()}` : (res?.errorMessage || res?.output || '创建分支失败'));
        } catch (e: any) {
          showToast(`创建分支失败: ${e?.message || e}`);
        }
        break;
      }
      case 'branches':
        setGitLogSubTab('branches');
        setBottomTool('gitlog');
        break;
      case 'merge':
        setGitBranchOpModal({ open: true, op: 'merge', repoRoot: effectiveRepo });
        break;
      case 'rebase':
        setGitBranchOpModal({ open: true, op: 'rebase', repoRoot: effectiveRepo });
        break;
      case 'conflicts':
        handleOpenConflictResolver();
        break;
      case 'reset-head': {
        const ok = await showConfirm({
          title: 'Reset HEAD · 重置暂存区',
          message: '将暂存区重置为当前 HEAD（git reset --mixed HEAD），保留工作区文件修改。确定执行吗？',
          confirmText: '确认 Reset',
        });
        if (!ok) break;
        try {
          await api('/api/git/unstage', { method: 'POST', body: JSON.stringify({ paths: ['.'], repo: effectiveRepo }) });
          await refreshGit();
          showToast('已重置暂存区 (Reset HEAD)');
        } catch (e: any) {
          showToast(`Reset HEAD 失败: ${e?.message || e}`);
        }
        break;
      }
      case 'new-tag': {
        const tag = await showPrompt({
          title: '新建标签 · New Tag',
          message: '请输入 Git Tag 名称（创建在当前 HEAD）：',
          placeholder: 'v1.0.0',
          confirmText: '创建 Tag',
        });
        if (!tag?.trim()) break;
        try {
          await api('/api/git/tags', {
            method: 'POST',
            body: JSON.stringify({ op: 'create', name: tag.trim(), repo: effectiveRepo }),
          });
          await refreshGit();
          showToast(`已创建标签 ${tag.trim()}`);
        } catch (e: any) {
          showToast(`创建标签失败: ${e?.message || e}`);
        }
        break;
      }
      case 'stash-save': {
        const msg = await showPrompt({
          title: '暂存更改 · Stash Changes',
          message: '输入 Stash 备注（可留空）：',
          placeholder: 'WIP: save working changes',
          confirmText: 'Stash',
        });
        if (msg === null) break;
        try {
          await flushDirtyTabsForGit();
          await api('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'push', message: msg.trim() }) });
          await syncOpenTabsWithDisk();
          await refreshGit();
          showToast('已将改动保存到 Stash');
        } catch (e: any) {
          showToast(`Stash 失败: ${e?.message || e}`);
        }
        break;
      }
      case 'stash-pop':
        setGitLogSubTab('stash');
        setBottomTool('gitlog');
        break;
      case 'create-patch':
        setGitPatchModal({ open: true, mode: 'create', repoRoot: effectiveRepo, targetPaths: rel === '.' ? [] : [rel] });
        break;
      case 'apply-patch':
        setGitPatchModal({ open: true, mode: 'apply', repoRoot: effectiveRepo, targetPaths: [] });
        break;
      case 'ignore':
        try {
          const res = await api<{ pattern: string; added: boolean }>('/api/git/gitignore', {
            method: 'POST',
            body: JSON.stringify({ path: rel, isDir: node.isDir, repo: effectiveRepo }),
          });
          await refreshGit();
          showToast(res.added ? `已添加到 .gitignore: ${res.pattern}` : `已在 .gitignore 中: ${res.pattern}`);
        } catch (e: any) {
          showToast(`添加 .gitignore 失败: ${e?.message || e}`);
        }
        break;
      case 'fetch':
        runQuickGitOp('fetch', effectiveRepo);
        break;
      case 'pull':
        openGitPullModal(effectiveRepo);
        break;
      case 'push':
        runQuickGitOp('push', effectiveRepo);
        break;
      case 'remotes':
        setGitRemotesModal({ open: true, repoRoot: effectiveRepo });
        break;
      case 'switch-repo':
        if (repoRoot) await selectGitRepo(repoRoot);
        break;
      case 'init':
        await initGitInDir(node.path);
        break;
      case 'clone':
        setShowGitClone(true);
        break;
    }
  };

  const runOneShotAI = async (action: string, prompt: string, attachments: any[], timeoutMs?: number, preferredProviderId?: string): Promise<string> => {
    let targetProviderId = aiProviderId;
    try {
      const list = await api<AIProvider[]>('/api/ai/providers');
      const cur = (list || []).find((p) => p.id === targetProviderId);
      if (!cur || !cur.detected) {
        const pref = preferredProviderId ? (list || []).find((p) => p.id === preferredProviderId && p.detected) : undefined;
        const ready = pref || (list || []).find((p) => p.detected);
        if (ready) targetProviderId = ready.id;
        else throw new Error('尚未配置可用 AI 模型提供商');
      }
    } catch (e: any) {
      if (e?.message?.includes('尚未配置')) throw e;
    }
    const ms = timeoutMs || (action === 'commit-msg' ? 25000 : 180000);
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), ms);
    let out = '';
    try {
      await streamSSE(
        '/api/ai/stream',
        { providerId: targetProviderId, action, prompt, workspace: workspaceRoot, attachments },
        (evt) => {
          if (evt.type === 'chunk') out += evt.data;
          if (evt.type === 'error') throw new Error(evt.data);
        },
        ctrl.signal,
      );
      return out;
    } finally {
      window.clearTimeout(timer);
    }
  };

  const handleVisualPlanApplied = async (res: ApplyPlanResult) => {
    const sep = workspaceRoot.includes('\\') ? '\\' : '/';
    const absPaths = (res.appliedPaths || []).map((rel) =>
      `${workspaceRoot}${sep}${rel.replace(/\//g, sep)}`,
    );
    await reloadModifiedTabs(absPaths);
    // Automatically open the first created/modified file so user immediately sees the code written by AI!
    if (res.createdPaths?.length) {
      await openFile(`${workspaceRoot}${sep}${res.createdPaths[0].replace(/\//g, sep)}`);
    } else if (absPaths.length && (!activeTab || !absPaths.includes(activeTab.path || ''))) {
      await openFile(absPaths[0]);
    }
    if (activeTab?.kind === 'file' && activeTab.path && absPaths.includes(activeTab.path)) {
      runDiagnostics(activeTab.path);
    }
    refreshGit();
    showToast(`✓ AI 已应用 ${res.appliedPaths.length} 个文件（新建 ${res.createdPaths.length} · 修改 ${res.modifiedPaths.length}）`);
  };

  const handleVisualRollback = async (res: RollbackResult) => {
    const sep = workspaceRoot.includes('\\') ? '\\' : '/';
    const restoredAbs = (res.restoredPaths || []).map((rel) => `${workspaceRoot}${sep}${rel.replace(/\//g, sep)}`);
    const removedAbs = new Set((res.removedPaths || []).map((rel) => `${workspaceRoot}${sep}${rel.replace(/\//g, sep)}`));
    await reloadModifiedTabs(restoredAbs);
    if (removedAbs.size > 0) {
      setTabs((prev) => prev.filter((t) => !(t.path && removedAbs.has(t.path))));
    }
    refreshGit();
    showToast(`↩ 已撤销 AI 改动（恢复 ${res.restoredPaths.length} 文件，清理 ${res.removedPaths.length} 新建文件）`);
  };

  const wordAtCursor = (): string => {
    const sel = selectedCode.trim();
    if (sel && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sel)) return sel;
    if (!activeTab || activeTab.kind !== 'file' || !activeTab.content) return '';
    const lines = activeTab.content.split(/\r?\n/);
    const lineText = lines[Math.max(0, (cursor.line || 1) - 1)] || '';
    if (!lineText) return '';
    const idx = Math.max(0, Math.min(lineText.length, (cursor.col || 1) - 1));
    const isIdent = (ch: string) => /[A-Za-z0-9_$]/.test(ch);
    let s = idx;
    if (s >= lineText.length || !isIdent(lineText[s])) {
      if (s > 0 && isIdent(lineText[s - 1])) s -= 1;
      else return '';
    }
    let start = s;
    let end = s;
    while (start > 0 && isIdent(lineText[start - 1])) start--;
    while (end < lineText.length && isIdent(lineText[end])) end++;
    return lineText.slice(start, end);
  };

  const openQuickDefinition = async () => {
    const w = wordAtCursor();
    if (!w) {
      showToast('请将光标置于类、函数或变量名上，再打开 Quick Definition');
      return;
    }
    try {
      const from = activeTab?.kind === 'file' && activeTab.path ? activeTab.path : '';
      const ln = cursor.line || 0;
      let hits = await api<SymbolItem[]>(
        `/api/symbols/definition?word=${encodeURIComponent(w)}&from=${encodeURIComponent(from)}&line=${ln}`,
      );
      if (!hits || hits.length === 0) {
        hits = await api<SymbolItem[]>(
          `/api/symbols/implementations?word=${encodeURIComponent(w)}&from=${encodeURIComponent(from)}&line=${ln}`,
        );
      }
      const sym = hits?.[0];
      if (!sym) {
        showToast(`未找到 "${w}" 的定义`);
        return;
      }
      const fc = await api<any>(`/api/fs/read?path=${encodeURIComponent(sym.path)}`);
      const allLines = String(fc?.content || '').split(/\r?\n/);
      const startLn = Math.max(1, sym.line - 3);
      const endLn = Math.min(allLines.length, sym.line + 20);
      const width = String(endLn).length;
      const snippet = allLines
        .slice(startLn - 1, endLn)
        .map((txt, i) => {
          const n = startLn + i;
          const mark = n === sym.line ? '▶' : ' ';
          return `${mark} ${String(n).padStart(width, ' ')} │ ${txt}`;
        })
        .join('\n');
      setQuickDefModal({
        open: true,
        symbolName: w,
        filePath: sym.path,
        relPath: sym.relPath || sym.name,
        line: sym.line,
        column: sym.column,
        snippet,
      });
    } catch (e: any) {
      showToast(`Quick Definition 失败: ${e?.message || e}`);
    }
  };

  const goToTestOrSubject = async () => {
    if (!activeTab || activeTab.kind !== 'file' || !activeTab.title) {
      openEverywhere('files');
      return;
    }
    const dot = activeTab.title.lastIndexOf('.');
    const stem = dot > 0 ? activeTab.title.slice(0, dot) : activeTab.title;
    const isTest = /(Test|Tests|Spec|_test|\.test|\.spec)$/i.test(stem) || /^test_/i.test(stem);
    const base = stem
      .replace(/^test_/i, '')
      .replace(/(Tests|Test|Spec|_test|\.test|\.spec)$/i, '');
    if (!base) {
      openEverywhere('files');
      return;
    }
    try {
      const items = await api<any[]>(`/api/search/everywhere?q=${encodeURIComponent(base)}&scope=files`);
      const candidates = (items || []).filter((it) => it.path && it.path !== activeTab.path);
      const match = candidates.find((it) => {
        const nm = String(it.name || '');
        const nmTest = /(Test|Tests|Spec|_test|\.test|\.spec)\./i.test(nm) || /^test_/i.test(nm);
        return isTest ? !nmTest : nmTest;
      }) || candidates[0];
      if (match?.path) {
        await openFile(match.path);
        return;
      }
    } catch {}
    showToast(`未找到 ${stem} 对应的${isTest ? '被测源码' : '测试文件'}，已打开文件跳转`);
    openEverywhere('files');
  };

  const runCurrentActiveFile = () => {
    if (!activeTab || activeTab.kind !== 'file' || !activeTab.path) {
      runSelectedTarget();
      return;
    }
    const p = activeTab.path;
    if (p.endsWith('.py')) {
      runCommand(`Python · ${activeTab.title}`, activePython || 'python3', [p]);
    } else if (p.endsWith('.go')) {
      runCommand(`Go · ${activeTab.title}`, 'go', ['run', p]);
    } else if (p.endsWith('.js') || p.endsWith('.mjs') || p.endsWith('.cjs')) {
      runCommand(`Node · ${activeTab.title}`, 'node', [p]);
    } else if (p.endsWith('.ts')) {
      runCommand(`TSX · ${activeTab.title}`, 'npx', ['tsx', p]);
    } else if (p.endsWith('.sh')) {
      runCommand(`Shell · ${activeTab.title}`, 'bash', [p]);
    } else if (p.endsWith('.sql')) {
      executeSQLFromEditor(selectedCode.trim() || activeTab.content || '');
    } else if (p.endsWith('.http') || p.endsWith('.rest')) {
      sendActiveHttpFile();
    } else if (activeTab.title === 'pom.xml') {
      runCommand('Maven · compile', 'mvn', ['-f', p, 'compile', ...(skipTests ? ['-DskipTests'] : [])]);
    } else {
      runSelectedTarget();
    }
  };

  const handleAction = (id: string) => {
    switch (id) {
      case 'inline-ai-edit':
        if (activeTab?.kind === 'file' && !activeTab.isBinary) {
          setInlineAiSignal((n) => n + 1);
        } else {
          setRightTool('ai');
          showToast(`请先打开一个代码文件，再按 ${fmtShortcut('⌘I')} 使用内联可视化改写`);
        }
        break;
      case 'git-clone':
        setShowGitClone(true);
        break;
      case 'git-fetch':
        if (gitStatus?.isRepo) runQuickGitOp('fetch');
        else showToast('当前目录尚未初始化或打开 Git 仓库');
        break;
      case 'git-pull':
        if (gitStatus?.isRepo) openGitPullModal();
        else setShowGitClone(true);
        break;
      case 'git-push':
        if (gitStatus?.isRepo) runQuickGitOp('push');
        else showToast('当前目录尚未初始化或打开 Git 仓库');
        break;
      case 'git-new-branch':
        handleGitTreeAction('new-branch', {
          node: { path: workspaceRoot, relPath: '.', name: '', isDir: true },
          repoRoot: gitStatus?.activeRepo || gitStatus?.root || '',
          repoRelPath: '.',
        });
        break;
      case 'git-compare-branch':
        setCompareBranchPathFilter('');
        setCompareBranchTarget('');
        setShowBranchCompareModal(true);
        break;
      case 'git-merge':
        setGitBranchOpModal({ open: true, op: 'merge', repoRoot: gitStatus?.activeRepo || gitStatus?.root || '' });
        break;
      case 'git-rebase':
        setGitBranchOpModal({ open: true, op: 'rebase', repoRoot: gitStatus?.activeRepo || gitStatus?.root || '' });
        break;
      case 'git-stash-save':
        handleGitTreeAction('stash-save', {
          node: { path: workspaceRoot, relPath: '.', name: '', isDir: true },
          repoRoot: gitStatus?.activeRepo || gitStatus?.root || '',
          repoRelPath: '.',
        });
        break;
      case 'git-patch':
        setGitPatchModal({ open: true, mode: 'create', repoRoot: gitStatus?.activeRepo || gitStatus?.root || '', targetPaths: [] });
        break;
      case 'git-current-diff':
        if (activeTab?.kind === 'file' && activeTab.relPath) handleOpenGitDiff(activeTab.relPath, false);
        else handleShowGitPathDiff(gitStatus?.activeRepo || gitStatus?.root || '', '.', true);
        break;
      case 'git-current-history':
        setGitHistoryFile(activeTab?.kind === 'file' && activeTab.relPath ? activeTab.relPath : '');
        setGitLogSubTab('log');
        setBottomTool('gitlog');
        break;
      case 'git-compare-rev':
        setGitCompareRevModal({
          open: true,
          repoRoot: gitStatus?.activeRepo || gitStatus?.root || '',
          targetPath: activeTab?.kind === 'file' && activeTab.relPath ? activeTab.relPath : '.',
          isDir: !(activeTab?.kind === 'file' && activeTab.relPath),
        });
        break;
      case 'git-remotes':
        setGitRemotesModal({ open: true, repoRoot: gitStatus?.activeRepo || gitStatus?.root || '' });
        break;
      case 'toggle-git-stash':
        setGitLogSubTab('stash');
        setBottomTool('gitlog');
        break;
      case 'new-file':
        setLeftTool('project');
        setNewItemSignal({ nonce: Date.now(), isDir: false });
        break;
      case 'new-folder':
        setLeftTool('project');
        setNewItemSignal({ nonce: Date.now(), isDir: true });
        break;
      case 'open-folder': openWorkspaceFolder(); break;
      case 'reload-idea': reloadIdeaProject(); break;
      case 'new-scratch-sql': createScratch('sql'); break;
      case 'new-scratch-http': createScratch('http'); break;
      case 'new-scratch-py': createScratch('py'); break;
      case 'format-file': formatActiveFile(); break;
      case 'compare-clipboard': compareActiveWithClipboard(); break;
      case 'goto-line': goToLinePrompt(); break;
      case 'local-history':
        if (activeTab?.kind === 'file' && activeTab.path) setShowHistory(true);
        else showToast('请先打开一个文件以查看本地修改历史');
        break;
      case 'trim-memory':
        trimAllMemory();
        break;
      case 'cycle-theme':
        cycleTheme();
        break;
      case 'font-increase':
        setFontSize((f) => Math.min(28, f + 1));
        break;
      case 'font-decrease':
        setFontSize((f) => Math.max(10, f - 1));
        break;
      case 'font-reset':
        setFontSize(13);
        break;
      case 'db-autodiscover':
        openSingletonTab('database', 'Database');
        api<any[]>('/api/db/autodiscover?save=true', { method: 'POST' })
          .then((list) => {
            refreshDefaultDB();
            showToast(list?.length ? `Discovered ${list.length} project datasource(s)` : 'No project datasources found');
          })
          .catch(() => {});
        break;
      case 'show-ports':
        setBottomTool('ports');
        loadPorts();
        break;
      case 'toggle-project': setLeftTool((c) => (c === 'project' ? null : 'project')); break;
      case 'toggle-compare': openSingletonTab('compare', 'Beyond Compare'); break;
      case 'toggle-db': openSingletonTab('database', 'Database'); break;
      case 'toggle-web-preview': openSingletonTab('webpreview', 'Web Preview'); break;
      case 'toggle-file-preview': {
        if (activeTab?.kind === 'file') {
          const cap = detectPreviewFlavor(activeTab.path, activeTab.language, activeTab.isBinary);
          if (cap) {
            const cur = activeTab.previewMode || cap.defaultMode;
            const next: FilePreviewMode = cur === 'editor' ? 'split' : cur === 'split' ? 'preview' : 'editor';
            setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, previewMode: next } : t)));
            break;
          }
        }
        openSingletonTab('webpreview', 'Web Preview');
        break;
      }
      case 'toggle-git': setLeftTool('git'); break;
      case 'view-toggle-git': setLeftTool((c) => (c === 'git' ? null : 'git')); break;
      case 'toggle-git-log': setGitLogSubTab('log'); setBottomTool('gitlog'); break;
      case 'toggle-problems': setBottomTool((c) => (c === 'problems' ? null : 'problems')); break;
      case 'toggle-todo':
        setBottomTool((c) => {
          const next = c === 'todo' ? null : 'todo';
          if (next === 'todo') scanTodos();
          return next;
        });
        break;
      case 'toggle-run-tool': setBottomTool((c) => (c === 'run' ? null : 'run')); break;
      case 'toggle-word-wrap': {
        const nextWrap = (appState?.wordWrap || 'off') === 'on' ? 'off' : 'on';
        updateHighlightConfig({ wordWrap: nextWrap });
        break;
      }
      case 'toggle-minimap': {
        updateHighlightConfig({ minimap: !appState?.minimap });
        break;
      }
      case 'hide-all-tool-windows': {
        if (leftTool || rightTool || bottomTool) {
          savedLayoutRef.current = { left: leftTool, right: rightTool, bottom: bottomTool };
          setLeftTool(null);
          setRightTool(null);
          setBottomTool(null);
        } else {
          const prev = savedLayoutRef.current;
          setLeftTool(prev.left || 'project');
          setRightTool(prev.right || 'ai');
          setBottomTool(prev.bottom);
        }
        break;
      }
      case 'toggle-zen-mode': {
        if (leftTool || rightTool || bottomTool) {
          savedLayoutRef.current = { left: leftTool, right: rightTool, bottom: bottomTool };
          setLeftTool(null);
          setRightTool(null);
          setBottomTool(null);
          showToast('已进入无干扰沉浸模式 (再次触发可恢复布局)');
        } else {
          const prev = savedLayoutRef.current;
          setLeftTool(prev.left || 'project');
          setRightTool(prev.right || 'ai');
          setBottomTool(prev.bottom);
          showToast('已退出无干扰沉浸模式');
        }
        break;
      }
      case 'toggle-fullscreen':
        if (window.jetlite?.windowControl) {
          window.jetlite.windowControl('fullscreen');
        } else if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen?.().catch(() => {});
        }
        break;
      case 'switcher-popup': setShowSwitcher(true); break;
      case 'vcs-popup': setShowVcsPopup(true); break;
      case 'resolve-conflicts': handleOpenConflictResolver(); break;
      case 'file-structure': setShowFileStructure(true); break;
      case 'goto-class': openEverywhere('classes'); break;
      case 'goto-symbol': openEverywhere('symbols'); break;
      case 'goto-test': goToTestOrSubject(); break;
      case 'nav-back': navigateBack(); break;
      case 'nav-forward': navigateForward(); break;
      case 'goto-declaration': {
        const w = wordAtCursor();
        if (w) handleGoToDefinition(w, cursor.line, cursor.col, activeTab?.content);
        else showToast('请先将光标置于符号上');
        break;
      }
      case 'goto-implementation': {
        const w = wordAtCursor();
        if (w) handleGoToImplementation(w, cursor.line, cursor.col, activeTab?.content);
        else showToast('请先将光标置于接口或类名上');
        break;
      }
      case 'find-usages': {
        const w = wordAtCursor();
        if (w) findUsagesForWord(w);
        else showToast('请先将光标置于符号上');
        break;
      }
      case 'quick-definition': openQuickDefinition(); break;
      case 'next-error': handleNextDiagnostic(false); break;
      case 'prev-error': handleNextDiagnostic(true); break;
      case 'toggle-bookmark': {
        if (activeTab?.kind === 'file' && activeTab.path) {
          const ln = cursor.line || 1;
          api<BookmarkItem[]>('/api/bookmarks', {
            method: 'POST',
            body: JSON.stringify({ path: activeTab.path, line: ln, label: `${activeTab.title} (L${ln})` }),
          })
            .then((list) => {
              setBookmarks(list || []);
              showToast(`Toggled Bookmark ${activeTab.title}:${ln}`);
            })
            .catch(() => {});
        }
        break;
      }
      case 'last-edit-location': jumpToLastEdit(); break;
      case 'locate-in-tree':
        setLeftTool('project');
        setLocateTreeSignal((n) => n + 1);
        break;
      case 'toggle-structure': setLeftTool('structure'); break;
      case 'toggle-bookmarks': setLeftTool('bookmarks'); break;
      case 'toggle-scratches': setLeftTool('scratches'); loadScratches(); break;
      case 'toggle-ai': setRightTool((c) => (c === 'ai' ? null : 'ai')); break;
      case 'toggle-maven': setRightTool('toolchain'); break;
      case 'toggle-terminal': setBottomTool((c) => (c === 'terminal' ? null : 'terminal')); break;
      case 'toggle-pyconsole': setBottomTool((c) => (c === 'pyconsole' ? null : 'pyconsole')); break;
      case 'toggle-tests': setBottomTool((c) => (c === 'tests' ? null : 'tests')); break;
      case 'edit-undo': dispatchEditorCmd('undo'); break;
      case 'edit-redo': dispatchEditorCmd('redo'); break;
      case 'edit-cut': dispatchEditorCmd('cut'); break;
      case 'edit-copy': dispatchEditorCmd('copy'); break;
      case 'edit-paste': dispatchEditorCmd('paste'); break;
      case 'edit-select-all': dispatchEditorCmd('select-all'); break;
      case 'edit-find':
      case 'editor-find':
        dispatchEditorCmd('find');
        break;
      case 'edit-replace':
      case 'editor-replace':
        dispatchEditorCmd('replace');
        break;
      case 'edit-duplicate-line': dispatchEditorCmd('duplicate-line'); break;
      case 'edit-delete-line': dispatchEditorCmd('delete-line'); break;
      case 'edit-toggle-case': dispatchEditorCmd('toggle-case'); break;
      case 'edit-join-lines': dispatchEditorCmd('join-lines'); break;
      case 'editor-column-selection': dispatchEditorCmd('column-selection'); break;
      case 'code-generate': dispatchEditorCmd('generate'); break;
      case 'code-surround-with': dispatchEditorCmd('surround-with'); break;
      case 'code-quick-fixes': dispatchEditorCmd('quick-fixes'); break;
      case 'code-comment-line': dispatchEditorCmd('comment-line'); break;
      case 'code-comment-block': dispatchEditorCmd('comment-block'); break;
      case 'code-move-line-up': dispatchEditorCmd('move-line-up'); break;
      case 'code-move-line-down': dispatchEditorCmd('move-line-down'); break;
      case 'code-expand-all': dispatchEditorCmd('expand-all'); break;
      case 'code-collapse-all': dispatchEditorCmd('collapse-all'); break;
      case 'refactor-this': setShowRefactorThis(true); break;
      case 'extract-variable': dispatchEditorCmd('extract-variable'); break;
      case 'extract-method': dispatchEditorCmd('extract-method'); break;
      case 'optimize-imports': handleOptimizeActiveImports(); break;
      case 'activate-joycode': handleActivateJoyCode(); break;
      case 'global-search':
        setGrepScope({ glob: '', replace: false, nonce: Date.now() });
        setLeftTool('search');
        break;
      case 'replace-in-files':
      case 'global-replace':
        setGrepScope({ glob: '', replace: true, nonce: Date.now() });
        setLeftTool('search');
        break;
      case 'toggle-split':
        if (splitTabId) setSplitTabId('');
        else if (activeTab?.kind === 'file') setSplitTabId(activeTab.id);
        break;
      case 'toggle-blame': setShowBlame((v) => !v); break;
      case 'new-project': setShowNewProject(true); break;
      case 'open-settings': setSettingsSection(undefined); setShowSettings(true); break;
      case 'open-highlight-settings': setSettingsSection('color-scheme'); setShowSettings(true); break;
      case 'open-project-structure': setSettingsSection('project-structure'); setShowSettings(true); break;
      case 'open-plugins-settings': setSettingsSection('plugins'); setShowSettings(true); break;
      case 'open-keymap-settings': setSettingsSection('keymap'); setShowSettings(true); break;
      case 'open-maven-settings': setSettingsSection('maven'); setShowSettings(true); break;
      case 'rename-symbol': {
        setRenameTarget(wordAtCursor() || '');
        break;
      }
      case 'run-selected':
        if (quickRunTargets.length === 0) setRunConfigModal({ open: true, createNew: true });
        else runSelectedTarget();
        break;
      case 'run-current-file':
        runCurrentActiveFile();
        break;
      case 'stop-run':
        if (runLog.running) {
          runAbortRef.current?.abort();
          if (runLog.taskId) {
            api(`/api/run/stop?taskId=${encodeURIComponent(runLog.taskId)}`, { method: 'POST' }).catch(() => {});
          }
          showToast('已停止当前运行进程');
        } else {
          showToast('当前没有正在运行的任务');
        }
        break;
      case 'run-all-tests':
        setBottomTool('tests');
        setTestRunnerPending({ nonce: Date.now() });
        break;
      case 'build-project':
      case 'rebuild-project':
        if (workspaceRoot) triggerProjectCompile(undefined, false);
        else showToast('请先打开本地工程再执行编译');
        break;
      case 'edit-run-configs': setRunConfigModal({ open: true, createNew: false }); break;
      case 'add-run-config': setRunConfigModal({ open: true, createNew: true }); break;
      case 'open-migrate': openMigrate('auto'); break;
      case 'open-marketplace': openMigrate('marketplace'); break;
      case 'open-doctor':
        setPluginsTab('doctor');
        setLeftTool('plugins');
        break;
      case 'open-http-client':
        setPluginsTab('http');
        setLeftTool('plugins');
        break;
      case 'open-feature-hub':
        setShowFeatureMatrix(true);
        break;
      case 'check-updates':
        setShowUpdateModal(true);
        break;
      case 'open-about':
      case 'about-masterbrain':
        setShowAboutModal(true);
        break;
      case 'ai-explain':
      case 'ai-review':
      case 'ai-unit-tests':
      case 'ai-refactor': {
        setRightTool('ai');
        const labelMap: Record<string, string> = {
          'ai-explain': '请详细解释以下代码的核心职责与执行流程。',
          'ai-review': '请对以下代码进行严格的代码审查，指出潜在风险与改进建议。',
          'ai-unit-tests': '请为以下代码编写高覆盖率单元测试。',
          'ai-refactor': '请对以下代码提供更优雅、高性能的重构方案。',
        };
        const code = selectedCode.trim() || (activeTab?.kind === 'file' ? (activeTab.content || '').slice(0, 50000) : '');
        setPendingAI({
          action: id.replace(/^ai-/, ''),
          prompt: labelMap[id] || id,
          attachments: code && activeTab?.kind === 'file'
            ? [{ kind: selectedCode.trim() ? 'selection' : 'file', title: activeTab.relPath || activeTab.title, path: activeTab.path, content: code }]
            : [],
        });
        break;
      }
      case 'ai-generate-commit':
        setLeftTool('git');
        showToast('已打开 Git Commit 面板，点击 ✨ AI 即可生成规范提交信息');
        break;
      case 'open-download-portal': {
        const portal = updateStatus?.portalUrl || 'https://evergreen-8b.vercel.app/masterbrain';
        if (window.jetlite?.openExternal) window.jetlite.openExternal(portal);
        else api('/api/system/open-url', { method: 'POST', body: JSON.stringify({ url: portal }) }).catch(() => {});
        break;
      }
      case 'close-project':
        api('/api/workspace/close', { method: 'POST' })
          .then(async () => {
            setTabs([]);
            setActiveTabId('');
            setSplitTabId('');
            setProjectModel(null);
            setCompileStatus(null);
            await refreshWorkspace();
            await refreshGit();
            showToast('已关闭当前工程（历史配置与最近工程均已安全保存）');
          })
          .catch(() => {});
        break;
      case 'command-palette': openEverywhere('actions'); break;
      case 'quick-open-file': openEverywhere('files'); break;
      case 'search-everywhere': openEverywhere('all'); break;
      case 'recent-files': setShowRecentFiles(true); break;
      case 'save-file': saveTab(); break;
      case 'save-all': saveAllTabs(); break;
      case 'reload-from-disk':
        syncOpenTabsWithDisk(undefined, true).then(() => {
          refreshGit();
          showToast('✓ 已从磁盘重新同步所有打开的文件');
        });
        break;
      case 'close-tab': if (activeTabId) closeTab(activeTabId); break;
      case 'close-all-tabs': closeAllTabs(); break;
      case 'close-other-tabs': if (activeTabId) closeOtherTabs(activeTabId); break;
      case 'reopen-closed-tab': reopenClosedTab(); break;
    }
  };

  // Authentic Multi-IDE Global Keyboard Shortcuts (IntelliJ + PyCharm + WebStorm + VS Code + Eclipse)
  // Bound ONCE on mount via latest-handler refs so typing/cursor moves never unbind/rebind window listeners!
  const lastShiftRef = useRef(0);
  const handleActionRef = useRef(handleAction);
  handleActionRef.current = handleAction;
  const openWorkspaceOrFileRef = useRef<(targetPath: string) => void>(() => {});
  openWorkspaceOrFileRef.current = async (targetPath: string) => {
    const clean = (targetPath || '').trim();
    if (!clean) return;
    try {
      const fc = await api<any>(`/api/fs/read?path=${encodeURIComponent(clean)}`);
      if (fc && typeof fc.path === 'string') {
        await openFile(fc.path);
        return;
      }
    } catch {}
    await openWorkspaceFolder(clean);
  };

  const globalKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  globalKeyDownRef.current = (e: KeyboardEvent) => {
    const isMac = isMacPlatform();
    const targetEl = e.target as HTMLElement | null;
    const inTerminal = Boolean(targetEl?.closest?.('.xterm, [data-testid="terminal-xterm-host"]'));
    const inPlainInput = Boolean(
      targetEl &&
        !targetEl.closest?.('.monaco-editor') &&
        (targetEl.tagName === 'INPUT' || targetEl.tagName === 'TEXTAREA' || targetEl.isContentEditable)
    );
    if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (tabCtxMenu) { e.preventDefault(); setTabCtxMenu(null); return; }
      if (breadcrumbCtxMenu) { e.preventDefault(); setBreadcrumbCtxMenu(null); return; }
      if (runConsoleCtxMenu) { e.preventDefault(); setRunConsoleCtxMenu(null); return; }
      if (problemsCtxMenu) { e.preventDefault(); setProblemsCtxMenu(null); return; }
      if (statusPopover) { e.preventDefault(); setStatusPopover(null); return; }
      if (showPyInterpreterPopover) { e.preventDefault(); setShowPyInterpreterPopover(false); return; }
      if (openPopover) { e.preventDefault(); setOpenPopover(null); return; }
      if (showAboutModal) { e.preventDefault(); setShowAboutModal(false); return; }
      if (quickDefModal.open) { e.preventDefault(); setQuickDefModal((p) => ({ ...p, open: false })); return; }
      if (showRefactorThis) { e.preventDefault(); setShowRefactorThis(false); return; }
      if (showSwitcher) { e.preventDefault(); setShowSwitcher(false); return; }
      if (showUpdateModal) { e.preventDefault(); setShowUpdateModal(false); return; }
      if (showFeatureMatrix) { e.preventDefault(); setShowFeatureMatrix(false); return; }
      if (visualAiReview.open) { e.preventDefault(); setVisualAiReview((p) => ({ ...p, open: false })); return; }
      if (gitPullModal.open) { e.preventDefault(); setGitPullModal((p) => ({ ...p, open: false })); return; }
      if (gitBranchOpModal.open) { e.preventDefault(); setGitBranchOpModal((p) => ({ ...p, open: false })); return; }
      if (gitPatchModal.open) { e.preventDefault(); setGitPatchModal((p) => ({ ...p, open: false })); return; }
      if (gitCompareRevModal.open) { e.preventDefault(); setGitCompareRevModal((p) => ({ ...p, open: false })); return; }
      if (gitRemotesModal.open) { e.preventDefault(); setGitRemotesModal((p) => ({ ...p, open: false })); return; }
      if (compareBranchTarget || showBranchCompareModal) { e.preventDefault(); setCompareBranchTarget(''); setShowBranchCompareModal(false); setCompareBranchPathFilter(''); return; }
      if (conflictModal.open) { e.preventDefault(); setConflictModal({ open: false }); return; }
      if (showMigrate) { e.preventDefault(); setShowMigrate(false); return; }
      if (showHistory) { e.preventDefault(); setShowHistory(false); return; }
      if (runConfigModal.open) { e.preventDefault(); setRunConfigModal({ open: false }); return; }
      if (showSettings) { e.preventDefault(); setShowSettings(false); return; }
      if (showGitClone) { e.preventDefault(); setShowGitClone(false); return; }
      if (showNewProject) { e.preventDefault(); setShowNewProject(false); return; }
      if (showVcsPopup) { e.preventDefault(); setShowVcsPopup(false); return; }
      if (symbolPicker.open) { e.preventDefault(); setSymbolPicker((p) => ({ ...p, open: false })); return; }
      if (showFileStructure) { e.preventDefault(); setShowFileStructure(false); return; }
      if (renameTarget !== null) { e.preventDefault(); setRenameTarget(null); return; }
      if (showRecentFiles) { e.preventDefault(); setShowRecentFiles(false); return; }
      if (showEverywhere) { e.preventDefault(); setShowEverywhere(false); return; }
    }
    if (e.key === 'Shift' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat) {
      const now = Date.now();
      if (now - lastShiftRef.current < 360) {
        e.preventDefault();
        openEverywhere('all');
        lastShiftRef.current = 0;
      } else {
        lastShiftRef.current = now;
      }
      return;
    }

    // JetBrains Switcher: Ctrl+Tab (when Switcher isn't already open — Switcher handles cycling internally when open)
    if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab' && !showSwitcher && !inTerminal) {
      e.preventDefault();
      setShowSwitcher(true);
      return;
    }

    // Authentic platform primary modifier: Cmd on macOS (never hijacking Ctrl+E/K/W/T/L!), Ctrl on Windows/Linux
    const mod = isMac ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey || e.metaKey);
    const k = e.key.toLowerCase();

    // IntelliJ Hide All Tool Windows: Shift+Cmd+F12 / Ctrl+Shift+F12
    if (mod && e.shiftKey && !e.altKey && e.key === 'F12') {
      e.preventDefault();
      handleAction('hide-all-tool-windows');
      return;
    }

    // IntelliJ Quick Definition: Alt+Space (macOS Option+Space)
    if (!mod && e.altKey && !e.shiftKey && e.code === 'Space' && !inTerminal && !inPlainInput) {
      e.preventDefault();
      openQuickDefinition();
      return;
    }

    // IntelliJ Refactor This: Ctrl+T (macOS, outside terminal/inputs) or Ctrl+Alt+Shift+T (Windows/Linux)
    if (((!inTerminal && !inPlainInput) && isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && k === 't') || (e.ctrlKey && e.altKey && e.shiftKey && k === 't')) {
      e.preventDefault();
      setShowRefactorThis(true);
      return;
    }

    // IntelliJ Run Selected: Ctrl+R (macOS, outside terminal/inputs so bash/zsh reverse-i-search works!) or Shift+F10 (Windows/Linux)
    if (((!inTerminal && !inPlainInput) && isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && k === 'r') || (!mod && !e.altKey && e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      handleAction('run-selected');
      return;
    }

    // IntelliJ Run Current File: Ctrl+Shift+R (macOS, outside terminal/inputs) or Ctrl+Shift+F10 (Windows/Linux)
    if (((!inTerminal && !inPlainInput) && isMac && e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey && k === 'r') || (mod && !e.altKey && e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      runCurrentActiveFile();
      return;
    }

    // IntelliJ Stop Active Process: Cmd+F2 / Ctrl+F2
    if (mod && !e.shiftKey && !e.altKey && e.key === 'F2') {
      e.preventDefault();
      handleAction('stop-run');
      return;
    }

    // IntelliJ Terminal: Alt+F12
    if (!mod && e.altKey && !e.shiftKey && e.key === 'F12') {
      e.preventDefault();
      setBottomTool((c) => (c === 'terminal' ? null : 'terminal'));
      return;
    }

    // IntelliJ Reload All from Disk: Cmd+Alt+Y / Ctrl+Alt+Y
    if (mod && e.altKey && !e.shiftKey && k === 'y') {
      e.preventDefault();
      handleAction('reload-from-disk');
      return;
    }

    // IntelliJ Save All: Cmd+Alt+S (macOS) or Ctrl+S when no focus in Monaco
    if (isMac && e.metaKey && e.altKey && !e.shiftKey && k === 's') {
      e.preventDefault();
      saveAllTabs();
      return;
    }

    // IntelliJ Build Project: Cmd+F9 / Ctrl+F9
    if (mod && !e.shiftKey && !e.altKey && e.key === 'F9') {
      e.preventDefault();
      if (workspaceRoot) triggerProjectCompile(undefined, false);
      return;
    }

    // IntelliJ Settings: Ctrl+Alt+S (Windows/Linux/Mac)
    if (e.ctrlKey && e.altKey && !e.shiftKey && k === 's') {
      e.preventDefault();
      setSettingsSection(undefined);
      setShowSettings(true);
      return;
    }

    // Toggle AI Hub: Cmd+Shift+I / Ctrl+Shift+I
    if (mod && e.shiftKey && !e.altKey && k === 'i') {
      e.preventDefault();
      setRightTool((c) => (c === 'ai' ? null : 'ai'));
      return;
    }

    // Quick New File: Cmd+Alt+N / Ctrl+Alt+N
    if (mod && e.altKey && !e.shiftKey && k === 'n') {
      e.preventDefault();
      setLeftTool('project');
      setNewItemSignal({ nonce: Date.now(), isDir: false });
      return;
    }

    // IntelliJ VCS Operations Quick Popup: Ctrl+V (on macOS outside terminal/inputs) or Alt+` (all OS)
    if (((!inTerminal && !inPlainInput) && isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && k === 'v') || (!mod && e.altKey && !e.shiftKey && (e.key === '`' || e.code === 'Backquote'))) {
      e.preventDefault();
      setShowVcsPopup(true);
      return;
    }

    // IntelliJ File Structure Popup: Cmd+F12 / Ctrl+F12
    if (mod && !e.shiftKey && !e.altKey && e.key === 'F12') {
      e.preventDefault();
      setShowFileStructure(true);
      return;
    }

    // IntelliJ Last Edit Location: Cmd+Shift+Backspace / Ctrl+Shift+Backspace
    if (mod && e.shiftKey && !e.altKey && e.key === 'Backspace') {
      e.preventDefault();
      jumpToLastEdit();
      return;
    }

    // IntelliJ Select Opened File in Project Tree: Alt+F1
    if (!mod && e.altKey && !e.shiftKey && e.key === 'F1') {
      e.preventDefault();
      setLeftTool('project');
      setLocateTreeSignal((n) => n + 1);
      return;
    }

    if (mod && e.shiftKey && !e.altKey && k === 'a') { e.preventDefault(); openEverywhere('actions'); }
    else if (mod && e.altKey && !e.shiftKey && k === 'o') { e.preventDefault(); openEverywhere('symbols'); }
    else if (mod && e.shiftKey && !e.altKey && k === 'o') { e.preventDefault(); openEverywhere('files'); }
    else if (mod && !e.shiftKey && !e.altKey && k === 'o') {
      e.preventDefault();
      if (!workspaceRoot) openWorkspaceFolder();
      else if (keymap === 'intellij-mac' || keymap === 'intellij-win') openEverywhere('classes');
      else openWorkspaceFolder();
    }
    else if (mod && e.altKey && e.shiftKey && k === 'n') { e.preventDefault(); openEverywhere('symbols'); }
    else if (mod && !e.shiftKey && !e.altKey && k === 'n' && keymap === 'intellij-win') {
      e.preventDefault(); openEverywhere('classes');
    }
    else if (mod && e.shiftKey && !e.altKey && k === 'n') {
      e.preventDefault();
      if (keymap === 'intellij-win') openEverywhere('files');
      else createScratch('sql');
    }
    else if (mod && e.shiftKey && k === 'p') { e.preventDefault(); openEverywhere('actions'); }
    else if (mod && !e.shiftKey && !e.altKey && k === 'p') { e.preventDefault(); openEverywhere('files'); }
    else if (mod && e.shiftKey && k === 'r') {
      e.preventDefault();
      if (keymap === 'eclipse') openEverywhere('files');
      else handleAction('replace-in-files');
    }
    else if (mod && e.shiftKey && k === 't') {
      e.preventDefault();
      if (keymap === 'eclipse') openEverywhere('symbols');
      else goToTestOrSubject();
    }
    else if (mod && e.shiftKey && k === 'f') {
      e.preventDefault();
      if (keymap === 'eclipse') formatActiveFile();
      else handleAction('global-search');
    }
    else if (mod && e.shiftKey && k === 'k') { e.preventDefault(); runQuickGitOp('push'); }
    else if (mod && e.shiftKey && k === 'w') { e.preventDefault(); closeAllTabs(); }
    else if (mod && !e.shiftKey && k === 'e') { e.preventDefault(); setShowRecentFiles(true); }
    else if (mod && !e.shiftKey && k === 'k') { e.preventDefault(); setLeftTool('git'); }
    else if (mod && !e.shiftKey && k === '0') { e.preventDefault(); setLeftTool((c) => (c === 'git' ? null : 'git')); }
    else if (mod && !e.shiftKey && k === '1') { e.preventDefault(); setLeftTool((c) => (c === 'project' ? null : 'project')); }
    else if (mod && !e.shiftKey && k === 't') { e.preventDefault(); openGitPullModal(); }
    else if (mod && !e.shiftKey && k === 'w') { e.preventDefault(); if (activeTabId) closeTab(activeTabId); }
    else if (mod && e.key === ',') { e.preventDefault(); setSettingsSection(undefined); setShowSettings(true); }
    else if ((mod && e.key === ';') || (e.ctrlKey && e.altKey && e.shiftKey && k === 's')) { e.preventDefault(); setSettingsSection('project-structure'); setShowSettings(true); }
    else if (mod && !e.shiftKey && !e.altKey && k === 'l') { e.preventDefault(); goToLinePrompt(); }
    else if (mod && !e.shiftKey && !e.altKey && k === 'g' && keymap === 'intellij-win') { e.preventDefault(); goToLinePrompt(); }
    else if (e.key === '[' && !e.altKey && !e.shiftKey && ((isMac && e.metaKey) || (keymap === 'intellij-mac' && mod))) { e.preventDefault(); navigateBack(); }
    else if (e.key === ']' && !e.altKey && !e.shiftKey && ((isMac && e.metaKey) || (keymap === 'intellij-mac' && mod))) { e.preventDefault(); navigateForward(); }
    else if (mod && e.altKey && !e.shiftKey && e.key === 'ArrowLeft') { e.preventDefault(); navigateBack(); }
    else if (mod && e.altKey && !e.shiftKey && e.key === 'ArrowRight') { e.preventDefault(); navigateForward(); }
    else if (!isMac && (keymap === 'vscode' || keymap === 'eclipse') && e.altKey && !mod && !e.shiftKey && e.key === 'ArrowLeft') { e.preventDefault(); navigateBack(); }
    else if (!isMac && (keymap === 'vscode' || keymap === 'eclipse') && e.altKey && !mod && !e.shiftKey && e.key === 'ArrowRight') { e.preventDefault(); navigateForward(); }
    else if (mod && e.key === '`') { e.preventDefault(); setBottomTool((c) => (c === 'terminal' ? null : 'terminal')); }
    else if (mod && e.key === '\\') { e.preventDefault(); handleAction('toggle-split'); }
    else if (e.altKey && e.key === '1') { e.preventDefault(); setLeftTool((c) => (c === 'project' ? null : 'project')); }
    else if (e.altKey && e.key === '4') { e.preventDefault(); setRightTool((c) => (c === 'toolchain' ? null : 'toolchain')); }
    else if (e.altKey && e.key === '6') { e.preventDefault(); setBottomTool((c) => (c === 'problems' ? null : 'problems')); }
    else if (e.altKey && e.key === '7') { e.preventDefault(); setLeftTool((c) => (c === 'structure' ? null : 'structure')); }
    else if (e.altKey && e.key === '9') { e.preventDefault(); setBottomTool((c) => (c === 'gitlog' ? null : 'gitlog')); }
  };

  const navMouseRef = useRef({ navigateBack, navigateForward });
  navMouseRef.current = { navigateBack, navigateForward };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => globalKeyDownRef.current(e);
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        navMouseRef.current.navigateBack();
      } else if (e.button === 4) {
        e.preventDefault();
        navMouseRef.current.navigateForward();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  useEffect(() => {
    if (!window.jetlite?.onMenuAction) return;
    return window.jetlite.onMenuAction((act) => handleActionRef.current(act));
  }, []);

  useEffect(() => {
    if (!window.jetlite?.onOpenPath) return;
    return window.jetlite.onOpenPath((targetPath) => openWorkspaceOrFileRef.current(targetPath));
  }, []);

  const startResize = (dir: 'left' | 'right' | 'bottom', e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const initL = leftWidth, initR = rightWidth, initB = bottomHeight;
    let rafId = 0;
    let latestX = startX;
    let latestY = startY;
    setResizingSide(dir);
    document.body.classList.add('is-resizing');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = dir === 'bottom' ? 'row-resize' : 'col-resize';
    const applyFrame = () => {
      rafId = 0;
      if (dir === 'left') setLeftWidth(Math.max(200, Math.min(540, initL + (latestX - startX))));
      if (dir === 'right') setRightWidth(Math.max(260, Math.min(640, initR - (latestX - startX))));
      if (dir === 'bottom') setBottomHeight(Math.max(130, Math.min(540, initB - (latestY - startY))));
    };
    const onMove = (ev: MouseEvent) => {
      latestX = ev.clientX;
      latestY = ev.clientY;
      if (!rafId) rafId = requestAnimationFrame(applyFrame);
    };
    const onUp = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setResizingSide(null);
      document.body.classList.remove('is-resizing');
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const resetPanelSize = (dir: 'left' | 'right' | 'bottom') => {
    if (dir === 'left') setLeftWidth(270);
    else if (dir === 'right') setRightWidth(340);
    else setBottomHeight(250);
    showToast('已重置面板至推荐尺寸');
  };

  const reorderTabs = (fromId: string, toId: string) => {
    if (!fromId || !toId || fromId === toId) return;
    setTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.id === fromId);
      const toIdx = prev.findIndex((t) => t.id === toId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  // Clickable stack-trace lines in Run Output (e.g. src/app.py:42 or Main.java:18)
  const renderRunOutputLine = (line: string, idx: number) => {
    const match = line.match(/([A-Za-z0-9_./\\-]+\.(?:java|kt|py|go|ts|tsx|js|rs|sql)):(\d+)/);
    if (!match) return <div key={idx}>{line || ' '}</div>;
    const [full, relFile, lineStr] = match;
    const pos = line.indexOf(full);
    return (
      <div key={idx}>
        {line.slice(0, pos)}
        <span
          style={{ color: 'var(--accent-text)', textDecoration: 'underline', cursor: 'pointer' }}
          onClick={() => openFile(relFile, Number(lineStr))}
        >
          {full}
        </span>
        {line.slice(pos + full.length)}
      </div>
    );
  };

  const activeFileBookmarks = useMemo(
    () => (activeTab?.kind === 'file' && activeTab.path ? bookmarks.filter((b) => b.path === activeTab.path).map((b) => b.line) : []),
    [bookmarks, activeTab?.path],
  );
  const gitChangedCount = (gitStatus?.workspaceFiles?.length || gitStatus?.files?.length || 0);
  const projectInitials = workspaceName.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'JL';
  const activePyEnv = pythonInfo?.environments?.find((e: any) => e.path === activePython);
  const memPct = Math.min(100, Math.max(5, Math.round(((metrics.coreMB + metrics.electronMB) / 160) * 100)));

  return (
    <div className="ide-shell">
      {/* ==================== THEME-AWARE DARK / LIGHT TOP IDE MENU BAR ==================== */}
      <MenuBar
        workspaceName={workspaceName}
        workspaceRoot={workspaceRoot}
        recentWorkspaces={recentWorkspaces}
        theme={theme}
        updateAvailable={Boolean(updateStatus?.hasUpdate)}
        onAction={handleAction}
        onOpenRecent={(folder) => openWorkspaceFolder(folder)}
      />

      {/* ==================== AUTHENTIC JETBRAINS NEW UI MAIN TOOLBAR ==================== */}
      <div className="ide-topbar">
        {/* Left: Project Widget + Interactive Git Branch Widget + Quick VCS Icons */}
        <div className="topbar-group">
          <button
            className={`jb-widget ${openPopover === 'project' ? 'open' : ''}`}
            onClick={(e) => { e.stopPropagation(); setOpenPopover(openPopover === 'project' ? null : 'project'); }}
            title="Switch Project, Open Folder, or Clone from Git"
          >
            <span className="project-monogram">{projectInitials}</span>
            <span style={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 600 }}>{workspaceName}</span>
            <ChevronDown size={13} color="var(--text-secondary)" />
          </button>

          <div className="toolbar-capsule">
            <button
              className="btn btn-ghost btn-sm"
              data-testid="editor-nav-back-btn"
              style={{ padding: '3px 4px' }}
              disabled={navIdx <= 0}
              onClick={navigateBack}
              title={`后退 Navigate Back (${fmtShortcut('⌘[')} / ${fmtShortcut('⌘⌥←')})`}
            >
              <ArrowLeft size={13} />
            </button>
            <button
              className="btn btn-ghost btn-sm"
              data-testid="editor-nav-forward-btn"
              style={{ padding: '3px 4px' }}
              disabled={navIdx < 0 || navIdx >= navHistory.length - 1}
              onClick={navigateForward}
              title={`前进 Navigate Forward (${fmtShortcut('⌘]')} / ${fmtShortcut('⌘⌥→')})`}
            >
              <ArrowRight size={13} />
            </button>
          </div>

          {gitStatus?.isRepo ? (
            <div className="toolbar-capsule">
              <button
                className={`jb-widget ${openPopover === 'git' ? 'open' : ''}`}
                data-testid="topbar-git-branch-widget"
                onClick={(e) => { e.stopPropagation(); setBranchFilter(''); setOpenPopover(openPopover === 'git' ? null : 'git'); }}
                title="Git Branches, Multi-Repo Switcher, Smart Checkout, Compare, Merge, Pull & Push"
              >
                <GitBranch size={13.5} color={gitStatus.inProgressState ? 'var(--red)' : 'var(--accent-text)'} />
                {gitStatus.repos && (gitStatus.repos.length > 1 || (gitStatus.repos[0] && gitStatus.repos[0].relPath !== '.')) && (
                  <span
                    className="pill mono"
                    style={{ padding: '0 4px', fontSize: 10, maxWidth: 86, overflow: 'hidden', textOverflow: 'ellipsis' }}
                    title={`当前活动 Git 仓库: ${gitStatus.activeRepo || gitStatus.root}（共识别 ${gitStatus.repos.length} 个仓库）`}
                  >
                    {(gitStatus.repos.find((r) => r.root === (gitStatus.activeRepo || gitStatus.root))?.name) || gitStatus.repos[0]?.name}
                    {gitStatus.repos.length > 1 ? ` · ${gitStatus.repos.length}` : ''}
                  </span>
                )}
                <span style={{ maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}>{gitStatus.branch}</span>
                {gitStatus.inProgressState && (
                  <span className="pill pill-red" style={{ padding: '0 5px' }}>
                    {gitStatus.inProgressState}{(gitStatus.conflictCount || 0) > 0 ? ` (${gitStatus.conflictCount})` : ''}
                  </span>
                )}
                {!gitStatus.inProgressState && (gitStatus.ahead > 0 || gitStatus.behind > 0) && (
                  <span className="pill pill-blue" style={{ padding: '0 5px' }}>
                    {gitStatus.ahead > 0 ? `↑${gitStatus.ahead}` : ''}{gitStatus.behind > 0 ? ` ↓${gitStatus.behind}` : ''}
                  </span>
                )}
                <ChevronDown size={11.5} color="var(--text-secondary)" />
              </button>
              <div className="topbar-divider" style={{ height: 14, margin: '0 2px' }} />
              {/* Classic IntelliJ Quick VCS Action Icons right beside Branch Widget */}
              {((gitStatus.conflictCount || 0) > 0 || gitStatus.inProgressState) && (
                <button className="btn btn-danger btn-sm" style={{ padding: '2px 6px', fontSize: 11 }} title="Open 3-Way Merge Conflict Resolver" onClick={() => handleOpenConflictResolver()}>
                  <GitMerge size={12} /> Resolve
                </button>
              )}
              <button className="btn btn-ghost btn-sm" data-testid="topbar-git-pull-btn" style={{ padding: '3px 5px' }} title={`Pull... (${fmtShortcut('⌘T')})`} onClick={() => openGitPullModal()}>
                <Download size={13.5} color="var(--accent-text)" />
              </button>
              <button className="btn btn-ghost btn-sm" style={{ padding: '3px 5px' }} title={`Commit (${fmtShortcut('⌘K')})`} onClick={() => setLeftTool('git')}>
                <Check size={13.5} color="var(--green-bright)" />
              </button>
              <button className="btn btn-ghost btn-sm" style={{ padding: '3px 5px' }} title={`Push (${fmtShortcut('⌘⇧K')})`} onClick={() => runQuickGitOp('push')}>
                <Upload size={13.5} color="var(--green-bright)" />
              </button>
            </div>
          ) : workspaceRoot ? (
            <div className="toolbar-capsule">
              <button
                className="jb-widget"
                data-testid="topbar-git-init-btn"
                onClick={() => setLeftTool('git')}
                title="当前目录未检测到 .git 仓库 — 点击打开 Git 面板进行初始化或重新扫描"
                style={{ color: 'var(--text-muted)', fontSize: 11.5 }}
              >
                <GitBranch size={13} color="var(--text-muted)" />
                <span>Git: 未初始化</span>
              </button>
              <button
                className="btn btn-ghost btn-sm"
                style={{ padding: '3px 5px' }}
                title="重新扫描目录及子目录中的 Git 仓库"
                onClick={() => refreshGit()}
              >
                <RefreshCw size={12} color="var(--text-muted)" />
              </button>
            </div>
          ) : null}
        </div>

        {/* Center: Command Search + 1-Click All-Features Hub */}
        <div className="topbar-group" style={{ gap: 6 }}>
          <button
            className="search-trigger"
            onClick={() => openEverywhere('all')}
            title={`随处搜索 Search Everywhere (${fmtShortcut('⇧⇧')}) · 命令面板 (${fmtShortcut('⌘⇧P')})`}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Search size={13} color="var(--accent-text)" />
              <span>随处搜索 · Search Everywhere</span>
            </span>
            <span className="kbd">{fmtShortcut('⇧⇧')}</span>
          </button>

          <button
            type="button"
            className="cyber-hub-trigger"
            data-testid="topbar-feature-hub-btn"
            onClick={() => setShowFeatureMatrix(true)}
            title="打开 MASTERBRAIN 全景功能矩阵（分类浏览与一键直达全部 30+ 模块）"
          >
            <LayoutGrid size={12.5} />
            <span>功能中心</span>
          </button>
        </div>

        {/* Right: Build Project + Run/Debug Configuration Widget + Unmistakable Update Button + Theme & Settings */}
        <div className="topbar-group" style={{ gap: 6 }}>
          {workspaceRoot && (
            <button
              type="button"
              className="jb-widget"
              data-testid="topbar-build-project-btn"
              disabled={compileStatus?.busy}
              onClick={() => triggerProjectCompile(undefined, false)}
              title={`Build Project 编译工程 (${fmtShortcut('⌘F9')})${compileStatus?.summary ? ` · ${compileStatus.summary}` : ''}`}
              style={{
                padding: '0 7px',
                color: compileStatus?.ok === false ? 'var(--red)' : compileStatus?.ok ? 'var(--green-bright)' : 'var(--text-secondary)',
              }}
            >
              <Hammer size={13} color={compileStatus?.busy ? 'var(--cyan)' : compileStatus?.ok === false ? 'var(--red)' : 'var(--green-bright)'} />
            </button>
          )}
          <div className="run-widget" style={{ position: 'relative' }} title="Run / Debug Configurations">
            {quickRunTargets.length === 0 ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="topbar-add-run-config-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setRunConfigModal({ open: true, createNew: true });
                }}
                style={{
                  height: 24,
                  padding: '0 8px',
                  fontSize: 11.5,
                  color: 'var(--accent-text)',
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                <Plus size={12} /> Add Configuration...
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="topbar-run-config-dropdown"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenPopover(openPopover === 'run' ? null : 'run');
                }}
                style={{
                  height: 24,
                  padding: '0 8px',
                  fontSize: 11.5,
                  fontWeight: 500,
                  maxWidth: 185,
                  gap: 5,
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {(quickRunTargets.find((t) => t.id === selectedRunId) || quickRunTargets[0])?.label}
                </span>
                <ChevronDown size={11.5} color="var(--text-muted)" />
              </button>
            )}

            {runLog.running ? (
              <button
                className="run-action-btn stop"
                title="停止当前运行进程 (Stop)"
                onClick={() => {
                  runAbortRef.current?.abort();
                  api(`/api/run/stop?taskId=${runLog.taskId}`, { method: 'POST' });
                }}
              >
                <Square size={11.5} fill="var(--red)" color="var(--red)" />
              </button>
            ) : (
              <button
                className="run-action-btn"
                title={quickRunTargets.length === 0 ? '点击新建运行配置' : '运行当前配置 (Run)'}
                onClick={() => {
                  if (quickRunTargets.length === 0) {
                    setRunConfigModal({ open: true, createNew: true });
                  } else {
                    runSelectedTarget();
                  }
                }}
              >
                <Play size={12.5} fill="var(--green-bright)" color="var(--green-bright)" />
              </button>
            )}
          </div>

          {/* Unmistakable Dedicated Update Button — refined glass pill with live silent-update status */}
          <button
            type="button"
            data-testid="topbar-update-btn"
            onClick={() => setShowUpdateModal(true)}
            title="打开 MASTERBRAIN 检查更新与静默无感热升级中心（后台自动拉取并校验，重启即生效，100% 保留配置与项目状态）"
            style={{
              height: 28,
              padding: '0 10px',
              borderRadius: 8,
              border: isUpdateReadyToRestart(updateStatus)
                ? '1px solid rgba(82, 211, 148, 0.62)'
                : updateStatus?.hasUpdate && updateStatus.downloadState === 'downloading'
                  ? '1px solid rgba(75, 133, 247, 0.52)'
                  : updateStatus?.hasUpdate
                    ? '1px solid rgba(82, 211, 148, 0.55)'
                    : '1px solid var(--border-strong)',
              background: isUpdateReadyToRestart(updateStatus)
                ? 'linear-gradient(135deg, rgba(56, 184, 120, 0.28), rgba(66, 130, 246, 0.16))'
                : updateStatus?.hasUpdate && updateStatus.downloadState === 'downloading'
                  ? 'linear-gradient(135deg, rgba(59, 124, 246, 0.22), rgba(79, 192, 207, 0.10))'
                  : updateStatus?.hasUpdate
                    ? 'linear-gradient(135deg, rgba(56, 184, 120, 0.24), rgba(66, 130, 246, 0.14))'
                    : 'var(--bg-panel)',
              color: updateStatus?.hasUpdate && updateStatus.downloadState === 'downloading'
                ? 'var(--accent-text)'
                : updateStatus?.hasUpdate
                  ? 'var(--green-bright)'
                  : 'var(--text-primary)',
              fontSize: 11.5,
              fontWeight: updateStatus?.hasUpdate ? 600 : 500,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              boxShadow: isUpdateReadyToRestart(updateStatus)
                ? '0 0 16px rgba(56, 184, 120, 0.28), inset 0 1px 0 rgba(255,255,255,0.12)'
                : updateStatus?.hasUpdate
                  ? '0 0 12px rgba(56, 184, 120, 0.18), inset 0 1px 0 rgba(255,255,255,0.08)'
                  : 'inset 0 1px 0 rgba(255,255,255,0.04)',
              transition: 'border-color 0.14s, background 0.14s, transform 0.1s',
            }}
          >
            {isUpdateReadyToRestart(updateStatus) ? (
              <>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--green-bright)', boxShadow: '0 0 8px var(--green-bright)', animation: 'pulseGlow 1.8s ease-in-out infinite' }} />
                <span>发现新版本 · 重启升级</span>
              </>
            ) : updateStatus?.hasUpdate && updateStatus.downloadState === 'downloading' ? (
              <>
                <DownloadCloud size={12.5} color="var(--accent-text)" />
                <span>发现新版本 · 静默下载 {updateStatus.progressPct || 1}%</span>
              </>
            ) : updateStatus?.hasUpdate ? (
              <>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--green-bright)', boxShadow: '0 0 8px var(--green-bright)', animation: 'pulseGlow 1.8s ease-in-out infinite' }} />
                <span>发现新版本 · 立即更新</span>
              </>
            ) : (
              <>
                <DownloadCloud size={12.5} color="var(--accent-text)" />
                <span>检查更新</span>
              </>
            )}
          </button>

          <div className="toolbar-capsule">
            <button
              className="jb-widget"
              data-testid="topbar-theme-btn"
              onClick={cycleTheme}
              title={`切换外观主题 (当前: ${theme === 'intellij-light' ? 'Polar Cyber-Lab' : theme === 'islands-dark' ? 'Tactical Onyx' : 'Cyber Carbon'})`}
            >
              {theme === 'intellij-light' ? <Sun size={13.5} color="var(--orange)" /> : <Moon size={13.5} color="var(--accent-text)" />}
            </button>
            <button
              className={`jb-widget ${openPopover === 'settings' ? 'open' : ''}`}
              data-testid="topbar-settings-btn"
              onClick={(e) => {
                e.stopPropagation();
                setOpenPopover(openPopover === 'settings' ? null : 'settings');
              }}
              title={`Settings 菜单 (${fmtShortcut('Ctrl+Alt+S')})`}
            >
              <Settings size={13.5} color="var(--text-secondary)" />
            </button>
          </div>
        </div>
      </div>

      {/* ==================== TOPBAR FLOATING POPOVERS (PROJECT, RUN CONFIGS, SETTINGS GEAR & GIT BRANCHES) ==================== */}
      {openPopover === 'settings' && (
        <div
          className="popover"
          data-testid="topbar-settings-menu"
          style={{ top: 73, right: 12, width: 258, padding: 4 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="tree-row"
            data-testid="gear-open-settings"
            style={{ height: 29, padding: '0 9px', justifyContent: 'space-between' }}
            onClick={() => { setOpenPopover(null); setSettingsSection(undefined); setShowSettings(true); }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
              <Settings size={12.5} color="var(--accent-text)" /> Settings...
            </span>
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{fmtShortcut('⌘,')}</span>
          </div>
          <div
            className="tree-row"
            data-testid="gear-open-plugins"
            style={{ height: 29, padding: '0 9px', justifyContent: 'space-between' }}
            onClick={() => { setOpenPopover(null); setSettingsSection('plugins'); setShowSettings(true); }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Puzzle size={12.5} color="var(--cyan)" /> Plugins...
            </span>
          </div>
          <div
            className="tree-row"
            data-testid="gear-open-project-structure"
            style={{ height: 29, padding: '0 9px', justifyContent: 'space-between' }}
            onClick={() => { setOpenPopover(null); setSettingsSection('project-structure'); setShowSettings(true); }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <FolderOpen size={12.5} color="var(--yellow)" /> Project Structure...
            </span>
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{fmtShortcut('⌘;')}</span>
          </div>
          <div
            className="tree-row"
            data-testid="gear-open-keymap"
            style={{ height: 29, padding: '0 9px', justifyContent: 'space-between' }}
            onClick={() => { setOpenPopover(null); setSettingsSection('keymap'); setShowSettings(true); }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Keyboard size={12.5} color="#a78bfa" /> Keymap...
            </span>
          </div>
          <div style={{ height: 1, background: 'var(--border)', margin: '4px 2px' }} />
          <div style={{ padding: '4px 9px 2px', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
            Theme
          </div>
          <div style={{ display: 'flex', gap: 4, padding: '2px 7px 5px' }}>
            {[
              { id: 'darcula', label: 'Darcula' },
              { id: 'islands-dark', label: 'Obsidian' },
              { id: 'intellij-light', label: 'Light' },
            ].map((th) => (
              <button
                key={th.id}
                type="button"
                className={`btn btn-sm ${theme === th.id ? 'btn-primary' : 'btn-ghost'}`}
                style={{ flex: 1, justifyContent: 'center', fontSize: 10.5, height: 23, padding: '0 4px' }}
                onClick={() => {
                  setTheme(th.id);
                  applyThemeToDOM(th.id, importedThemes);
                  api('/api/workspace/state', { method: 'POST', body: JSON.stringify({ activeTheme: th.id }) }).catch(() => {});
                  setOpenPopover(null);
                }}
              >
                {th.label}
              </button>
            ))}
          </div>
          <div style={{ height: 1, background: 'var(--border)', margin: '4px 2px' }} />
          <div
            className="tree-row"
            data-testid="gear-open-maven"
            style={{ height: 29, padding: '0 9px' }}
            onClick={() => { setOpenPopover(null); setSettingsSection('maven'); setShowSettings(true); }}
          >
            <Hammer size={12.5} color="var(--orange)" /> Build Tools › Maven / JDK...
          </div>
          <div
            className="tree-row"
            data-testid="gear-open-python"
            style={{ height: 29, padding: '0 9px' }}
            onClick={() => { setOpenPopover(null); setSettingsSection('python'); setShowSettings(true); }}
          >
            <TermIcon size={12.5} color="var(--cyan)" /> Python Interpreter...
          </div>
          <div
            className="tree-row"
            data-testid="gear-open-migrate"
            style={{ height: 29, padding: '0 9px' }}
            onClick={() => { setOpenPopover(null); openMigrate('auto'); }}
          >
            <Layers size={12.5} color="var(--accent-text)" /> Manage IDE Settings / Import...
          </div>
          <div style={{ height: 1, background: 'var(--border)', margin: '4px 2px' }} />
          <div
            className="tree-row"
            style={{ height: 29, padding: '0 9px' }}
            onClick={() => { setOpenPopover(null); setShowUpdateModal(true); }}
          >
            <Rocket size={12.5} color="var(--green-bright)" /> Check for Updates...
          </div>
          <div
            className="tree-row"
            style={{ height: 29, padding: '0 9px' }}
            onClick={() => { setOpenPopover(null); trimAllMemory(); }}
          >
            <Zap size={12.5} color="var(--green-bright)" /> Trim Memory (&lt;100MB)
          </div>
        </div>
      )}

      {openPopover === 'run' && (
        <div
          className="popover"
          data-testid="run-config-popover"
          style={{ top: 73, right: 135, width: 290 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ padding: '7px 10px', borderBottom: '1px solid var(--border)', fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
            Run / Debug Configurations
          </div>
          <div style={{ maxHeight: 240, overflowY: 'auto', padding: 4 }}>
            {quickRunTargets.map((t) => {
              const sel = t.id === selectedRunId;
              return (
                <div
                  key={t.id}
                  className={`tree-row ${sel ? 'selected' : ''}`}
                  style={{ height: 29, padding: '0 8px', justifyContent: 'space-between' }}
                  onClick={() => {
                    setSelectedRunId(t.id);
                    setOpenPopover(null);
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    <Play size={11} color="var(--green-bright)" />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12 }}>{t.label}</span>
                  </span>
                  {sel && <Check size={12} />}
                </div>
              );
            })}
          </div>
          <div style={{ padding: 5, borderTop: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 2 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ justifyContent: 'flex-start', padding: '5px 8px' }}
              onClick={() => {
                setOpenPopover(null);
                setRunConfigModal({ open: true, createNew: true });
              }}
            >
              <Plus size={12} color="var(--accent-text)" /> 新建运行配置 (+ Add Configuration...)
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ justifyContent: 'flex-start', padding: '5px 8px' }}
              onClick={() => {
                setOpenPopover(null);
                setRunConfigModal({ open: true, createNew: false });
              }}
            >
              <Settings size={12} color="var(--text-secondary)" /> 编辑全部配置 (Edit Configurations...)
            </button>
          </div>
        </div>
      )}

      {openPopover === 'project' && (
        <div className="popover" style={{ top: 73, left: 10, width: 390 }} onClick={(e) => e.stopPropagation()}>
          <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600, fontSize: 12 }}>Projects</span>
            <div style={{ display: 'flex', gap: 5 }}>
              <button className="btn btn-sm" onClick={() => { setOpenPopover(null); setShowNewProject(true); }}>
                <Rocket size={11.5} color="var(--green-bright)" /> New Project
              </button>
              <button className="btn btn-sm" onClick={() => { setOpenPopover(null); setShowGitClone(true); }}>
                <DownloadCloud size={11.5} color="var(--accent-text)" /> Git Clone
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => openWorkspaceFolder()}>
                <FolderOpen size={11.5} /> Open...
              </button>
            </div>
          </div>
          {ecosystem?.vscode?.workspaceFolders?.length > 0 && (
            <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                VS Code Workspace ({ecosystem.vscode.workspaceFiles?.[0] || '.code-workspace'})
              </div>
              {ecosystem.vscode.workspaceFolders.map((wf: string) => {
                const wfName = wf.split(/[\\/]/).pop() || wf;
                return (
                  <div
                    key={wf}
                    className={`tree-row ${wf === workspaceRoot ? 'selected' : ''}`}
                    style={{ height: 28, padding: '0 6px' }}
                    onClick={() => openWorkspaceFolder(wf)}
                  >
                    <FolderOpen size={12} color="var(--accent-text)" />
                    <span style={{ fontWeight: 500, fontSize: 11.5 }}>{wfName}</span>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 130 }}>{wf}</span>
                  </div>
                );
              })}
            </div>
          )}
          <div style={{ padding: '5px 2px', maxHeight: 280, overflow: 'auto' }}>
            {recentWorkspaces.map((w) => {
              const name = w.split(/[\\/]/).pop() || w;
              return (
                <div
                  key={w}
                  className={`tree-row ${w === workspaceRoot ? 'selected' : ''}`}
                  style={{ height: 34, padding: '0 8px' }}
                  onClick={() => openWorkspaceFolder(w)}
                >
                  <span className="project-monogram" style={{ width: 20, height: 20 }}>{name.slice(0, 2).toUpperCase()}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 12, lineHeight: 1.2 }}>{name}</div>
                    <div className="mono" style={{ fontSize: 10, opacity: 0.7, overflow: 'hidden', textOverflow: 'ellipsis' }}>{w}</div>
                  </div>
                  {w !== workspaceRoot && (
                    <button
                      type="button"
                      className="recent-ws-remove"
                      title="从最近工程列表中移除"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeRecentWorkspace(w);
                      }}
                    >
                      <X size={11.5} />
                    </button>
                  )}
                </div>
              );
            })}
            {recentWorkspaces.length === 0 && (
              <div style={{ padding: '12px 10px', fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'center' }}>
                暂无最近打开的本地工程记录
              </div>
            )}
          </div>
        </div>
      )}

      {openPopover === 'git' && gitStatus?.isRepo && (
        <div className="popover" style={{ top: 73, left: 170, width: 390 }} onClick={(e) => e.stopPropagation()}>
          {(gitStatus.repos?.length || 0) > 1 && (
            <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', background: 'rgba(139, 123, 255, 0.08)', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--accent-text)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <FolderGit2 size={12} /> 多仓库自动识别 · 切换当前活动 Git 仓库 ({gitStatus.repos!.length})
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {gitStatus.repos!.map((repo) => {
                  const isAct = repo.root === (gitStatus.activeRepo || gitStatus.root);
                  return (
                    <button
                      key={repo.root}
                      type="button"
                      className={`btn btn-sm ${isAct ? 'btn-primary' : ''}`}
                      style={{ fontSize: 10.5, padding: '2px 7px' }}
                      onClick={() => selectGitRepo(repo.root)}
                    >
                      {repo.name} ({repo.branch || 'HEAD'}){repo.changedCount > 0 ? ` · ${repo.changedCount}` : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div style={{ padding: 8, borderBottom: '1px solid var(--border)', display: 'flex', gap: 5 }}>
            <input
              autoFocus
              className="input"
              style={{ flex: 1, padding: '4px 8px' }}
              placeholder="Filter branches..."
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
            />
            <button className="btn btn-sm" title="Fetch All" onClick={() => { setOpenPopover(null); runQuickGitOp('fetch'); }}><RefreshCw size={12} /></button>
          </div>
          {/* Quick Create Branch */}
          <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 5, background: 'var(--bg-panel-alt)' }}>
            <input
              className="input"
              style={{ flex: 1, padding: '3px 7px', fontSize: 11.5 }}
              placeholder="+ New branch name..."
              value={newBranchInput}
              onChange={(e) => setNewBranchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newBranchInput.trim()) {
                  const n = newBranchInput.trim();
                  flushDirtyTabsForGit()
                    .then(() => api<GitCheckoutResult>('/api/git/smart-checkout', { method: 'POST', body: JSON.stringify({ branch: n, create: true }) }))
                    .then(async (r) => {
                      await syncOpenTabsWithDisk();
                      setNewBranchInput('');
                      setOpenPopover(null);
                      refreshGit();
                      showToast(r.ok ? `Created & checked out ${n}` : `Create branch failed: ${r.errorMessage}`);
                    });
                }
              }}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={!newBranchInput.trim()}
              onClick={async () => {
                const n = newBranchInput.trim();
                await flushDirtyTabsForGit();
                const r = await api<GitCheckoutResult>('/api/git/smart-checkout', { method: 'POST', body: JSON.stringify({ branch: n, create: true }) });
                await syncOpenTabsWithDisk();
                setNewBranchInput('');
                setOpenPopover(null);
                refreshGit();
                showToast(r.ok ? `Created & checked out ${n}` : `Create branch failed: ${r.errorMessage}`);
              }}
            ><Plus size={12} /></button>
          </div>
          <div style={{ maxHeight: 300, overflow: 'auto', padding: '4px 2px' }}>
            {gitBranches
              .filter((b) => !branchFilter || b.name.toLowerCase().includes(branchFilter.toLowerCase()))
              .map((b) => (
                <div key={b.fullName} className="tree-row" style={{ height: 30, paddingLeft: 8, gap: 4 }}>
                  <GitBranch size={12} color={b.current ? 'var(--green-bright)' : b.remote ? 'var(--cyan)' : 'var(--text-secondary)'} />
                  <span style={{ flex: 1, fontWeight: b.current ? 700 : 400, overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.name}</span>
                  {b.current ? (
                    <span className="pill pill-green">HEAD</span>
                  ) : (
                    <>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '2px 5px' }}
                        title={`Compare ${b.name} with ${gitStatus.branch}`}
                        onClick={() => {
                          setOpenPopover(null);
                          setCompareBranchTarget(b.name);
                        }}
                      >
                        <ArrowLeftRight size={12} />
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '2px 6px' }}
                        onClick={async () => {
                          await flushDirtyTabsForGit();
                          const r = await api<GitCheckoutResult>('/api/git/smart-checkout', {
                            method: 'POST',
                            body: JSON.stringify({ branch: b.name, create: false }),
                          });
                          if (r.ok) {
                            await syncOpenTabsWithDisk();
                            setOpenPopover(null);
                            refreshGit();
                            showToast(`Checked out ${b.name}`);
                          } else if (r.dirtyTree) {
                            const ok = await showConfirm({
                              title: 'Smart Checkout 分支切换',
                              message: `本地未提交改动与目标分支 ${b.name} 冲突。\n\n是否执行 Smart Checkout（自动 Stash → 切换分支 → 自动 Pop 恢复改动）？`,
                              confirmText: 'Smart Checkout',
                            });
                            if (ok) {
                              const r2 = await api<GitCheckoutResult>('/api/git/smart-checkout', {
                                method: 'POST',
                                body: JSON.stringify({ branch: b.name, create: false, smartStash: true }),
                              });
                              await syncOpenTabsWithDisk();
                              setOpenPopover(null);
                              refreshGit();
                              showToast(r2.output || (r2.ok ? `Smart Checkout -> ${b.name}` : r2.errorMessage || 'Checkout failed'));
                              if (r2.popConflict) handleOpenConflictResolver();
                            }
                          } else {
                            showToast(`Checkout failed: ${r.errorMessage}`);
                          }
                        }}
                      >
                        Checkout
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '2px 5px' }}
                        title={`Merge ${b.name} into ${gitStatus.branch}`}
                        onClick={async () => {
                          await flushDirtyTabsForGit();
                          const r = await api<GitOpResult>('/api/git/smart-op', {
                            method: 'POST',
                            body: JSON.stringify({ op: 'merge', target: b.name }),
                          });
                          await syncOpenTabsWithDisk();
                          setOpenPopover(null);
                          await refreshGit();
                          if (r.ok) {
                            showToast(`Merged ${b.name} into ${gitStatus.branch}`);
                          } else if (r.hasConflicts) {
                            showToast(`Merge ${b.name} 产生冲突，已自动打开三路冲突解决器`);
                            setConflictModal({ open: true, initialPath: r.conflictList?.[0] });
                          } else {
                            showToast(`Merge failed: ${r.errorMessage || r.output}`);
                          }
                        }}
                      >
                        <GitMerge size={12} />
                      </button>
                    </>
                  )}
                </div>
              ))}
          </div>
          <div style={{ padding: '6px 8px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 4, background: 'var(--bg-panel-alt)' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => { setOpenPopover(null); setGitLogSubTab('branches'); setBottomTool('gitlog'); }}>Branches</button>
            <button className="btn btn-ghost btn-sm" onClick={() => { setOpenPopover(null); setGitLogSubTab('stash'); setBottomTool('gitlog'); }}>Stashes</button>
            <button className="btn btn-ghost btn-sm" onClick={() => { setOpenPopover(null); setShowVcsPopup(true); }}>VCS Popup</button>
          </div>
        </div>
      )}

      {/* ==================== MAIN FLOATING ISLANDS CANVAS ==================== */}
      <div className="ide-main">
        {/* Cyber-Minimalist Labeled Left Activity Dock — Zero Mystery Icons */}
        <div className="ide-rail ide-rail-left" style={{ position: 'relative' }}>
          <button className={`rail-btn ${leftTool === 'project' ? 'active' : ''}`} title="项目目录 (Project · Alt+1)" onClick={() => setLeftTool(leftTool === 'project' ? null : 'project')}>
            <FolderOpen size={15.5} />
            <span className="rail-label">项目</span>
          </button>
          <button className={`rail-btn ${leftTool === 'git' ? 'active' : ''}`} title={`Git 提交与变更 (Commit · ${fmtShortcut('⌘K')})`} onClick={() => setLeftTool(leftTool === 'git' ? null : 'git')}>
            <GitCommit size={15.5} />
            <span className="rail-label">提交</span>
            {gitChangedCount > 0 && <span className="rail-badge">{gitChangedCount > 99 ? '99' : gitChangedCount}</span>}
          </button>
          <button className={`rail-btn ${leftTool === 'search' ? 'active' : ''}`} title={`全局搜索与替换 (${fmtShortcut('⌘⇧F')})`} onClick={() => setLeftTool(leftTool === 'search' ? null : 'search')}>
            <Search size={15.5} />
            <span className="rail-label">搜索</span>
          </button>
          <button className={`rail-btn ${leftTool === 'structure' ? 'active' : ''}`} title="代码结构大纲 (Structure)" onClick={() => setLeftTool(leftTool === 'structure' ? null : 'structure')}>
            <ListTree size={15.5} />
            <span className="rail-label">大纲</span>
          </button>
          <button className={`rail-btn ${leftTool === 'plugins' ? 'active' : ''}`} title="插件市场、环境体检与 .http 接口调试" onClick={() => setLeftTool(leftTool === 'plugins' ? null : 'plugins')}>
            <Puzzle size={15.5} />
            <span className="rail-label">插件</span>
          </button>
          <button
            className={`rail-btn ${leftTool === 'bookmarks' || leftTool === 'scratches' ? 'active' : ''}`}
            title="书签与临时草稿 (Bookmarks & Scratches)"
            onClick={(e) => {
              e.stopPropagation();
              setOpenPopover(openPopover === 'leftMore' ? null : 'leftMore');
            }}
          >
            <StickyNote size={15} />
            <span className="rail-label">草稿</span>
          </button>

          {openPopover === 'leftMore' && (
            <div
              className="popover"
              style={{ top: 205, left: 56, width: 215 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                辅助视图
              </div>
              <div style={{ padding: 5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <button className="btn btn-ghost btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpenPopover(null); setLeftTool('scratches'); loadScratches(); }}>
                  <StickyNote size={13} color="var(--orange)" /> 临时草稿
                </button>
                <button className="btn btn-ghost btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpenPopover(null); setLeftTool('bookmarks'); }}>
                  <Bookmark size={13} color="var(--yellow)" /> 代码书签 (F11)
                </button>
                <button className="btn btn-ghost btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpenPopover(null); setLeftTool('structure'); }}>
                  <ListTree size={13} color="var(--accent-text)" /> 文件大纲
                </button>
              </div>
            </div>
          )}

          <div style={{ flex: 1 }} />
          <div className="rail-sep" />

          <button className={`rail-btn ${bottomTool === 'terminal' ? 'active' : ''}`} title={`内置终端 (Terminal · ${fmtShortcut('⌘`')})`} onClick={() => setBottomTool(bottomTool === 'terminal' ? null : 'terminal')}>
            <TermIcon size={15} />
            <span className="rail-label">终端</span>
          </button>
          <button className={`rail-btn ${bottomTool === 'gitlog' ? 'active' : ''}`} title="Git 提交图谱与分支管理 (Alt+9)" onClick={() => setBottomTool(bottomTool === 'gitlog' ? null : 'gitlog')}>
            <GitBranch size={15} />
            <span className="rail-label">分支</span>
          </button>
          <button className={`rail-btn ${bottomTool === 'problems' ? 'active' : ''}`} title="代码问题诊断 (Problems · Alt+6)" onClick={() => setBottomTool(bottomTool === 'problems' ? null : 'problems')}>
            <AlertCircle size={15} />
            <span className="rail-label">诊断</span>
            {diagnostics.length > 0 && <span className="rail-badge" style={{ background: diagnostics.some((d) => d.severity === 'error') ? 'var(--red)' : 'var(--orange)', color: '#fff' }}>{diagnostics.length}</span>}
          </button>
          <button
            className={`rail-btn ${bottomTool === 'run' || bottomTool === 'ports' || bottomTool === 'todo' || bottomTool === 'usages' ? 'active' : ''}`}
            title="运行输出、端口管理、TODO 与引用查找"
            onClick={(e) => {
              e.stopPropagation();
              setOpenPopover(openPopover === 'bottomMore' ? null : 'bottomMore');
            }}
          >
            <MoreHorizontal size={15} />
            <span className="rail-label">更多</span>
          </button>

          {openPopover === 'bottomMore' && (
            <div
              className="popover"
              style={{ bottom: 10, left: 56, width: 225 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                运行与诊断
              </div>
              <div style={{ padding: 5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <button className="btn btn-ghost btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpenPopover(null); setBottomTool('run'); }}>
                  <Play size={13} color="var(--green-bright)" /> 运行输出
                </button>
                <button className="btn btn-ghost btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpenPopover(null); setBottomTool('ports'); loadPorts(); }}>
                  <Radio size={13} color="var(--cyan)" /> 监听端口
                </button>
                <button className="btn btn-ghost btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpenPopover(null); setBottomTool('todo'); scanTodos(); }}>
                  <ListChecks size={13} color="var(--orange)" /> TODO / FIXME
                </button>
                <button className="btn btn-ghost btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpenPopover(null); setBottomTool('usages'); }}>
                  <Crosshair size={13} color="var(--accent-text)" /> 引用结果
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Left Island */}
        {leftTool && (
          <>
            <div className="side-panel" style={{ width: leftWidth }}>
              {leftTool === 'project' && (
                <ProjectTreePanel
                  workspaceRoot={workspaceRoot}
                  defaultProjectsDir={defaultProjectsDir}
                  activePath={locatePathOverride || activeTab?.path}
                  activePython={activePython}
                  scopeFileColors={appState?.scopeFileColors !== false}
                  roleRules={resolvedRoleRules}
                  locateSignal={locateTreeSignal}
                  newItemSignal={newItemSignal}
                  gitFiles={gitStatus?.workspaceFiles?.length ? gitStatus.workspaceFiles : (gitStatus?.files || [])}
                  gitRepos={gitStatus?.repos || []}
                  activeGitRepo={gitStatus?.activeRepo || gitStatus?.root || ''}
                  isWorkspaceGitRepo={Boolean(gitStatus?.isRepo)}
                  gitConflictCount={gitStatus?.conflictCount || 0}
                  projectModel={projectModel}
                  compileStatus={compileStatus}
                  onCompileProject={(mod) => triggerProjectCompile(mod, false)}
                  onReloadIdea={reloadIdeaProject}
                  onOpenSettings={(sec) => {
                    setSettingsSection(sec);
                    setShowSettings(true);
                  }}
                  onPathRenamed={handleTreePathRenamed}
                  onPathDeleted={handleTreePathDeleted}
                  onSelectGitRepo={selectGitRepo}
                  onInitGitInDir={initGitInDir}
                  onGitAction={handleGitTreeAction}
                  onRunTarget={(t: DiscoveredRunTarget) => runCommand(t.name, t.command, t.args || [], t.cwd)}
                  onOpenFile={(p, l) => openFile(p, l)}
                  onOpenSplitFile={(p) => openFile(p, undefined, true)}
                  onOpenLivePreview={(p) => openFile(p, undefined, false, false, 'split')}
                  onComparePath={(p, isDir) => {
                    setCompareSeed({ path: p, isDir });
                    openSingletonTab('compare', 'Beyond Compare');
                  }}
                  onCompareWithClipboard={async (p) => {
                    try {
                      const [fileRes, clipText] = await Promise.all([
                        api<{ content: string; language: string }>(`/api/fs/read?path=${encodeURIComponent(p)}`),
                        navigator.clipboard.readText().catch(() => ''),
                      ]);
                      openDiffTab({
                        id: `diff:clip:${p}:${Date.now()}`,
                        title: `Clipboard ↔ ${p.split(/[\\/]/).pop() || p}`,
                        original: clipText || '',
                        modified: fileRes?.content || '',
                        language: fileRes?.language || 'plaintext',
                        readOnly: true,
                      });
                    } catch (e: any) {
                      showToast(`对比剪贴板失败: ${e?.message || e}`);
                    }
                  }}
                  onGitCommit={() => setLeftTool('git')}
                  onGitDiffFile={(rel) => handleOpenGitDiff(rel, false)}
                  onGitHistoryFile={(rel) => {
                    setGitHistoryFile(rel);
                    setBottomTool('gitlog');
                  }}
                  onGitBlameFile={async (p) => {
                    await openFile(p);
                    setShowBlame(true);
                  }}
                  onLocalHistoryFile={async (p) => {
                    await openFile(p);
                    setShowHistory(true);
                  }}
                  onFindInDir={(relDir, replace) => {
                    const clean = (relDir || '').replace(/^\/+|\/+$/g, '');
                    setGrepScope({ glob: clean ? `${clean}/**` : '', replace: !!replace, nonce: Date.now() });
                    setLeftTool('search');
                  }}
                  onOpenTerminalInDir={(dirPath, title) => {
                    setTermLaunch({ id: `term-${Date.now()}`, title: title || 'Terminal', cmd: `cd ${JSON.stringify(dirPath)}` });
                    setBottomTool('terminal');
                  }}
                  onReformatFile={async (p) => {
                    try {
                      const f = await api<{ content: string; language: string; encoding?: string }>(`/api/fs/read?path=${encodeURIComponent(p)}`);
                      const res = await api<{ content?: string; formatted?: string }>('/api/fs/format', {
                        method: 'POST',
                        body: JSON.stringify({ path: p, content: f.content, language: f.language }),
                      });
                      const formatted = res?.content ?? res?.formatted;
                      if (formatted !== undefined && formatted !== f.content) {
                        await api('/api/fs/write', {
                          method: 'POST',
                          body: JSON.stringify({ path: p, content: formatted, encoding: f.encoding }),
                        });
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.kind === 'file' && t.path === p
                              ? { ...t, content: formatted, savedContent: formatted, dirty: false }
                              : t
                          )
                        );
                        await openFile(p);
                        refreshGit();
                        showToast(`✓ 已格式化: ${p.split(/[\\/]/).pop()}`);
                      } else {
                        showToast('代码已符合格式规范');
                      }
                    } catch (e: any) {
                      showToast(`格式化失败: ${e?.message || e}`);
                    }
                  }}
                  onRunCommand={(title, command, args, cwd) => runCommand(title, command, args, cwd)}
                  onAiActionOnPath={async (action, node) => {
                    setRightTool('ai');
                    const promptMap = {
                      explain: `请详细解释 ${node.relPath} 的职责、核心流程与设计意图。`,
                      review: `请对 ${node.relPath} 进行严格的代码审查，指出潜在 Bug、并发/边界风险与改进建议。`,
                      tests: `请为 ${node.relPath} 编写覆盖正常路径与边界条件的单元测试。`,
                      refactor: `请对 ${node.relPath} 提出清晰的重构与性能优化方案并给出可直接应用的代码修改。`,
                    };
                    let attachments: any[] = [];
                    if (!node.isDir) {
                      try {
                        const f = await api<{ content: string }>(`/api/fs/read?path=${encodeURIComponent(node.path)}`);
                        if (f?.content) {
                          attachments = [{ kind: 'file', title: node.relPath, path: node.path, content: f.content.slice(0, 60000) }];
                        }
                      } catch {}
                    }
                    setPendingAI({ action, prompt: promptMap[action], attachments });
                  }}
                  onProjectModelUpdated={(m) => setProjectModel(m)}
                  onRunFile={(node: FileNode) => {
                    if (node.extension === 'py' && activePython) {
                      runCommand(`Python · ${node.name}`, activePython, [node.path]);
                    } else if (node.name === 'pom.xml') {
                      runCommand(`Maven · package`, 'mvn', ['-f', node.path, 'package', ...(skipTests ? ['-DskipTests'] : [])]);
                    } else if (node.extension === 'go') {
                      runCommand(`Go · ${node.name}`, 'go', ['run', node.path]);
                    } else if (node.extension === 'sh') {
                      runCommand(`Shell · ${node.name}`, 'bash', [node.path]);
                    }
                  }}
                  onRefreshGit={refreshGit}
                  onOpenFolder={() => openWorkspaceFolder()}
                  onOpenGitClone={() => setShowGitClone(true)}
                  onWorkspaceOpened={async () => {
                    await refreshWorkspace();
                    await Promise.all([refreshGit(), refreshToolchains(), refreshDefaultDB(), refreshProjectModel(true)]);
                  }}
                  onCreateScratch={(ext) => createScratch(ext || 'sql')}
                  onNotify={(msg) => showToast(msg)}
                />
              )}
              {leftTool === 'git' && (
                <Suspense fallback={null}>
                  <GitCommitPanel
                    workspaceRoot={workspaceRoot}
                    status={gitStatus}
                    onRefresh={refreshGit}
                    onSelectRepo={selectGitRepo}
                    onOpenFile={(rel) => openFile(resolveRepoFilePath(rel))}
                    onOpenDiff={handleOpenGitDiff}
                    onShowHistory={(rel) => {
                      setGitHistoryFile(rel);
                      setGitLogSubTab('log');
                      setBottomTool('gitlog');
                    }}
                    onOpenConflictResolver={handleOpenConflictResolver}
                    onCompareBranch={(target) => {
                      setCompareBranchPathFilter('');
                      setCompareBranchTarget(target || '');
                      setShowBranchCompareModal(true);
                    }}
                    onOpenPullModal={() => openGitPullModal()}
                    onGitCommandLogged={appendGitConsole}
                    focusRequest={gitFocusRequest}
                    refreshBridgeNonce={pluginRefreshKey}
                    onBeforeGitReadOrMutate={flushDirtyTabsForGit}
                    onAfterWorkingTreeChanged={syncOpenTabsWithDisk}
                    onAIGenerateCommit={(diff, meta) => {
                      const style = meta?.style || 'dongboot-zh';
                      const useZH = meta?.lang === 'zh' || style === 'dongboot-zh' || style === 'devhelper-zh' || style === 'joycode-detailed' || style === 'single-line-zh';
                      const styleDesc =
                        style === 'dongboot-zh'
                          ? 'Style: dongboot-zh (仿照 DongBoot AI总结规范：首行使用简明中文 Conventional Commit 标题 "<type>: <核心变更概括>" 不加多余 scope 括号，空一行后输出 2-5 条以 "- " 开头的精炼中文改动要点，每条直接描述具体业务/逻辑/状态/校验改动，禁止输出多余解释或代码块围栏)。'
                          : style === 'joycode-detailed'
                            ? 'Style: joycode-detailed (简明中文 Conventional Commit 主题行 + 空行 + 3-5 条关键变动要点列表)。'
                            : style === 'single-line-zh'
                              ? 'Style: single-line-zh (仅输出一行简洁的中文 Conventional Commit 主题，<= 72 字符，不要正文列表)。'
                              : style === 'conventional-en'
                                ? 'Style: conventional-en (concise English Conventional Commit subject <= 72 chars + optional bullet points).'
                                : 'Style: devhelper-zh (符合京东 DevHelper 习惯的简体中文 Conventional Commit：主题行 <= 72 字符 + 空行 + 精炼变更要点)。';
                      const extras: string[] = [styleDesc];
                      if (useZH) extras.push('Language: 请使用简体中文描述变更，保留类名、函数名、状态码与文件名原样。');
                      if (meta?.ticket) extras.push(`Ticket prefix to include: ${meta.ticket}`);
                      if (meta?.amend) extras.push('Note: this is an --amend commit message.');
                      if (meta?.customPrompt) extras.push(`Custom instruction: ${meta.customPrompt}`);
                      if (meta?.userHint) extras.push(`User context hint: ${meta.userHint}`);
                      const prompt = `${useZH ? '请为以下 Git diff 生成一条规范的中文 Conventional Commit 提交信息。' : 'Generate a clean Conventional Commit message for this diff.'}\n${extras.join('\n')}`;
                      return runOneShotAI('commit-msg', prompt, [{ kind: 'git-diff', title: 'Staged/Working Diff', content: diff }], 25000, meta?.preferredProviderId);
                    }}
                    onAICodeReview={(diff, title, mode) => {
                      setRightTool('ai');
                      setPendingAI({
                        action: 'code-review',
                        prompt: mode === 'dongboot-scan'
                          ? `请作为 DongBoot AI代码扫描助手，针对「${title}」的当前勾选变更执行严格的代码质量与安全扫描：\n1. 排查潜在空指针(NPE)、边界条件、状态流转遗漏与异常吞没\n2. 排查并发/事务/资源泄漏与性能隐患\n3. 排查安全风险（注入、越权、硬编码密钥/敏感信息）\n4. 按「严重程度（高/中/低）+ 文件与行号 + 问题描述 + 修复建议」输出精炼中文扫描报告。`
                          : `Review ${title} carefully for bugs, edge cases, and improvements.`,
                        attachments: [{ kind: 'git-diff', title, content: diff }],
                      });
                    }}
                    theme={theme}
                    fontSize={fontSize}
                  />
                </Suspense>
              )}
              {leftTool === 'search' && (
                <Suspense fallback={null}>
                  <GlobalSearchPanel
                    workspaceRoot={workspaceRoot}
                    onOpenFile={(p, l) => openFile(p, l)}
                    initialScope={grepScope}
                    onFilesModified={() => {
                      syncOpenTabsWithDisk(undefined, true);
                      refreshGit();
                    }}
                  />
                </Suspense>
              )}
              {leftTool === 'structure' && (
                <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                  <div className="panel-header"><span>Structure ({symbols.length})</span></div>
                  <div className="panel-body" style={{ padding: '6px 2px' }}>
                    {symbols.map((s, i) => (
                      <div key={i} className="tree-row" style={{ paddingLeft: s.container ? 20 : 8 }} onClick={() => openFile(s.path, s.line)}>
                        <span className="pill pill-blue" style={{ fontSize: 9.5 }}>{s.kind.slice(0, 3).toUpperCase()}</span>
                        <span style={{ fontWeight: 500 }}>{s.name}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 11, marginLeft: 'auto' }}>:{s.line}</span>
                      </div>
                    ))}
                    {symbols.length === 0 && <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>打开文件以查看符号大纲</div>}
                  </div>
                </div>
              )}
              {leftTool === 'bookmarks' && (
                <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                  <div className="panel-header"><span>Bookmarks ({bookmarks.length})</span></div>
                  <div className="panel-body" style={{ padding: '6px 2px' }}>
                    {bookmarks.map((b) => (
                      <div key={b.id} className="tree-row" style={{ paddingLeft: 8 }} onClick={() => openFile(b.path, b.line)}>
                        <Bookmark size={12} color="var(--yellow)" />
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.label}</span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>:{b.line}</span>
                        <button className="btn btn-ghost btn-sm" onClick={async (e) => {
                          e.stopPropagation();
                          const next = await api<BookmarkItem[]>(`/api/bookmarks?id=${b.id}`, { method: 'DELETE' });
                          setBookmarks(next || []);
                        }}><X size={11} /></button>
                      </div>
                    ))}
                    {bookmarks.length === 0 && <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>暂无书签 (F11 添加)</div>}
                  </div>
                </div>
              )}
              {leftTool === 'scratches' && (
                <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                  <div className="panel-header">
                    <span>Scratch Files ({scratches.length})</span>
                    <button className="btn btn-ghost btn-sm" onClick={loadScratches} title="Refresh Scratches"><RefreshCw size={12} /></button>
                  </div>
                  <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)', display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {[
                      { ext: 'sql', label: '+ SQL' },
                      { ext: 'http', label: '+ HTTP' },
                      { ext: 'json', label: '+ JSON' },
                      { ext: 'py', label: '+ Py' },
                      { ext: 'java', label: '+ Java' },
                      { ext: 'md', label: '+ MD' },
                    ].map((s) => (
                      <button key={s.ext} className="btn btn-sm" onClick={() => createScratch(s.ext)}>{s.label}</button>
                    ))}
                  </div>
                  <div className="panel-body" style={{ padding: '6px 2px' }}>
                    {scratches.map((sf) => (
                      <div key={sf.path} className={`tree-row ${activeTab?.path === sf.path ? 'selected' : ''}`} style={{ paddingLeft: 8 }} onClick={() => openFile(sf.path)}>
                        <StickyNote size={12} color="var(--orange)" />
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{sf.name}</span>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{sf.size}B</span>
                        <button className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={async (e) => {
                          e.stopPropagation();
                          await api(`/api/scratches?path=${encodeURIComponent(sf.path)}`, { method: 'DELETE' });
                          loadScratches();
                        }}><Trash2 size={11} color="var(--text-muted)" /></button>
                      </div>
                    ))}
                    {scratches.length === 0 && (
                      <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
                        暂无草稿文件
                      </div>
                    )}
                  </div>
                </div>
              )}
              {leftTool === 'plugins' && (
                <Suspense fallback={<div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>Loading Ecosystem…</div>}>
                  <PluginsHttpPanel
                    ideaInfo={ideaInfo}
                    ecosystem={ecosystem}
                    initialTab={pluginsTab}
                    importedThemes={importedThemes}
                    liveTemplates={liveTemplates}
                    pluginRefreshKey={pluginRefreshKey}
                    onOpenFolder={(dir) => openWorkspaceFolder(dir)}
                    onOpenMigrate={(t) => openMigrate(t || 'auto')}
                    onMigrated={handleMigrated}
                    onReloadIdea={reloadIdeaProject}
                    onPluginsChanged={() => refreshInstalledPlugins()}
                    onOpenPluginToolWindow={(pluginId) => {
                      refreshInstalledPlugins();
                      setRightTool(`plugin:${pluginId}`);
                    }}
                    onThemeImported={(t) => {
                      queueImportedTheme(t);
                      setImportedThemes((prev) => [...prev.filter((x) => x.id !== t.id), t]);
                    }}
                    onSelectTheme={async (tid) => {
                      setTheme(tid);
                      applyThemeToDOM(tid, importedThemes);
                      await api('/api/workspace/state', { method: 'POST', body: JSON.stringify({ activeTheme: tid }) });
                    }}
                  />
                </Suspense>
              )}
            </div>
            <div
              className={`resizer-v ${resizingSide === 'left' ? 'dragging' : ''}`}
              title="拖动调整宽度 · 双击重置默认"
              onMouseDown={(e) => startResize('left', e)}
              onDoubleClick={() => resetPanelSize('left')}
            />
          </>
        )}

        {/* ==================== CENTER EDITOR ISLAND + BOTTOM TOOL ISLAND ==================== */}
        <div className="ide-center">
          <div className="editor-area">
            {tabs.length > 0 && (
              <div
                className="tabbar"
                onWheel={(e) => {
                  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                    e.currentTarget.scrollLeft += e.deltaY;
                  }
                }}
                onDoubleClick={(e) => {
                  if (e.target === e.currentTarget) openEverywhere('files');
                }}
              >
                {tabs.map((t) => {
                  const tabRole = appState?.scopeFileColors !== false && t.kind === 'file'
                    ? detectFileRole(t.relPath || t.title, t.content, resolvedRoleRules)
                    : null;
                  return (
                  <div
                    key={t.id}
                    draggable
                    data-testid="editor-tab-item"
                    data-tab-title={t.title}
                    data-tab-role={tabRole?.id || undefined}
                    className={`tab-item ${t.id === activeTabId ? 'active' : ''} ${t.pinned ? 'pinned' : ''} ${dragOverTabId === t.id && dragTabId !== t.id ? 'drag-over' : ''}`}
                    title={tabRole ? `${t.relPath || t.path || t.title} · 职能: ${tabRole.name} (可拖拽排序)` : `${t.relPath || t.path || t.title} (可拖拽排序)`}
                    onDragStart={(e) => {
                      setDragTabId(t.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', t.id);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverTabId !== t.id) setDragOverTabId(t.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverTabId === t.id) setDragOverTabId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const srcId = dragTabId || e.dataTransfer.getData('text/plain');
                      if (srcId && srcId !== t.id) reorderTabs(srcId, t.id);
                      setDragTabId(null);
                      setDragOverTabId(null);
                    }}
                    onDragEnd={() => {
                      setDragTabId(null);
                      setDragOverTabId(null);
                    }}
                    onClick={() => {
                      if (t.id !== activeTabId && t.kind === 'file' && t.path) {
                        pushNavEntry(t.path, t.jumpLine);
                      }
                      setActiveTabId(t.id);
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        closeTab(t.id);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const menuW = 248;
                      const menuH = 400;
                      setTabCtxMenu({
                        x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
                        y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
                        tabId: t.id,
                      });
                    }}
                  >
                    {t.pinned && <span style={{ fontSize: 10, color: 'var(--accent-text)' }} title="Pinned">📌</span>}
                    {tabRole && (
                      <span
                        data-testid="tab-role-dot"
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          background: tabRole.color,
                          flexShrink: 0,
                          boxShadow: `0 0 7px ${tabRole.color}`,
                        }}
                        title={`代码职能: ${tabRole.name}`}
                      />
                    )}
                    {renderTabIcon(t)}
                    <span>{t.title}</span>
                    {t.dirty && <span className="dirty-dot" />}
                    <span className="tab-close" onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}>
                      <X size={12} />
                    </span>
                  </div>
                  );
                })}
              </div>
            )}

            {/* Authentic JetBrains Editor Tab Right-Click Context Menu */}
            {tabCtxMenu && (() => {
              const targetTab = tabs.find((x) => x.id === tabCtxMenu.tabId);
              if (!targetTab) return null;
              const targetIdx = tabs.findIndex((x) => x.id === targetTab.id);
              return (
                <div
                  className="context-menu"
                  data-testid="tab-context-menu"
                  style={{ left: tabCtxMenu.x, top: tabCtxMenu.y, minWidth: 238 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div
                    className="ctx-item"
                    data-testid="tab-ctx-close"
                    onClick={() => { setTabCtxMenu(null); closeTab(targetTab.id); }}
                  >
                    <span>关闭标签页 (Close)</span>
                    <span className="kbd">{fmtShortcut('⌘W')}</span>
                  </div>
                  <div
                    className={`ctx-item ${tabs.length <= 1 ? 'disabled' : ''}`}
                    data-testid="tab-ctx-close-others"
                    onClick={() => { setTabCtxMenu(null); closeOtherTabs(targetTab.id); }}
                  >
                    <span>关闭其他标签页 (Close Others)</span>
                  </div>
                  <div
                    className={`ctx-item ${targetIdx <= 0 ? 'disabled' : ''}`}
                    data-testid="tab-ctx-close-left"
                    onClick={() => { setTabCtxMenu(null); closeTabsToLeft(targetTab.id); }}
                  >
                    <span>关闭左侧标签页 (Close Tabs to Left)</span>
                  </div>
                  <div
                    className={`ctx-item ${targetIdx >= tabs.length - 1 ? 'disabled' : ''}`}
                    data-testid="tab-ctx-close-right"
                    onClick={() => { setTabCtxMenu(null); closeTabsToRight(targetTab.id); }}
                  >
                    <span>关闭右侧标签页 (Close Tabs to Right)</span>
                  </div>
                  <div
                    className="ctx-item"
                    data-testid="tab-ctx-close-unmodified"
                    onClick={() => { setTabCtxMenu(null); closeUnmodifiedTabs(); }}
                  >
                    <span>关闭未修改标签页 (Close Unmodified)</span>
                  </div>
                  <div
                    className="ctx-item"
                    data-testid="tab-ctx-close-all"
                    onClick={() => { setTabCtxMenu(null); closeAllTabs(); }}
                  >
                    <span>关闭全部标签页 (Close All)</span>
                  </div>
                  <div
                    className={`ctx-item ${closedTabs.length === 0 ? 'disabled' : ''}`}
                    data-testid="tab-ctx-reopen"
                    onClick={() => { setTabCtxMenu(null); reopenClosedTab(); }}
                  >
                    <span>重新打开关闭的标签 (Reopen Closed)</span>
                  </div>
                  <div className="ctx-sep" />
                  <div
                    className="ctx-item"
                    data-testid="tab-ctx-pin"
                    onClick={() => { setTabCtxMenu(null); togglePinTab(targetTab.id); }}
                  >
                    <span>{targetTab.pinned ? '取消固定 (Unpin Tab)' : '固定标签页 (Pin Tab)'}</span>
                  </div>
                  {targetTab.kind === 'file' && (
                    <>
                      <div className="ctx-sep" />
                      <div
                        className="ctx-item"
                        data-testid="tab-ctx-split"
                        onClick={() => {
                          setTabCtxMenu(null);
                          setSplitTabId(splitTabId === targetTab.id ? '' : targetTab.id);
                        }}
                      >
                        <span>{splitTabId === targetTab.id ? '取消右侧分屏' : '向右分屏打开 (Split Right)'}</span>
                        <span className="kbd">{fmtShortcut('⌘\\')}</span>
                      </div>
                      <div
                        className="ctx-item"
                        data-testid="tab-ctx-copy-path"
                        onClick={() => {
                          setTabCtxMenu(null);
                          const p = targetTab.relPath || targetTab.path || targetTab.title;
                          navigator.clipboard?.writeText(p).catch(() => {});
                          showToast(`已复制路径: ${p}`);
                        }}
                      >
                        <span>复制相对路径 (Copy Path)</span>
                      </div>
                      <div
                        className="ctx-item"
                        onClick={() => {
                          setTabCtxMenu(null);
                          const p = targetTab.path || targetTab.title;
                          navigator.clipboard?.writeText(p).catch(() => {});
                          showToast(`已复制绝对路径: ${p}`);
                        }}
                      >
                        <span>复制绝对路径 (Copy Absolute Path)</span>
                      </div>
                      <div className="ctx-sep" />
                      {targetTab.relPath && (
                        <>
                          <div
                            className="ctx-item"
                            onClick={() => { setTabCtxMenu(null); handleOpenGitDiff(targetTab.relPath!, false); }}
                          >
                            <span>Git · Show Diff</span>
                          </div>
                          <div
                            className="ctx-item"
                            onClick={() => {
                              setTabCtxMenu(null);
                              setGitHistoryFile(targetTab.relPath!);
                              setGitLogSubTab('log');
                              setBottomTool('gitlog');
                            }}
                          >
                            <span>Git · Show History</span>
                          </div>
                        </>
                      )}
                      {targetTab.path && (
                        <div
                          className="ctx-item"
                          onClick={() => { setTabCtxMenu(null); setActiveTabId(targetTab.id); setShowHistory(true); }}
                        >
                          <span>Local History · Show History</span>
                        </div>
                      )}
                      <div
                        className="ctx-item"
                        data-testid="tab-ctx-reveal-tree"
                        onClick={() => {
                          setTabCtxMenu(null);
                          setActiveTabId(targetTab.id);
                          setLeftTool('project');
                          setLocateTreeSignal((n) => n + 1);
                        }}
                      >
                        <span>在目录树中定位 (Select in Tree)</span>
                        <span className="kbd">Alt+F1</span>
                      </div>
                      {targetTab.path && (
                        <div
                          className="ctx-item"
                          onClick={() => {
                            setTabCtxMenu(null);
                            api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: targetTab.path }) }).catch(() => {});
                          }}
                        >
                          <span>Open In · Finder / Explorer</span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            {/* IntelliJ Breadcrumbs + Right-Click Context Menu + Inline Contextual File Actions */}
            {activeTab?.kind === 'file' && (
              <div className="breadcrumbs">
                <div className="breadcrumb-trail" title={activeTab.relPath || activeTab.title}>
                  {(activeTab.relPath || activeTab.title).replace(/\\/g, '/').split('/').map((seg, idx, arr) => {
                    const isFile = idx === arr.length - 1;
                    const segRel = arr.slice(0, idx + 1).join('/');
                    const sep = workspaceRoot.includes('\\') ? '\\' : '/';
                    const segAbsPath = isFile
                      ? (activeTab.path || '')
                      : (workspaceRoot ? `${workspaceRoot.replace(/[\\/]+$/, '')}${sep}${segRel.replace(/\//g, sep)}` : segRel);
                    return (
                      <React.Fragment key={idx}>
                        <span
                          className="breadcrumb-seg"
                          data-testid="breadcrumb-seg"
                          title={isFile ? `查看文件结构大纲 (${fmtShortcut('⌘F12')})` : '在左侧目录树中定位（右键更多操作）'}
                          onClick={() => {
                            if (isFile) {
                              setShowFileStructure(true);
                            } else {
                              setLocatePathOverride(segAbsPath);
                              setTimeout(() => setLocatePathOverride((cur) => (cur === segAbsPath ? '' : cur)), 500);
                              setLeftTool('project');
                              setLocateTreeSignal((n) => n + 1);
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setBreadcrumbCtxMenu({
                              x: Math.max(8, Math.min(e.clientX, window.innerWidth - 230)),
                              y: Math.max(8, Math.min(e.clientY, window.innerHeight - 190)),
                              path: segAbsPath,
                              relPath: segRel,
                              seg,
                            });
                          }}
                        >
                          {seg}
                        </span>
                        {!isFile && <ChevronRight size={11} color="var(--text-muted)" style={{ flexShrink: 0 }} />}
                      </React.Fragment>
                    );
                  })}
                </div>
                {breadcrumbCtxMenu && (
                  <div
                    className="context-menu"
                    data-testid="breadcrumb-context-menu"
                    style={{ left: breadcrumbCtxMenu.x, top: breadcrumbCtxMenu.y, minWidth: 215 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(breadcrumbCtxMenu.relPath).catch(() => {}); setBreadcrumbCtxMenu(null); showToast('已复制路径'); }}>
                      <span>Copy Path ({breadcrumbCtxMenu.seg})</span>
                    </div>
                    <div className="ctx-item" onClick={() => {
                      const targetP = breadcrumbCtxMenu.path;
                      setBreadcrumbCtxMenu(null);
                      if (targetP) {
                        setLocatePathOverride(targetP);
                        setTimeout(() => setLocatePathOverride((cur) => (cur === targetP ? '' : cur)), 500);
                      }
                      setLeftTool('project');
                      setLocateTreeSignal((n) => n + 1);
                    }}>
                      <span>Select in Project View</span>
                    </div>
                    <div className="ctx-item" onClick={() => { setBreadcrumbCtxMenu(null); setShowFileStructure(true); }}>
                      <span>File Structure Popup</span>
                    </div>
                    <div className="ctx-item" onClick={() => { setBreadcrumbCtxMenu(null); api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: breadcrumbCtxMenu.path }) }).catch(() => {}); }}>
                      <span>Reveal in Finder / Explorer</span>
                    </div>
                  </div>
                )}
                <div className="breadcrumbs-actions">
                  <div className="editor-action-strip">
                    {activeTab.path?.endsWith('.py') && activePython && (
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--green-bright)', padding: '2px 6px' }}
                        onClick={() => runCommand(`Python · ${activeTab.title}`, activePython, [activeTab.path!])}
                      >
                        <Play size={11} fill="var(--green-bright)" /> Run
                      </button>
                    )}
                    {activeTab.path?.endsWith('.sql') && (
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--green-bright)', padding: '2px 6px' }}
                        title={`Execute SQL against active Database (${fmtShortcut('⌘⇧↵')})`}
                        onClick={() => executeSQLFromEditor(selectedCode.trim() || activeTab.content || '')}
                      >
                        <Play size={11} fill="var(--green-bright)" /> Run SQL
                      </button>
                    )}
                    {(activeTab.path?.endsWith('.http') || activeTab.path?.endsWith('.rest')) && (
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--green-bright)', padding: '2px 6px' }}
                        title="Execute IntelliJ .http Request"
                        onClick={() => sendActiveHttpFile()}
                      >
                        <Send size={11} /> Send HTTP
                      </button>
                    )}
                    <button
                      className="btn btn-sm"
                      style={{ padding: '0 8px', height: 22, fontSize: 11, borderColor: 'rgba(66, 130, 246, 0.36)', background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                      onClick={() => setInlineAiSignal((n) => n + 1)}
                      title={`AI 可视化内联改写 / 生成代码 (${fmtShortcut('⌘I')})`}
                    >
                      <Sparkles size={11} /> AI 改写
                    </button>
                    <button className="btn btn-ghost btn-sm" style={{ height: 22, width: 24, padding: 0 }} onClick={formatActiveFile} title={`格式化代码 Reformat Code (${fmtShortcut('⌘⌥L')})`}>
                      <Wand2 size={12} />
                    </button>
                    <button className="btn btn-ghost btn-sm" style={{ height: 22, width: 24, padding: 0 }} onClick={() => setShowHistory(true)} title="本地修改历史 Local History (Revisions & Revert)">
                      <History size={12} />
                    </button>
                    <div style={{ position: 'relative' }}>
                      <button
                        type="button"
                        className={`btn btn-ghost btn-sm ${openPopover === 'highlight' ? 'active' : ''}`}
                        data-testid="editor-highlight-btn"
                        style={{
                          height: 22,
                          padding: '0 6px',
                          fontSize: 11,
                          ...(appState?.roleHighlightEnabled !== false
                            ? { color: 'var(--cyan)', background: openPopover === 'highlight' ? 'var(--bg-active-soft)' : undefined }
                            : {}),
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenPopover(openPopover === 'highlight' ? null : 'highlight');
                        }}
                        title="语义语法高亮与不同职能代码分层着色配置"
                      >
                        <Palette size={11.5} /> 着色
                      </button>

                      {openPopover === 'highlight' && (
                        <div
                          className="popover"
                          data-testid="code-highlight-popover"
                          style={{
                            position: 'absolute',
                            top: 'calc(100% + 6px)',
                            right: 0,
                            width: 368,
                            maxHeight: 520,
                            overflowY: 'auto',
                            padding: 12,
                            zIndex: 9600,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-bright)', display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Palette size={13} color="var(--cyan)" /> 代码语义与职能分层着色
                            </span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ fontSize: 11, padding: '1px 6px' }}
                              onClick={() => {
                                setOpenPopover(null);
                                setSettingsSection('color-scheme');
                                setShowSettings(true);
                              }}
                            >
                              完整设置...
                            </button>
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                data-testid="hl-pop-semantic"
                                checked={appState?.semanticHighlighting !== false}
                                onChange={(e) => updateHighlightConfig({ semanticHighlighting: e.target.checked })}
                              />
                              <span>语义语法高亮</span>
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                data-testid="hl-pop-varcolors"
                                checked={Boolean(appState?.semanticVarColors)}
                                onChange={(e) => updateHighlightConfig({ semanticVarColors: e.target.checked })}
                              />
                              <span>变量 6 色独立着色</span>
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                data-testid="hl-pop-role-enabled"
                                checked={appState?.roleHighlightEnabled !== false}
                                onChange={(e) => updateHighlightConfig({ roleHighlightEnabled: e.target.checked })}
                              />
                              <span>代码块职能分层</span>
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                data-testid="hl-pop-scope-colors"
                                checked={appState?.scopeFileColors !== false}
                                onChange={(e) => updateHighlightConfig({ scopeFileColors: e.target.checked })}
                              />
                              <span>文件树/标签页着色</span>
                            </label>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>着色样式</span>
                            <select
                              className="select"
                              data-testid="hl-pop-style"
                              style={{ flex: 1, height: 25, fontSize: 11.5 }}
                              value={appState?.roleHighlightStyle || 'both'}
                              onChange={(e) => updateHighlightConfig({ roleHighlightStyle: e.target.value })}
                            >
                              <option value="both">左侧职能色条 + 柔和背景微晕</option>
                              <option value="gutter">仅左侧 3px 职能色条</option>
                              <option value="tint">仅柔和背景微晕</option>
                            </select>
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                            {resolvedRoleRules.map((rule, idx) => (
                              <div
                                key={rule.id}
                                data-testid={`hl-pop-role-${rule.id}`}
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: '16px 22px 1fr',
                                  alignItems: 'center',
                                  gap: 7,
                                  padding: '3px 6px',
                                  borderRadius: 6,
                                  background: 'var(--bg-surface-2)',
                                  border: '1px solid var(--border)',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={rule.enabled !== false}
                                  onChange={(e) => {
                                    const next = resolvedRoleRules.map((r, i) => (i === idx ? { ...r, enabled: e.target.checked } : r));
                                    updateHighlightConfig({ customRoleColors: next });
                                  }}
                                />
                                <input
                                  type="color"
                                  value={rule.color}
                                  onChange={(e) => {
                                    const next = resolvedRoleRules.map((r, i) => (i === idx ? { ...r, color: e.target.value } : r));
                                    updateHighlightConfig({ customRoleColors: next });
                                  }}
                                  style={{ width: 20, height: 18, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                                />
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {rule.name}
                                  </div>
                                  <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {(rule.keywords || []).slice(0, 5).join(', ')}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>

                          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>快速新增自定义代码职能</div>
                            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                              <input
                                type="color"
                                value={newRolePopover.color}
                                onChange={(e) => setNewRolePopover((p) => ({ ...p, color: e.target.value }))}
                                style={{ width: 24, height: 24, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                              />
                              <input
                                className="input"
                                data-testid="hl-pop-new-name"
                                style={{ width: 110, height: 24, fontSize: 11 }}
                                placeholder="职能名如 MQ"
                                value={newRolePopover.name}
                                onChange={(e) => setNewRolePopover((p) => ({ ...p, name: e.target.value }))}
                              />
                              <input
                                className="input mono"
                                data-testid="hl-pop-new-keywords"
                                style={{ flex: 1, height: 24, fontSize: 10.5 }}
                                placeholder="关键词如 @Kafka, Consumer"
                                value={newRolePopover.keywords}
                                onChange={(e) => setNewRolePopover((p) => ({ ...p, keywords: e.target.value }))}
                              />
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                data-testid="hl-pop-add-btn"
                                style={{ height: 24, padding: '0 7px' }}
                                onClick={() => {
                                  const name = newRolePopover.name.trim();
                                  const kws = newRolePopover.keywords.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
                                  if (!name || kws.length === 0) return;
                                  const next: RoleColorRule[] = [
                                    ...resolvedRoleRules,
                                    { id: `custom_${Date.now().toString(36)}`, name, color: newRolePopover.color || '#fb7185', keywords: kws, enabled: true },
                                  ];
                                  updateHighlightConfig({ customRoleColors: next });
                                  setNewRolePopover({ name: '', color: '#fb7185', keywords: '' });
                                  showToast(`已新增自定义代码职能着色规则：${name}`);
                                }}
                              >
                                +
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                    <button
                      className={`btn btn-ghost btn-sm ${showBlame ? 'active' : ''}`}
                      data-testid="editor-blame-toggle-btn"
                      style={{ height: 22, width: 24, padding: 0, ...(showBlame ? { color: 'var(--accent-text)', background: 'var(--bg-active-soft)' } : {}) }}
                      onClick={() => setShowBlame(!showBlame)}
                      title="切换全文件逐行 Git Blame（也可在左侧行号处右键 → Annotate with Git Blame）"
                    >
                      <Eye size={12} />
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ height: 22, width: 24, padding: 0, ...(splitTabId ? { color: 'var(--accent-text)', background: 'var(--bg-active-soft)' } : {}) }}
                      onClick={() => handleAction('toggle-split')}
                      title={`右侧分屏 Split Right (${fmtShortcut('⌘\\')})`}
                    >
                      <Columns2 size={12} />
                    </button>
                  </div>

                  {/* JetBrains / WebStorm 3-Mode Live Preview Switcher (Code | Split | Preview) */}
                  {(() => {
                    const cap = detectPreviewFlavor(activeTab.path, activeTab.language, activeTab.isBinary);
                    if (!cap) return null;
                    const curMode: FilePreviewMode = activeTab.previewMode || cap.defaultMode;
                    const setMode = (m: FilePreviewMode) =>
                      setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, previewMode: m } : t)));
                    return (
                      <div className="segmented" data-testid="editor-preview-switcher" title={`${cap.label} (代码 / 分屏实时预览 / 纯预览)`}>
                        {!activeTab.isBinary && (
                          <button
                            type="button"
                            data-testid="preview-mode-editor"
                            className={`seg-btn ${curMode === 'editor' ? 'active' : ''}`}
                            style={{ padding: '2px 7px', fontSize: 11 }}
                            onClick={() => setMode('editor')}
                          >
                            <Code2 size={11} /> 代码
                          </button>
                        )}
                        {!activeTab.isBinary && (
                          <button
                            type="button"
                            data-testid="preview-mode-split"
                            className={`seg-btn ${curMode === 'split' ? 'active' : ''}`}
                            style={{ padding: '2px 7px', fontSize: 11 }}
                            onClick={() => setMode('split')}
                          >
                            <Columns2 size={11} /> 分屏
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="preview-mode-preview"
                          className={`seg-btn ${curMode === 'preview' ? 'active' : ''}`}
                          style={{ padding: '2px 7px', fontSize: 11 }}
                          onClick={() => setMode('preview')}
                        >
                          <Globe size={11} /> 预览
                        </button>
                      </div>
                    );
                  })()}

                  {activeTab.dirty && (
                    <button className="btn btn-primary btn-sm" onClick={() => saveTab(activeTab.id)}>
                      Save
                    </button>
                  )}
                </div>
              </div>
            )}

            <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              {!activeTab && (
                <div className="welcome-canvas">
                  {/* Minimal Architectural Workstation Header */}
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center', maxWidth: 560 }}>
                    <BrandLogo size={48} />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 21, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-bright)' }}>
                        MASTERBRAIN
                      </span>
                      <span className="pill pill-blue" style={{ fontSize: 10, height: 18 }}>
                        v{typeof __MASTERBRAIN_VERSION__ !== 'undefined' ? __MASTERBRAIN_VERSION__ : '2.1.3'}
                      </span>
                    </div>
                  </div>

                  {/* Instant Omnibox Command Trigger */}
                  <div
                    className="welcome-command-bar"
                    onClick={() => openEverywhere('all')}
                    role="button"
                    tabIndex={0}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                      <Search size={14} color="var(--text-secondary)" />
                      <span>搜索文件、类、符号或操作...</span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span className="kbd">{fmtShortcut('⇧⇧')}</span>
                    </span>
                  </div>

                  {/* 2x2 Primary Launch Modules */}
                  <div className="welcome-grid">
                    <button className="welcome-tile" data-testid="welcome-new-project-btn" onClick={() => setShowNewProject(true)}>
                      <div className="welcome-icon-well">
                        <Rocket size={15} color="var(--accent-text)" />
                      </div>
                      <span style={{ fontWeight: 600, fontSize: 12.5 }}>新建项目</span>
                    </button>

                    <button className="welcome-tile" onClick={() => openWorkspaceFolder()}>
                      <div className="welcome-icon-well">
                        <FolderOpen size={15} color="var(--yellow)" />
                      </div>
                      <span style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span style={{ fontWeight: 600, fontSize: 12.5 }}>打开工程</span>
                        <span className="kbd">{fmtShortcut('⌘O')}</span>
                      </span>
                    </button>

                    <button className="welcome-tile" data-testid="welcome-git-clone-btn" onClick={() => setShowGitClone(true)}>
                      <div className="welcome-icon-well">
                        <DownloadCloud size={15} color="var(--green-bright)" />
                      </div>
                      <span style={{ fontWeight: 600, fontSize: 12.5 }}>从 Git 克隆</span>
                    </button>

                    <button className="welcome-tile" onClick={() => openMigrate('auto')}>
                      <div className="welcome-icon-well">
                        <Layers size={15} color="var(--orange)" />
                      </div>
                      <span style={{ fontWeight: 600, fontSize: 12.5 }}>导入 IDE 配置</span>
                    </button>
                  </div>

                  {/* 3x2 Core Suites Quick-Access Grid */}
                  <div className="cyber-suite-strip">
                    <button className="cyber-suite-btn" onClick={() => openSingletonTab('database', 'Database')}>
                      <Database size={13} color="var(--orange)" />
                      <span>数据库</span>
                    </button>
                    <button className="cyber-suite-btn" onClick={() => openSingletonTab('compare', 'Beyond Compare')}>
                      <GitCompare size={13} color="var(--cyan)" />
                      <span>对比工具</span>
                    </button>
                    <button className="cyber-suite-btn" onClick={() => { setSettingsSection('maven'); setShowSettings(true); }}>
                      <Settings size={13} color="var(--accent-text)" />
                      <span>设置与 Maven</span>
                    </button>
                    <button className="cyber-suite-btn" onClick={() => setRunConfigModal({ open: true, createNew: true })}>
                      <Play size={13} color="var(--green-bright)" />
                      <span>运行配置</span>
                    </button>
                    <button className="cyber-suite-btn" onClick={() => setBottomTool('terminal')}>
                      <TermIcon size={13} color="var(--green-bright)" />
                      <span>终端</span>
                    </button>
                    <button
                      className="cyber-suite-btn"
                      style={{ color: 'var(--text-primary)' }}
                      onClick={() => setShowFeatureMatrix(true)}
                    >
                      <LayoutGrid size={13} color="var(--accent-text)" />
                      <span>全部功能</span>
                    </button>
                  </div>

                  {recentWorkspaces.length > 0 && (
                    <div
                      data-testid="welcome-recent-workspaces"
                      style={{
                        width: '100%',
                        maxWidth: 560,
                        border: '1px solid var(--border-strong)',
                        borderRadius: 8,
                        padding: '8px',
                        background: 'var(--bg-panel)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          marginBottom: 4,
                          padding: '0 6px 0 8px',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: 'var(--text-muted)',
                          }}
                        >
                          最近工程
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="welcome-clear-recent-btn"
                          style={{ height: 19, padding: '0 6px', fontSize: 10.5, color: 'var(--text-muted)' }}
                          onClick={() => clearRecentWorkspaces()}
                          title="清空最近打开的工程记录（不会删除磁盘上的任何项目文件）"
                        >
                          清空记录
                        </button>
                      </div>
                      {recentWorkspaces.slice(0, 5).map((w) => {
                        const rName = w.split(/[\\/]/).pop() || w;
                        return (
                          <div key={w} className="tree-row" style={{ height: 30, paddingLeft: 8 }} onClick={() => openWorkspaceFolder(w)}>
                            <span className="project-monogram" style={{ width: 18, height: 18, fontSize: 9, borderRadius: 4 }}>
                              {rName.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'PR'}
                            </span>
                            <span style={{ fontWeight: 500, fontSize: 12 }}>{rName}</span>
                            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '52%' }}>
                              {w}
                            </span>
                            <button
                              type="button"
                              className="recent-ws-remove"
                              data-testid="recent-workspace-remove-btn"
                              title="从最近工程列表中移除（不删除本地文件）"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeRecentWorkspace(w);
                              }}
                            >
                              <X size={11.5} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {activeTab?.kind === 'file' && (() => {
                if (activeTab.path?.toLowerCase().endsWith('.ipynb')) {
                  return (
                    <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>Loading Jupyter Notebook…</div>}>
                      <div style={{ flex: 1, minWidth: 0, height: '100%' }}>
                        <NotebookEditor
                          path={activeTab.path}
                          activePython={activePython}
                          onSaved={() => refreshGit()}
                          onToast={showToast}
                        />
                      </div>
                    </Suspense>
                  );
                }
                const prevCap = detectPreviewFlavor(activeTab.path, activeTab.language, activeTab.isBinary);
                const curPreviewMode: FilePreviewMode = prevCap ? (activeTab.previewMode || prevCap.defaultMode) : 'editor';
                const showCodePane = !activeTab.isBinary && curPreviewMode !== 'preview';
                const showPreviewPane = Boolean(prevCap) && (curPreviewMode === 'split' || curPreviewMode === 'preview');

                return (
                  <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>Loading Editor &amp; Preview…</div>}>
                    <div style={{ flex: 1, display: 'flex', minWidth: 0 }}>
                      {showCodePane && (
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <CodeEditor
                            path={activeTab.path!}
                            fileRelPath={activeTab.relPath || activeTab.title}
                            value={activeTab.content || ''}
                            language={activeTab.language || 'plaintext'}
                            theme={theme}
                            keymap={keymap}
                            aiProviderId={aiProviderId}
                            workspaceRoot={workspaceRoot}
                            inlineAiSignal={inlineAiSignal}
                            gutterRefreshNonce={gutterRefreshNonce}
                            fontSize={fontSize}
                            fontFamily={appState?.fontFamily}
                            lineHeight={appState?.lineHeight}
                            tabSize={tabSize}
                            insertSpaces={appState?.insertSpaces !== false}
                            wordWrap={appState?.wordWrap || 'off'}
                            minimap={!!appState?.minimap}
                            fontLigatures={appState?.fontLigatures !== false}
                            stickyScroll={appState?.stickyScroll !== false}
                            bracketColorization={appState?.bracketColorization !== false}
                            showLineNumbers={appState?.showLineNumbers !== false}
                            semanticHighlighting={appState?.semanticHighlighting !== false}
                            semanticVarColors={Boolean(appState?.semanticVarColors)}
                            roleHighlightEnabled={appState?.roleHighlightEnabled !== false}
                            roleHighlightStyle={(appState?.roleHighlightStyle as 'both' | 'gutter' | 'tint') || 'both'}
                            roleRules={resolvedRoleRules}
                            jumpLine={activeTab.jumpLine}
                            jumpCol={activeTab.jumpCol}
                            jumpNonce={activeTab.jumpNonce}
                            bookmarkedLines={activeFileBookmarks}
                            blameLines={blameLines}
                            showBlame={showBlame}
                            diagnostics={diagnostics}
                            onScrollChange={showPreviewPane ? setEditorScrollFrac : undefined}
                            onFormat={formatActiveFile}
                            onCompareClipboard={compareActiveWithClipboard}
                            onToggleBlame={() => setShowBlame((v) => !v)}
                            onOpenCommitDiff={handleOpenCommitDiff}
                            onShowFileDiff={() => {
                              if (activeTab.relPath) handleOpenGitDiff(activeTab.relPath, false);
                            }}
                            onShowFileHistory={() => {
                              if (activeTab.relPath) {
                                setGitHistoryFile(activeTab.relPath);
                                setGitLogSubTab('log');
                                setBottomTool('gitlog');
                              }
                            }}
                            onCompareFileRevision={() => {
                              if (activeTab.relPath) {
                                setGitCompareRevModal({
                                  open: true,
                                  repoRoot: gitStatus?.activeRepo || gitStatus?.root || '',
                                  targetPath: activeTab.relPath,
                                  isDir: false,
                                });
                              }
                            }}
                            onRunTarget={handleRunGutterTarget}
                            onExecuteInPythonConsole={handleExecuteInPythonConsole}
                            onOpenLocalHistory={() => {
                              if (activeTab.path) setShowHistory(true);
                            }}
                            onRevealInProject={() => {
                              setLeftTool('project');
                              setLocateTreeSignal((n) => n + 1);
                            }}
                            onRevealInOS={() => {
                              if (activeTab.path) {
                                api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: activeTab.path }) }).catch(() => {});
                              }
                            }}
                            onToggleWordWrap={async () => {
                              const nextWrap = (appState?.wordWrap || 'off') === 'on' ? 'off' : 'on';
                              setAppState((p: any) => ({ ...(p || {}), wordWrap: nextWrap }));
                              await api('/api/workspace/state', { method: 'POST', body: JSON.stringify({ wordWrap: nextWrap }) }).catch(() => {});
                            }}
                            onToggleMinimap={async () => {
                              const nextMm = !appState?.minimap;
                              setAppState((p: any) => ({ ...(p || {}), minimap: nextMm }));
                              await api('/api/workspace/state', { method: 'POST', body: JSON.stringify({ minimap: nextMm }) }).catch(() => {});
                            }}
                            onSendToJoyCode={async (prompt) => {
                              await handleActivateJoyCode();
                              if (prompt) setJoyCodePendingPrompt({ text: prompt, nonce: Date.now() });
                            }}
                            onToast={showToast}
                            onGoToDefinition={handleGoToDefinition}
                            onGoToImplementation={handleGoToImplementation}
                            onJumpToSymbols={handleJumpToSymbols}
                            onFileStructure={() => setShowFileStructure(true)}
                            onNavigateBack={navigateBack}
                            onNavigateForward={navigateForward}
                            onNextDiagnostic={handleNextDiagnostic}
                            onFindUsages={findUsagesForWord}
                            onRenameSymbol={(w) => setRenameTarget(w)}
                            onExecuteSQL={executeSQLFromEditor}
                            onChange={(val) => {
                              if (activeTab.path) setLastEditLoc({ path: activeTab.path, line: cursor.line || 1 });
                              setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, content: val, dirty: val !== t.savedContent } : t)));
                            }}
                            onSave={() => saveTab(activeTab.id)}
                            onCursorChange={(line, col, sel) => {
                              setCursor((prev) => (prev.line === line && prev.col === col ? prev : { line, col }));
                              setSelectedCode((prev) => (prev === sel ? prev : sel));
                            }}
                            onAIAction={(action, code) => {
                              setRightTool('ai');
                              setPendingAI({
                                action,
                                prompt: `Perform "${action}" on the selected code from ${activeTab.relPath}.`,
                                attachments: [{ kind: 'selection', title: activeTab.relPath || activeTab.title, path: activeTab.path, content: code }],
                              });
                            }}
                            onToggleBookmark={async (line) => {
                              const list = await api<BookmarkItem[]>('/api/bookmarks', {
                                method: 'POST',
                                body: JSON.stringify({ path: activeTab.path, line, label: `${activeTab.title} (L${line})` }),
                              });
                              setBookmarks(list || []);
                              showToast(`Bookmarked ${activeTab.title}:${line}`);
                            }}
                          />
                        </div>
                      )}

                      {activeTab.isBinary && !showPreviewPane && (
                        <div style={{ flex: 1, padding: 24, color: 'var(--text-secondary)' }}>
                          Binary file ({activeTab.title}). Use <b>Beyond Compare → Binary / Hex Compare</b> to inspect bytes.
                        </div>
                      )}

                      {showPreviewPane && prevCap && (
                        <LivePreviewPanel
                          flavor={prevCap.flavor}
                          filePath={activeTab.path}
                          relPath={activeTab.relPath || activeTab.title}
                          workspaceRoot={workspaceRoot}
                          content={activeTab.content || ''}
                          scrollFraction={editorScrollFrac}
                          onUpdateContent={(nextVal) => {
                            setTabs((prev) =>
                              prev.map((t) => (t.id === activeTab.id ? { ...t, content: nextVal, dirty: nextVal !== t.savedContent } : t))
                            );
                          }}
                          onJumpToLine={(ln) => {
                            const nonce = Date.now();
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.id === activeTab.id
                                  ? {
                                      ...t,
                                      previewMode: t.previewMode === 'preview' ? 'split' : t.previewMode,
                                      jumpLine: ln,
                                      jumpNonce: nonce,
                                    }
                                  : t
                              )
                            );
                          }}
                          onRunSnippet={(lang, code) => {
                            if (lang === 'sql') {
                              executeSQLFromEditor(code);
                            } else if (lang === 'http') {
                              createScratch('http', code);
                            } else {
                              setBottomTool('terminal');
                              setTermLaunch({ id: `md-${Date.now()}`, title: `MD · ${lang}`, cmd: code.trim() });
                            }
                          }}
                          onCreateHttpScratch={(httpText) => createScratch('http', httpText)}
                        />
                      )}

                      {!showPreviewPane && splitTab && splitTab.kind === 'file' && (
                        <div style={{ flex: 1, minWidth: 0, borderLeft: '1px solid var(--border-strong)' }}>
                          <CodeEditor
                            path={`${splitTab.path}#split`}
                            fileRelPath={splitTab.relPath || splitTab.title}
                            value={splitTab.content || ''}
                            language={splitTab.language || 'plaintext'}
                            theme={theme}
                            keymap={keymap}
                            fontSize={fontSize}
                            fontFamily={appState?.fontFamily}
                            lineHeight={appState?.lineHeight}
                            tabSize={tabSize}
                            insertSpaces={appState?.insertSpaces !== false}
                            wordWrap={appState?.wordWrap || 'off'}
                            minimap={!!appState?.minimap}
                            fontLigatures={appState?.fontLigatures !== false}
                            stickyScroll={appState?.stickyScroll !== false}
                            bracketColorization={appState?.bracketColorization !== false}
                            showLineNumbers={appState?.showLineNumbers !== false}
                            semanticHighlighting={appState?.semanticHighlighting !== false}
                            semanticVarColors={Boolean(appState?.semanticVarColors)}
                            roleHighlightEnabled={appState?.roleHighlightEnabled !== false}
                            roleHighlightStyle={(appState?.roleHighlightStyle as 'both' | 'gutter' | 'tint') || 'both'}
                            roleRules={resolvedRoleRules}
                            gutterRefreshNonce={gutterRefreshNonce}
                            onToggleBlame={() => setShowBlame((v) => !v)}
                            onOpenCommitDiff={handleOpenCommitDiff}
                            onShowFileDiff={() => {
                              if (splitTab.relPath) handleOpenGitDiff(splitTab.relPath, false);
                            }}
                            onShowFileHistory={() => {
                              if (splitTab.relPath) {
                                setGitHistoryFile(splitTab.relPath);
                                setGitLogSubTab('log');
                                setBottomTool('gitlog');
                              }
                            }}
                            onCompareFileRevision={() => {
                              if (splitTab.relPath) {
                                setGitCompareRevModal({
                                  open: true,
                                  repoRoot: gitStatus?.activeRepo || gitStatus?.root || '',
                                  targetPath: splitTab.relPath,
                                  isDir: false,
                                });
                              }
                            }}
                            onGoToDefinition={(w, ln, col, content) => handleGoToDefinition(w, ln, col, content, splitTab.path)}
                            onGoToImplementation={(w, ln, col, content) => handleGoToImplementation(w, ln, col, content, splitTab.path)}
                            onJumpToSymbols={handleJumpToSymbols}
                            onFileStructure={() => setShowFileStructure(true)}
                            onNavigateBack={navigateBack}
                            onNavigateForward={navigateForward}
                            onFindUsages={findUsagesForWord}
                            onRenameSymbol={(w) => setRenameTarget(w)}
                            onExecuteSQL={executeSQLFromEditor}
                            onChange={(val) => {
                              if (splitTab.path) setLastEditLoc({ path: splitTab.path, line: 1 });
                              setTabs((prev) => prev.map((t) => (t.id === splitTab.id ? { ...t, content: val, dirty: val !== t.savedContent } : t)));
                            }}
                            onSave={() => saveTab(splitTab.id)}
                          />
                        </div>
                      )}
                    </div>
                  </Suspense>
                );
              })()}

              {activeTab?.kind === 'webpreview' && (
                <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>Loading WebStorm Live Browser…</div>}>
                  <div style={{ flex: 1, display: 'flex', minWidth: 0 }}>
                    <LivePreviewPanel
                      flavor="browser"
                      workspaceRoot={workspaceRoot}
                      initialUrl={activeTab.previewUrl}
                    />
                  </div>
                </Suspense>
              )}

              {activeTab?.kind === 'diff' && (
                <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>Loading Diff Viewer…</div>}>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    {activeTab.onApplyModified && (
                      <div style={{ padding: '6px 12px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 12, fontWeight: 500 }}>{activeTab.title}</span>
                        <button className="btn btn-primary btn-sm" onClick={() => activeTab.onApplyModified?.(activeTab.diffModified || '')}>
                          <Check size={12} /> Apply Changes
                        </button>
                      </div>
                    )}
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <MonacoDiffView
                        original={activeTab.diffOriginal || ''}
                        modified={activeTab.diffModified || ''}
                        language={activeTab.language}
                        theme={theme}
                        fontSize={fontSize}
                        readOnly={!!activeTab.diffReadOnly}
                        onModifiedChange={(v) => setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, diffModified: v } : t)))}
                      />
                    </div>
                  </div>
                </Suspense>
              )}

              {activeTab?.kind === 'compare' && (
                <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>Loading Beyond Compare…</div>}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <BeyondComparePanel
                      workspaceRoot={workspaceRoot}
                      initialLeftPath={compareSeed?.path}
                      initialLeftText={compareSeed?.text}
                      initialIsDir={compareSeed?.isDir}
                      theme={theme}
                      fontSize={fontSize}
                    />
                  </div>
                </Suspense>
              )}

              {activeTab?.kind === 'database' && (
                <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>Loading Database Client…</div>}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <DatabasePanel
                      workspaceRoot={workspaceRoot}
                      refreshKey={pluginRefreshKey}
                      theme={theme}
                      fontSize={fontSize}
                      pendingSql={pendingDbSql}
                      onPendingSqlHandled={() => setPendingDbSql(null)}
                      onActiveConnectionChange={(id, name) => setActiveDb({ id, name })}
                      onOpenGeneratedCode={(filename, code) => {
                        const ext = filename.split('.').pop() || 'txt';
                        createScratch(ext, code, filename);
                      }}
                      onSendToCompare={(ddlText) => {
                        setCompareSeed({ text: ddlText, isDir: false });
                        openSingletonTab('compare', 'Beyond Compare');
                      }}
                      onAISqlRequest={(schema, naturalPrompt) =>
                        runOneShotAI('sql', naturalPrompt, [{ kind: 'db-schema', title: 'Database Schema', content: schema }])
                      }
                    />
                  </div>
                </Suspense>
              )}
            </div>
          </div>

          {/* Bottom Tool Window Island */}
          {bottomTool && (
            <>
              <div
                className={`resizer-h ${resizingSide === 'bottom' ? 'dragging' : ''}`}
                title="拖动调整高度 · 双击重置默认"
                onMouseDown={(e) => startResize('bottom', e)}
                onDoubleClick={() => resetPanelSize('bottom')}
              />
              <div className="bottom-panel" style={{ height: bottomHeight }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 8px', height: 32, borderBottom: '1px solid var(--border)' }}>
                  <div className="segmented">
                    <button className={`seg-btn ${bottomTool === 'terminal' ? 'active' : ''}`} onClick={() => setBottomTool('terminal')}>Terminal</button>
                    <button className={`seg-btn ${bottomTool === 'pyconsole' ? 'active' : ''}`} data-testid="bottom-tab-pyconsole" onClick={() => setBottomTool('pyconsole')}>Python Console</button>
                    <button className={`seg-btn ${bottomTool === 'tests' ? 'active' : ''}`} data-testid="bottom-tab-tests" onClick={() => setBottomTool('tests')}>Tests</button>
                    <button className={`seg-btn ${bottomTool === 'problems' ? 'active' : ''}`} onClick={() => setBottomTool('problems')}>
                      Problems {diagnostics.length > 0 && <span className={`pill ${diagnostics.some((d) => d.severity === 'error') ? 'pill-red' : 'pill-orange'}`}>{diagnostics.length}</span>}
                    </button>
                    <button className={`seg-btn ${bottomTool === 'usages' ? 'active' : ''}`} onClick={() => setBottomTool('usages')}>
                      Usages {usages.items.length > 0 && <span className="pill pill-blue">{usages.items.length}</span>}
                    </button>
                    {inlineSqlResult && (
                      <button className={`seg-btn ${bottomTool === 'sqlresult' ? 'active' : ''}`} onClick={() => setBottomTool('sqlresult')}>
                        SQL Result {inlineSqlResult.result?.isSelect && <span className="pill pill-green">{inlineSqlResult.result.rowCount}</span>}
                      </button>
                    )}
                    <button className={`seg-btn ${bottomTool === 'todo' ? 'active' : ''}`} onClick={() => { setBottomTool('todo'); scanTodos(); }}>
                      TODO {todos.length > 0 && <span className="pill">{todos.length}</span>}
                    </button>
                    <button className={`seg-btn ${bottomTool === 'gitlog' ? 'active' : ''}`} onClick={() => setBottomTool('gitlog')}>Git</button>
                    <button className={`seg-btn ${bottomTool === 'ports' ? 'active' : ''}`} onClick={() => { setBottomTool('ports'); loadPorts(); }}>
                      Ports {ports.length > 0 && <span className="pill">{ports.length}</span>}
                    </button>
                    <button className={`seg-btn ${bottomTool === 'run' ? 'active' : ''}`} onClick={() => setBottomTool('run')}>
                      Run {runLog.running && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--green-bright)' }} />}
                    </button>
                  </div>
                  <button className="btn btn-ghost btn-sm" onClick={() => setBottomTool(null)}><X size={13} /></button>
                </div>
                <div style={{ flex: 1, minHeight: 0 }}>
                  {(terminalVisited || bottomTool === 'terminal') && (
                    <div style={{ display: bottomTool === 'terminal' ? 'block' : 'none', height: '100%' }}>
                      <Suspense fallback={<div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>Starting Terminal…</div>}>
                        <TerminalPanel
                          workspaceRoot={workspaceRoot}
                          theme={theme}
                          externalLaunch={termLaunch}
                          onExternalHandled={() => setTermLaunch(null)}
                          onClosePanel={() => setBottomTool(null)}
                          onOpenPythonConsole={() => setBottomTool('pyconsole')}
                        />
                      </Suspense>
                    </div>
                  )}
                  {bottomTool === 'pyconsole' && (
                    <Suspense fallback={<div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>Starting Python Console &amp; SciView…</div>}>
                      <PythonConsolePanel
                        workspaceRoot={workspaceRoot}
                        activePython={activePython}
                        pendingCode={pyConsolePending}
                      />
                    </Suspense>
                  )}
                  {bottomTool === 'tests' && (
                    <Suspense fallback={<div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>Loading Visual Test Runner…</div>}>
                      <TestRunnerPanel
                        workspaceRoot={workspaceRoot}
                        activePython={activePython}
                        pendingRun={testRunnerPending}
                        onJumpToFile={(p, ln) => openFile(p, ln)}
                      />
                    </Suspense>
                  )}
                  {bottomTool === 'problems' && (
                    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                      <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <span>
                          Diagnostics — {activeTab?.kind === 'file' ? activeTab.relPath : workspaceName}
                          {compileStatus?.summary ? ` · ${compileStatus.summary}` : ''}
                        </span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {workspaceRoot && (
                            <button className="btn btn-sm" disabled={compileStatus?.busy} onClick={() => triggerProjectCompile(undefined, false)}>
                              <Hammer size={11} color="var(--green-bright)" /> {compileStatus?.busy ? '编译中...' : 'Build Project'}
                            </button>
                          )}
                          <button className="btn btn-ghost btn-sm" disabled={!activeTab?.path} onClick={() => activeTab?.path && runDiagnostics(activeTab.path, activeTab.content)}>
                            <RefreshCw size={11} /> Re-Check
                          </button>
                        </div>
                      </div>
                      <div style={{ flex: 1, overflow: 'auto', padding: '4px 2px' }}>
                        {diagnostics.map((d, i) => (
                          <div
                            key={i}
                            className="tree-row"
                            style={{ height: 28, paddingLeft: 8 }}
                            onClick={() => openFile(d.path, d.line)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setProblemsCtxMenu({
                                x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                                y: Math.max(8, Math.min(e.clientY, window.innerHeight - 160)),
                                path: d.path,
                                line: d.line,
                                text: `[${d.severity}] ${d.relPath}:${d.line} ${d.message}`,
                              });
                            }}
                          >
                            {d.severity === 'error' ? <AlertCircle size={13} color="var(--red)" /> : <AlertTriangle size={13} color="var(--orange)" />}
                            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.message}</span>
                            <span className="pill">{d.source}</span>
                            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>:{d.line}:{d.column}</span>
                            <button
                              className="btn btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRightTool('ai');
                                setPendingAI({
                                  action: 'refactor',
                                  prompt: `Fix this ${d.severity} at line ${d.line} of ${d.relPath}: "${d.message}" (${d.source}). Return the fixed code.`,
                                  attachments: activeTab?.kind === 'file' ? [{ kind: 'file', title: activeTab.relPath || activeTab.title, path: activeTab.path, content: activeTab.content || '' }] : [],
                                });
                              }}
                            >
                              <Sparkles size={11} color="var(--accent-text)" /> AI Fix
                            </button>
                          </div>
                        ))}
                        {diagnostics.length === 0 && (
                          <div style={{ padding: 14, color: 'var(--green-bright)', fontSize: 12 }}>
                            ✓ No problems detected in active file.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {bottomTool === 'usages' && (
                    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                      <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <span>
                          Usages of <code className="mono" style={{ color: 'var(--accent-text)', fontWeight: 600 }}>{usages.word || '(place cursor on symbol & press Alt+F7)'}</code>
                          {usages.items.length > 0 ? ` — ${usages.items.length} hit(s)` : ''}
                        </span>
                        {usages.word && (
                          <button className="btn btn-sm" onClick={() => setRenameTarget(usages.word)}>
                            Rename "{usages.word}" (⇧F6)
                          </button>
                        )}
                      </div>
                      <div style={{ flex: 1, overflow: 'auto', padding: '4px 2px' }}>
                        {usages.items.map((u, i) => (
                          <div key={`${u.path}-${u.line}-${i}`} className="tree-row" style={{ height: 27, paddingLeft: 8 }} onClick={() => openFile(u.path, u.line)}>
                            <span className={`pill ${u.kind === 'definition' ? 'pill-green' : 'pill-blue'}`} style={{ width: 34, justifyContent: 'center' }}>
                              {u.kind === 'definition' ? 'DEF' : 'USE'}
                            </span>
                            <span className="mono" style={{ fontSize: 11, color: 'var(--cyan)', flexShrink: 0 }}>{u.relPath}:{u.line}</span>
                            <span className="mono" style={{ flex: 1, fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.preview}</span>
                          </div>
                        ))}
                        {usages.items.length === 0 && (
                          <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
                            光标置于符号上按 <b>Alt+F7</b> 查找引用
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {bottomTool === 'sqlresult' && inlineSqlResult && (
                    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                      <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                          <span className="pill pill-orange">{inlineSqlResult.dbName}</span>
                          {inlineSqlResult.result && (
                            <>
                              <span className="pill pill-green">
                                {inlineSqlResult.result.isSelect ? `${inlineSqlResult.result.rowCount} row(s)` : inlineSqlResult.result.message}
                              </span>
                              <span className="pill mono">{inlineSqlResult.result.durationMs}ms</span>
                            </>
                          )}
                          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {inlineSqlResult.sql}
                          </span>
                        </div>
                        <button
                          className="btn btn-sm"
                          onClick={() => {
                            setPendingDbSql({ id: Date.now(), sql: inlineSqlResult.sql });
                            openSingletonTab('database', 'Database');
                          }}
                        >
                          <Database size={11} color="var(--orange)" /> Open in Database
                        </button>
                      </div>
                      {inlineSqlResult.error && (
                        <div style={{ padding: 10, color: 'var(--red)', fontSize: 12 }}>{inlineSqlResult.error}</div>
                      )}
                      {inlineSqlResult.busy && (
                        <div style={{ padding: 12, color: 'var(--text-secondary)', fontSize: 12 }}>Executing SQL...</div>
                      )}
                      {inlineSqlResult.result?.isSelect && (
                        <div style={{ flex: 1, overflow: 'auto' }}>
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th style={{ width: 34 }}>#</th>
                                {inlineSqlResult.result.columns.map((c: string) => <th key={c}>{c}</th>)}
                              </tr>
                            </thead>
                            <tbody>
                              {inlineSqlResult.result.rows.map((row: any[], ri: number) => (
                                <tr key={ri}>
                                  <td style={{ color: 'var(--text-muted)' }}>{ri + 1}</td>
                                  {row.map((v: any, ci: number) => (
                                    <td key={ci}>{v === null ? <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>NULL</span> : String(v)}</td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                  {bottomTool === 'todo' && (
                    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                      <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div className="segmented">
                          {['ALL', 'TODO', 'FIXME', 'BUG', 'HACK'].map((tag) => (
                            <button key={tag} className={`seg-btn ${todoTagFilter === tag ? 'active' : ''}`} onClick={() => setTodoTagFilter(tag)}>{tag}</button>
                          ))}
                        </div>
                        <button className="btn btn-ghost btn-sm" onClick={scanTodos}><RefreshCw size={12} /> Rescan Workspace</button>
                      </div>
                      <div style={{ flex: 1, overflow: 'auto', padding: '4px 2px' }}>
                        {todos
                          .filter((t) => todoTagFilter === 'ALL' || t.tag === todoTagFilter)
                          .map((t, i) => (
                            <div key={i} className="tree-row" style={{ height: 27, paddingLeft: 8 }} onClick={() => openFile(t.path, t.line)}>
                              <span className={`pill ${t.tag === 'FIXME' || t.tag === 'BUG' ? 'pill-red' : t.tag === 'HACK' ? 'pill-orange' : 'pill-blue'}`}>{t.tag}</span>
                              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.text || '(no comment text)'}</span>
                              <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{t.relPath}:{t.line}</span>
                            </div>
                          ))}
                        {todos.length === 0 && (
                          <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
                            No TODO / FIXME / BUG / HACK comments found in workspace.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {bottomTool === 'gitlog' && (
                    <Suspense fallback={null}>
                      <GitLogPanel
                        key={gitStatus?.activeRepo || workspaceRoot}
                        workspaceRoot={workspaceRoot}
                        fileFilter={gitHistoryFile}
                        initialSubTab={gitLogSubTab}
                        consoleEntries={gitConsoleEntries}
                        onClearConsole={() => setGitConsoleEntries([])}
                        onClearFileFilter={() => setGitHistoryFile('')}
                        onRefreshGit={refreshGit}
                        onBeforeGitReadOrMutate={flushDirtyTabsForGit}
                        onAfterWorkingTreeChanged={syncOpenTabsWithDisk}
                        onOpenCommitFileDiff={handleOpenCommitDiff}
                        onOpenStashFileDiff={handleOpenStashFileDiff}
                        onOpenConflictResolver={handleOpenConflictResolver}
                        onCompareBranch={(target) => setCompareBranchTarget(target)}
                        onAICodeReview={(diff, title) => {
                          setRightTool('ai');
                          setPendingAI({ action: 'code-review', prompt: `Code review for ${title}`, attachments: [{ kind: 'git-diff', title, content: diff }] });
                        }}
                      />
                    </Suspense>
                  )}
                  {bottomTool === 'ports' && (
                    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                      <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <span>监听端口 ({ports.length})</span>
                        <button className="btn btn-ghost btn-sm" onClick={loadPorts}><RefreshCw size={11.5} /> 刷新</button>
                      </div>
                      <div style={{ flex: 1, overflow: 'auto' }}>
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th style={{ width: 90 }}>Port</th>
                              <th style={{ width: 70 }}>Proto</th>
                              <th>Bind Address</th>
                              <th style={{ width: 90 }}>PID</th>
                              <th>Process</th>
                              <th style={{ width: 90, textAlign: 'right' }}>Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {ports.map((p) => (
                              <tr key={`${p.port}-${p.pid}`}>
                                <td style={{ color: 'var(--cyan)', fontWeight: 700 }}>:{p.port}</td>
                                <td>{p.protocol}</td>
                                <td style={{ color: 'var(--text-secondary)' }}>{p.address || '*'}</td>
                                <td>{p.pid || '—'}</td>
                                <td>{p.process || '—'}</td>
                                <td style={{ textAlign: 'right' }}>
                                  {p.pid > 1 && (
                                    <button
                                      className="btn btn-danger btn-sm"
                                      style={{ padding: '1px 7px' }}
                                      onClick={async () => {
                                        const ok = await showConfirm({
                                          title: '释放端口并终止进程',
                                          message: `确定要终止监听端口 :${p.port} 的进程 ${p.process || p.pid} (PID: ${p.pid}) 吗？`,
                                          confirmText: '终止进程',
                                          danger: true,
                                        });
                                        if (!ok) return;
                                        try {
                                          await api('/api/system/kill-port', { method: 'POST', body: JSON.stringify({ pid: p.pid }) });
                                          showToast(`Stopped PID ${p.pid} (:${p.port})`);
                                          setTimeout(loadPorts, 400);
                                        } catch (e: any) {
                                          showToast(`Kill failed: ${e.message}`);
                                        }
                                      }}
                                    >
                                      Kill
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {ports.length === 0 && (
                          <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
                            暂无监听端口
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {bottomTool === 'run' && (
                    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                      <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <span style={{ fontWeight: 500 }}>{runLog.title} {runLog.running ? '· Running...' : ''}</span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {runLog.running && (
                            <button className="btn btn-danger btn-sm" onClick={() => {
                              runAbortRef.current?.abort();
                              api(`/api/run/stop?taskId=${runLog.taskId}`, { method: 'POST' });
                            }}><Square size={11} /> Stop</button>
                          )}
                          <button className="btn btn-ghost btn-sm" onClick={() => setRunLog((p) => ({ ...p, text: '' }))}>Clear</button>
                        </div>
                      </div>
                      <div
                        className="mono selectable"
                        data-testid="run-console-output"
                        style={{ flex: 1, overflow: 'auto', padding: 10, fontSize: 12, lineHeight: 1.5, background: 'var(--bg-editor)' }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setRunConsoleCtxMenu({
                            x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                            y: Math.max(8, Math.min(e.clientY, window.innerHeight - 190)),
                          });
                        }}
                      >
                        {runLog.text
                          ? runLog.text.split('\n').map(renderRunOutputLine)
                          : <span style={{ color: 'var(--text-muted)' }}>暂无运行输出</span>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Run Console & Problems Right-Click Menus */}
        {runConsoleCtxMenu && (
          <div
            className="context-menu"
            data-testid="run-console-context-menu"
            style={{ left: runConsoleCtxMenu.x, top: runConsoleCtxMenu.y, minWidth: 205 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(window.getSelection()?.toString() || runLog.text).catch(() => {}); setRunConsoleCtxMenu(null); showToast('已复制运行输出'); }}>
              <span>Copy Output</span>
            </div>
            <div className="ctx-item" onClick={() => { setRunLog((p) => ({ ...p, text: '' })); setRunConsoleCtxMenu(null); }}>
              <span>Clear All</span>
            </div>
            <div className="ctx-sep" />
            <div
              className="ctx-item"
              onClick={() => {
                setRunConsoleCtxMenu(null);
                setRightTool('ai');
                setPendingAI({
                  action: 'bugs',
                  prompt: 'Analyze the following execution output / stacktrace and explain the root cause and fix:\n\n' + runLog.text.slice(-5000),
                  attachments: [],
                });
              }}
            >
              <span style={{ color: 'var(--cyan)' }}>✦ AI Analyze Output / Stacktrace</span>
            </div>
          </div>
        )}
        {problemsCtxMenu && (
          <div
            className="context-menu"
            data-testid="problems-context-menu"
            style={{ left: problemsCtxMenu.x, top: problemsCtxMenu.y, minWidth: 210 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ctx-item" onClick={() => { const p = problemsCtxMenu; setProblemsCtxMenu(null); openFile(p.path, p.line); }}>
              <span>Jump to Source (Line {problemsCtxMenu.line})</span>
            </div>
            <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(problemsCtxMenu.text).catch(() => {}); setProblemsCtxMenu(null); showToast('已复制诊断信息'); }}>
              <span>Copy Problem Description</span>
            </div>
            <div className="ctx-sep" />
            <div
              className="ctx-item"
              onClick={() => {
                const p = problemsCtxMenu;
                setProblemsCtxMenu(null);
                setRightTool('ai');
                setPendingAI({ action: 'refactor', prompt: `Fix this diagnostic issue:\n${p.text}`, attachments: [] });
              }}
            >
              <span style={{ color: 'var(--cyan)' }}>✦ AI Quick Fix</span>
            </div>
          </div>
        )}

        {/* Right Island */}
        {rightTool && (
          <>
            <div
              className={`resizer-v ${resizingSide === 'right' ? 'dragging' : ''}`}
              title="拖动调整宽度 · 双击重置默认"
              onMouseDown={(e) => startResize('right', e)}
              onDoubleClick={() => resetPanelSize('right')}
            />
            <div className="side-panel" style={{ width: rightWidth }}>
              {rightTool === 'ai' && (
                <Suspense fallback={null}>
                  <AiAssistantPanel
                    workspaceRoot={workspaceRoot}
                    activeFile={activeTab?.kind === 'file' ? {
                      path: activeTab.path!,
                      relPath: activeTab.relPath || activeTab.title,
                      content: activeTab.content || '',
                      language: activeTab.language || 'plaintext',
                    } : undefined}
                    selectedCode={selectedCode}
                    activeDbConnectionId={activeDb?.id}
                    activeDbName={activeDb?.name}
                    pendingRequest={pendingAI}
                    onClearPending={() => setPendingAI(null)}
                    onProviderSelected={setAiProviderId}
                    onOpenVisualReview={(plan, initialPath, summary) => {
                      setVisualAiReview({ open: true, plan, initialPath, summary });
                    }}
                    onVisualPlanApplied={handleVisualPlanApplied}
                    onVisualRollback={handleVisualRollback}
                    onTriggerInlineEdit={() => setInlineAiSignal((n) => n + 1)}
                    onPreviewDiffApply={(newCode, title) => {
                      if (!activeTab || activeTab.kind !== 'file') return;
                      const targetTabId = activeTab.id;
                      const targetPath = activeTab.path!;
                      openDiffTab({
                        id: `diff:ai:${Date.now()}`,
                        title,
                        original: activeTab.content || '',
                        modified: newCode,
                        language: activeTab.language,
                        readOnly: false,
                        onApplyModified: async (applied) => {
                          setTabs((prev) => prev.map((t) => (t.id === targetTabId ? { ...t, content: applied, dirty: true } : t)));
                          await api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path: targetPath, content: applied }) });
                          setTabs((prev) => prev.map((t) => (t.id === targetTabId ? { ...t, savedContent: applied, dirty: false } : t)));
                          setActiveTabId(targetTabId);
                          runDiagnostics(targetPath, applied);
                          showToast('Applied AI diff and saved!');
                          refreshGit();
                        },
                      });
                    }}
                    onOpenInteractiveCLI={(cmd, title) => {
                      setBottomTool('terminal');
                      setTermLaunch({ id: `cli-${Date.now()}`, title, cmd });
                    }}
                  />
                </Suspense>
              )}
              {rightTool === 'toolchain' && (
                <Suspense fallback={null}>
                  <MavenPythonPanel
                    workspaceRoot={workspaceRoot}
                    activeFilePath={activeTab?.kind === 'file' ? activeTab.path : undefined}
                    skipTests={skipTests}
                    onToggleSkipTests={() => setSkipTests((v) => !v)}
                    activePython={activePython}
                    onActivePythonChange={setActivePython}
                    onRunCommand={runCommand}
                    onMavenLoaded={setMavenProjects}
                    onPythonLoaded={setPythonInfo}
                    onOpenPythonConsole={() => setBottomTool('pyconsole')}
                    onOpenTestRunner={(fw) => {
                      setBottomTool('tests');
                      setTestRunnerPending({ framework: fw || 'pytest', nonce: Date.now() });
                    }}
                  />
                </Suspense>
              )}
              {typeof rightTool === 'string' && rightTool.startsWith('plugin:') && (() => {
                const pid = rightTool.slice('plugin:'.length);
                const plug = installedPlugins.find((p) => p.id === pid);
                if (!plug) return null;
                return (
                  <Suspense fallback={<div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>Loading Plugin Tool Window…</div>}>
                    <PluginToolWindowHost
                      plugin={plug}
                      workspaceRoot={workspaceRoot}
                      activeTheme={theme}
                      activeTab={activeTab}
                      selectedText={selectedCode}
                      pendingPrompt={joyCodePendingPrompt}
                      onOpenDiff={(chg) => {
                        openDiffTab({
                          id: `diff:plugin:${chg.id}`,
                          title: `JoyCode Diff: ${chg.path}`,
                          original: chg.original,
                          modified: chg.proposed,
                          language: chg.language,
                          readOnly: true,
                        });
                      }}
                      onFilesChanged={() => {
                        refreshGit();
                        syncOpenTabsWithDisk();
                      }}
                      onToast={showToast}
                    />
                  </Suspense>
                );
              })()}
            </div>
          </>
        )}

        {/* Cyber-Minimalist Labeled Right Activity Dock (with Dynamic JetBrains Plugin Tool Windows!) */}
        <div className="ide-rail ide-rail-right">
          <button className={`rail-btn ${rightTool === 'ai' ? 'active' : ''}`} title="AI 原生编程工作台 (DeepSeek / 豆包 / MiniMax / Claude / Codex / Antigravity)" onClick={() => setRightTool(rightTool === 'ai' ? null : 'ai')}>
            <Sparkles size={15.5} />
            <span className="rail-label">AI智脑</span>
          </button>
          <button className={`rail-btn ${rightTool === 'toolchain' ? 'active' : ''}`} data-testid="right-rail-toolchain-btn" title="Maven / Gradle / Python / npm 构建与工具链" onClick={() => setRightTool(rightTool === 'toolchain' ? null : 'toolchain')}>
            <Hammer size={15.5} />
            <span className="rail-label">构建</span>
          </button>
          <button className={`rail-btn ${activeTab?.kind === 'database' ? 'active' : ''}`} title="Database Client (MySQL / PostgreSQL / SQLite)" onClick={() => openSingletonTab('database', 'Database')}>
            <Database size={15.5} />
            <span className="rail-label">数据库</span>
          </button>
          <button className={`rail-btn ${activeTab?.kind === 'compare' ? 'active' : ''}`} title="Beyond Compare 文件/文件夹/Hex对比套件" onClick={() => openSingletonTab('compare', 'Beyond Compare')}>
            <GitCompare size={15.5} />
            <span className="rail-label">对比</span>
          </button>
          <button
            className={`rail-btn ${activeTab?.kind === 'webpreview' ? 'active' : ''}`}
            data-testid="right-rail-webpreview-btn"
            title="WebStorm 内置浏览器与实时预览 (HTML / CSS / JS / DevServer / Markdown)"
            onClick={() => openSingletonTab('webpreview', 'Web Preview')}
          >
            <Globe size={15.5} />
            <span className="rail-label">预览</span>
          </button>

          {dockableRightPlugins.length > 0 && <div className="rail-sep" />}
          {dockableRightPlugins.slice(0, 6).map((plug) => {
            const key: RightTool = `plugin:${plug.id}`;
            const label = (plug.toolWindows?.[0]?.title || plug.name).slice(0, 7);
            return (
              <button
                key={plug.id}
                data-testid={`right-rail-plugin-${plug.id}`}
                className={`rail-btn ${rightTool === key ? 'active' : ''}`}
                title={`${plug.name}${plug.hasWebView ? ' (JCEF 原版界面)' : ' (JetBrains 插件工具窗口)'}`}
                onClick={() => setRightTool(rightTool === key ? null : key)}
              >
                {plug.iconDataUrl ? (
                  <img src={plug.iconDataUrl} alt="" style={{ width: 16, height: 16, borderRadius: 4 }} />
                ) : (
                  <Puzzle size={15} color="#ff8a6b" />
                )}
                <span className="rail-label">{label}</span>
              </button>
            );
          })}

          <div className="rail-sep" />

          <button className={`rail-btn ${showFeatureMatrix ? 'active' : ''}`} title="全景功能中心 (分类查找全部 30+ 功能)" onClick={() => setShowFeatureMatrix(true)}>
            <LayoutGrid size={15} />
            <span className="rail-label">全景</span>
          </button>
        </div>
      </div>

      {/* ==================== AUTHENTIC INTELLIJ / PYCHARM STATUS BAR ==================== */}
      <div className="ide-statusbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {gitStatus?.isRepo && (
            <span
              className="status-pill"
              data-testid="status-git-branch-pill"
              onClick={() => setShowVcsPopup(true)}
              title="Git Branch & VCS Operations Popup (Alt+`)"
            >
              <GitBranch size={11} color="var(--cyan)" /> {gitStatus.branch || 'HEAD'}
            </span>
          )}
          <span className="status-pill" onClick={() => setShowRecentFiles(true)} title="Recent Files & Tool Windows (⌘E)">
            <Clock size={11} /> Recent (⌘E)
          </span>
          <span className="status-pill" onClick={() => setBottomTool('problems')} title="Active File Diagnostics (Alt+6)">
            <AlertCircle size={11} color={diagnostics.some((d) => d.severity === 'error') ? 'var(--red)' : 'var(--text-muted)'} />
            {diagnostics.filter((d) => d.severity === 'error').length}
            <AlertTriangle size={11} color={diagnostics.some((d) => d.severity === 'warning') ? 'var(--orange)' : 'var(--text-muted)'} />
            {diagnostics.filter((d) => d.severity === 'warning').length}
          </span>
          <span className="status-pill" onClick={() => handleAction('open-doctor')} title="Environment Doctor & Multi-IDE Compatibility (.idea / .vscode / Eclipse)">
            <ShieldCheck size={11} color="var(--green-bright)" /> Doctor
          </span>
          <span className="status-pill" onClick={() => openMigrate('auto')} title="一键导入 IntelliJ / VS Code / Eclipse 配置与插件">
            <Layers size={11} color="var(--accent-text)" /> Migrate
          </span>
          {(() => {
            const formats: string[] = [];
            if (ideaInfo?.hasIdeaDir) formats.push('.idea');
            if (ecosystem?.vscode?.hasVSCodeDir || ecosystem?.vscode?.workspaceFiles?.length) formats.push('VS Code');
            if (ecosystem?.eclipse?.hasEclipseProject || ecosystem?.eclipse?.hasClasspath) formats.push('Eclipse');
            if (!formats.length) return null;
            return (
              <span
                className="status-pill"
                data-testid="status-ide-formats-pill"
                onClick={() => { setPluginsTab('plugins'); setLeftTool('plugins'); }}
                title={`Detected IDE formats: ${formats.join(', ')} (点击查看或同步 .idea 配置)`}
              >
                {formats.join(' · ')}
              </span>
            );
          })()}
          {runLog.running && (
            <span className="status-pill" style={{ color: 'var(--green-bright)' }} onClick={() => setBottomTool('run')}>
              ● Running: {runLog.title}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {activeTab?.kind === 'file' && !activeTab.isBinary && (
            <>
              <span className="status-pill mono" data-testid="status-line-col-pill" onClick={goToLinePrompt} title="Go to Line:Column (⌘L)">
                {cursor.line}:{cursor.col}
              </span>

              {/* Interactive Line Separator (LF / CRLF) Switcher */}
              <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                <span
                  className="status-pill mono"
                  data-testid="status-eol-pill"
                  onClick={() => setStatusPopover((cur) => (cur === 'eol' ? null : 'eol'))}
                  title="Line Separator (点击切换 LF / CRLF)"
                >
                  {activeTab.eol || 'LF'}
                </span>
                {statusPopover === 'eol' && (
                  <div
                    className="context-menu"
                    data-testid="status-eol-popover"
                    style={{ position: 'fixed', right: 320, bottom: 28, minWidth: 185, zIndex: 920 }}
                  >
                    <div style={{ padding: '4px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)' }}>
                      Line Separator
                    </div>
                    {(['LF', 'CRLF'] as const).map((eolOpt) => (
                      <div
                        key={eolOpt}
                        className="ctx-item"
                        data-testid={`status-eol-${eolOpt}`}
                        onClick={() => {
                          setStatusPopover(null);
                          changeActiveFileEol(eolOpt);
                        }}
                      >
                        <span>{(activeTab.eol || 'LF') === eolOpt ? '✓ ' : ''}{eolOpt}</span>
                        <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                          {eolOpt === 'LF' ? 'Unix / macOS (\\n)' : 'Windows (\\r\\n)'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Interactive File Encoding Switcher (UTF-8 / GBK / GB18030 / UTF-16 / ISO-8859-1) */}
              <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                <span
                  className="status-pill mono"
                  data-testid="status-encoding-pill"
                  onClick={() => setStatusPopover((cur) => (cur === 'encoding' ? null : 'encoding'))}
                  title="File Encoding (兼容 .idea/encodings.xml · 点击重新加载或转换编码)"
                >
                  {activeTab.encoding || 'UTF-8'}
                </span>
                {statusPopover === 'encoding' && (
                  <div
                    className="context-menu"
                    data-testid="status-encoding-popover"
                    style={{ position: 'fixed', right: 240, bottom: 28, minWidth: 235, zIndex: 920 }}
                  >
                    <div style={{ padding: '4px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)' }}>
                      File Encoding ({activeTab.encoding || 'UTF-8'})
                    </div>
                    {['UTF-8', 'UTF-8-BOM', 'GBK', 'GB18030', 'UTF-16LE', 'UTF-16BE', 'ISO-8859-1'].map((enc) => (
                      <div key={enc} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '3px 8px', gap: 6, fontSize: 11.5 }}>
                        <span className="mono" style={{ fontWeight: (activeTab.encoding || 'UTF-8') === enc ? 700 : 400, color: (activeTab.encoding || 'UTF-8') === enc ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                          {(activeTab.encoding || 'UTF-8') === enc ? '✓ ' : ''}{enc}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid={`encoding-reload-${enc}`}
                            style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                            onClick={() => { setStatusPopover(null); changeActiveFileEncoding(enc, 'reload'); }}
                          >
                            Reload
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            data-testid={`encoding-convert-${enc}`}
                            style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                            onClick={() => { setStatusPopover(null); changeActiveFileEncoding(enc, 'convert'); }}
                          >
                            Convert
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Interactive Indentation Switcher (Spaces / Tabs & Tab Size) */}
              <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                <span
                  className="status-pill mono"
                  data-testid="status-indent-pill"
                  onClick={() => setStatusPopover((cur) => (cur === 'indent' ? null : 'indent'))}
                  title="Indentation (兼容 .idea/codeStyles & .editorconfig · 点击切换 Spaces/Tabs)"
                >
                  {appState?.insertSpaces === false ? `Tabs: ${tabSize}` : `Spaces: ${tabSize}`}
                </span>
                {statusPopover === 'indent' && (
                  <div
                    className="context-menu"
                    data-testid="status-indent-popover"
                    style={{ position: 'fixed', right: 180, bottom: 28, minWidth: 205, zIndex: 920 }}
                  >
                    <div style={{ padding: '4px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)' }}>
                      Indent &amp; Tab Width
                    </div>
                    {[2, 4, 8].map((sz) => (
                      <div
                        key={`sp-${sz}`}
                        className="ctx-item"
                        data-testid={`status-indent-spaces-${sz}`}
                        onClick={async () => {
                          setStatusPopover(null);
                          setTabSize(sz);
                          await updateHighlightConfig({ tabSize: sz, insertSpaces: true });
                        }}
                      >
                        <span>{appState?.insertSpaces !== false && tabSize === sz ? '✓ ' : ''}Indent Using Spaces: {sz}</span>
                      </div>
                    ))}
                    <div className="ctx-sep" />
                    {[2, 4, 8].map((sz) => (
                      <div
                        key={`tab-${sz}`}
                        className="ctx-item"
                        data-testid={`status-indent-tabs-${sz}`}
                        onClick={async () => {
                          setStatusPopover(null);
                          setTabSize(sz);
                          await updateHighlightConfig({ tabSize: sz, insertSpaces: false });
                        }}
                      >
                        <span>{appState?.insertSpaces === false && tabSize === sz ? '✓ ' : ''}Indent Using Tabs: {sz}</span>
                      </div>
                    ))}
                    <div className="ctx-sep" />
                    <div className="ctx-item" onClick={() => { setStatusPopover(null); setSettingsSection('code-style'); setShowSettings(true); }}>
                      <span>Configure Code Style...</span>
                    </div>
                  </div>
                )}
              </div>

              <span style={{ textTransform: 'uppercase', fontWeight: 500 }}>{activeTab.language}</span>
            </>
          )}
          {activeDb && (
            <span className="status-pill" onClick={() => openSingletonTab('database', 'Database')} title={`Active Database: ${activeDb.name} (live SQL autocomplete & AI DB Schema enabled)`}>
              <Database size={11} color="var(--orange)" /> {activeDb.name}
            </span>
          )}
          {mavenProjects.length > 0 && (
            <span className="status-pill" onClick={() => { setRightTool('toolchain'); setSkipTests((v) => !v); }} title="Click to toggle Maven -DskipTests">
              <Zap size={11} color={skipTests ? 'var(--orange)' : 'var(--text-muted)'} />
              Maven{skipTests ? ' (-DskipTests)' : ''}
            </span>
          )}
          {activePyEnv && (
            <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
              <span
                className="status-pill"
                data-testid="status-python-interpreter"
                onClick={() => setShowPyInterpreterPopover((v) => !v)}
                title={`PyCharm Python Interpreter: ${activePyEnv.path} (点击切换)`}
              >
                {activePyEnv.version} ({activePyEnv.kind})
              </span>
              {showPyInterpreterPopover && (
                <div
                  className="context-menu"
                  data-testid="python-interpreter-popover"
                  style={{ position: 'fixed', right: 165, bottom: 28, minWidth: 270, zIndex: 900 }}
                >
                  <div style={{ padding: '4px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)' }}>
                    PyCharm Python Interpreters
                  </div>
                  {(pythonInfo?.environments || []).map((env: any) => (
                    <div
                      key={env.path}
                      className="ctx-item"
                      onClick={async () => {
                        setActivePython(env.path);
                        setShowPyInterpreterPopover(false);
                        await api('/api/workspace/state', { method: 'POST', body: JSON.stringify({ pythonInterpreter: env.path }) }).catch(() => {});
                        showToast(`已切换 Python 解释器: ${env.name}`);
                      }}
                    >
                      <span>{env.path === activePython ? '✓ ' : ''}{env.name} [{env.kind}]</span>
                      <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>{env.version}</span>
                    </div>
                  ))}
                  <div className="ctx-sep" />
                  <div className="ctx-item" onClick={() => { setShowPyInterpreterPopover(false); setBottomTool('pyconsole'); }}>
                    <span>Open Python Console (SciView)</span>
                  </div>
                  <div className="ctx-item" onClick={() => { setShowPyInterpreterPopover(false); setRightTool('toolchain'); }}>
                    <span>Interpreter Settings / Packages...</span>
                  </div>
                </div>
              )}
            </div>
          )}
          <span
            className="status-pill mono"
            data-testid="status-update-btn"
            style={{
              cursor: 'pointer',
              ...(isUpdateReadyToRestart(updateStatus)
                ? {
                    color: 'var(--green-bright)',
                    background: 'var(--green-soft)',
                    border: '1px solid rgba(63, 178, 115, 0.44)',
                    padding: '1px 7px',
                    borderRadius: 999,
                    fontWeight: 700,
                  }
                : updateStatus?.hasUpdate && updateStatus.downloadState === 'downloading'
                  ? {
                      color: 'var(--accent-text)',
                      background: 'var(--accent-soft)',
                      border: '1px solid rgba(59, 124, 246, 0.36)',
                      padding: '1px 7px',
                      borderRadius: 999,
                      fontWeight: 600,
                    }
                  : updateStatus?.hasUpdate
                    ? {
                        color: 'var(--green-bright)',
                        background: 'var(--green-soft)',
                        border: '1px solid rgba(63, 178, 115, 0.36)',
                        padding: '1px 7px',
                        borderRadius: 999,
                        fontWeight: 700,
                      }
                    : {}),
            }}
            onClick={() => setShowUpdateModal(true)}
            title={`MASTERBRAIN 静默无感热更新中心（每 1 小时后台自动巡检并拉取安装包，校验完成后弹窗提醒重启；覆盖升级自动清理旧安装包并 100% 保留配置与打开项目状态）${updateStatus?.localCommit ? ` · Build ${updateStatus.localCommit}` : ''}`}
          >
            {isUpdateReadyToRestart(updateStatus)
              ? '⬆ 新版本已就绪 · 点击重启'
              : updateStatus?.hasUpdate && updateStatus.downloadState === 'downloading'
                ? `⬇ 静默下载新版本 ${updateStatus.progressPct || 1}%`
                : updateStatus?.hasUpdate
                  ? '⬆ 发现新版本 · 点击更新'
                  : `v${updateStatus?.localVersion || __MASTERBRAIN_VERSION__}${updateStatus?.localCommit ? ` (${updateStatus.localCommit.slice(0, 7)})` : ''} · 检查更新`}
          </span>
          <span
            className="mem-indicator"
            data-testid="status-mem-indicator"
            style={{ cursor: 'pointer' }}
            onClick={trimAllMemory}
            title="MASTERBRAIN 超轻量内存占用（点击立即释放空闲内存与 GC）"
          >
            <span>⚡ Core {metrics.coreMB}M{metrics.electronMB > 0 ? ` · UI ${metrics.electronMB}M` : ''}</span>
            <span className="mem-bar-track">
              <span className="mem-bar-fill" style={{ width: `${memPct}%` }} />
            </span>
          </span>
        </div>
      </div>

      {toast && (
        <div
          className="toast-balloon"
          data-testid="toast-balloon"
          data-toast-level={toast.level || 'success'}
          role="status"
          aria-live="polite"
        >
          <span style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            marginTop: 4,
            background:
              toast.level === 'error'
                ? 'var(--red)'
                : toast.level === 'warning'
                  ? 'var(--orange)'
                  : toast.level === 'info'
                    ? 'var(--accent-text)'
                    : 'var(--green-bright)',
            boxShadow:
              toast.level === 'error'
                ? '0 0 8px rgba(229, 83, 96, 0.7)'
                : toast.level === 'warning'
                  ? '0 0 8px rgba(240, 168, 72, 0.7)'
                  : toast.level === 'info'
                    ? '0 0 8px rgba(84, 138, 247, 0.7)'
                    : '0 0 8px rgba(82, 211, 148, 0.72)',
            flexShrink: 0,
          }} />
          <div className="toast-body">
            <div className="toast-title" data-testid="toast-title">{toast.title}</div>
            {toast.detail && (
              <div className="toast-detail" data-testid="toast-detail">{toast.detail}</div>
            )}
            {toast.actions && toast.actions.length > 0 && (
              <div className="toast-actions">
                {toast.actions.map((act) => (
                  <button
                    key={act.label}
                    type="button"
                    className="toast-action-link"
                    data-testid={`toast-action-${act.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                    onClick={act.onClick}
                  >
                    {act.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ width: 18, height: 18, padding: 0, marginLeft: 2, opacity: 0.7, flexShrink: 0 }}
            onClick={() => setToast(null)}
            title="关闭提示"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* ==================== MODALS ==================== */}
      <Suspense fallback={null}>
        {showEverywhere && (
          <SearchEverywhereModal
            open={showEverywhere}
            initialScope={searchScope}
            onClose={() => setShowEverywhere(false)}
            onOpenFile={(p, l) => openFile(p, l)}
            onRunAction={handleAction}
            onFindInFiles={(q) => {
              setLeftTool('search');
              setGrepScope({ glob: '', query: q, replace: false, nonce: Date.now() });
            }}
          />
        )}
        {showRecentFiles && (
          <RecentFilesModal
            open={showRecentFiles}
            recentFiles={recentFiles}
            onClose={() => setShowRecentFiles(false)}
            onOpenFile={(p) => openFile(p)}
            onSelectTool={handleAction}
          />
        )}
        {renameTarget !== null && (
          <RenameSymbolModal
            open={renameTarget !== null}
            initialWord={renameTarget || ''}
            onFlushDirty={flushDirtyTabsForGit}
            onClose={() => setRenameTarget(null)}
            onApplied={async (rep: RenameReport) => {
              await reloadModifiedTabs(rep.changes.map((c) => c.path));
              refreshGit();
              showToast(`Renamed "${rep.oldName}" → "${rep.newName}" (${rep.totalOccurrences} hits in ${rep.filesAffected} files)`);
            }}
          />
        )}
        {showFileStructure && (
          <FileStructureModal
            open={showFileStructure}
            fileName={activeTab?.kind === 'file' ? activeTab.title : ''}
            symbols={symbols}
            onClose={() => setShowFileStructure(false)}
            onJump={(line, col) => {
              if (activeTab?.kind === 'file' && activeTab.path) {
                openFile(activeTab.path, line, false, false, undefined, col);
              }
            }}
          />
        )}
        {symbolPicker.open && (
          <SymbolPickerModal
            open={symbolPicker.open}
            title={symbolPicker.title}
            items={symbolPicker.items}
            onClose={() => setSymbolPicker((p) => ({ ...p, open: false }))}
            onSelect={(sym) => openFile(sym.path, sym.line, false, false, undefined, sym.column)}
          />
        )}
        {showVcsPopup && (
          <VcsPopupModal
            open={showVcsPopup}
            branchName={gitStatus?.branch || 'HEAD'}
            conflictCount={gitStatus?.conflictCount || 0}
            inProgressState={gitStatus?.inProgressState}
            branches={gitBranches}
            onClose={() => setShowVcsPopup(false)}
            onAction={(act, arg) => {
              switch (act) {
                case 'commit': setLeftTool('git'); break;
                case 'fetch': runQuickGitOp('fetch'); break;
                case 'pull': openGitPullModal(); break;
                case 'push': runQuickGitOp('push'); break;
                case 'branches': setGitLogSubTab('branches'); setBottomTool('gitlog'); break;
                case 'compare-branch':
                  setCompareBranchPathFilter('');
                  setCompareBranchTarget(arg || '');
                  setShowBranchCompareModal(true);
                  break;
                case 'stash': setGitLogSubTab('stash'); setBottomTool('gitlog'); break;
                case 'patch':
                  setGitPatchModal({ open: true, mode: 'create', repoRoot: gitStatus?.activeRepo || gitStatus?.root || '', targetPaths: [] });
                  break;
                case 'conflicts': handleOpenConflictResolver(); break;
                case 'log': setGitLogSubTab('log'); setBottomTool('gitlog'); break;
                case 'remotes':
                  setGitRemotesModal({ open: true, repoRoot: gitStatus?.activeRepo || gitStatus?.root || '' });
                  break;
                case 'blame': setShowBlame((v) => !v); break;
                case 'history': setShowHistory(true); break;
              }
            }}
          />
        )}
        {showSwitcher && (
          <SwitcherPopupModal
            open={showSwitcher}
            tabs={tabs.map((t) => ({ id: t.id, title: t.title, path: t.relPath || t.path, dirty: t.dirty }))}
            activeTabId={activeTabId}
            onSelectTab={(tid) => setActiveTabId(tid)}
            onTriggerTool={(actionId) => handleAction(actionId)}
            onClose={() => setShowSwitcher(false)}
          />
        )}
        {showRefactorThis && (
          <RefactorThisModal
            open={showRefactorThis}
            symbolWord={wordAtCursor()}
            onAction={(actionId) => handleAction(actionId)}
            onClose={() => setShowRefactorThis(false)}
          />
        )}
        {quickDefModal.open && (
          <QuickDefinitionModal
            open={quickDefModal.open}
            symbolName={quickDefModal.symbolName}
            filePath={quickDefModal.filePath}
            relPath={quickDefModal.relPath}
            line={quickDefModal.line}
            snippet={quickDefModal.snippet}
            onOpenInEditor={() => openFile(quickDefModal.filePath, quickDefModal.line, false, false, undefined, quickDefModal.column)}
            onClose={() => setQuickDefModal((p) => ({ ...p, open: false }))}
          />
        )}
        {showAboutModal && (
          <AboutMasterbrainModal
            open={showAboutModal}
            version={updateStatus?.localVersion || __MASTERBRAIN_VERSION__}
            workspaceRoot={workspaceRoot}
            memoryMB={Math.round((metrics.coreMB + metrics.electronMB) * 10) / 10}
            onCheckUpdates={() => setShowUpdateModal(true)}
            onClose={() => setShowAboutModal(false)}
          />
        )}
        {showNewProject && (
          <NewProjectModal
            open={showNewProject}
            defaultLocation={appState?.defaultCloneDir || defaultProjectsDir}
            onClose={() => setShowNewProject(false)}
            onCreated={async (res) => {
              setTabs([]);
              setActiveTabId('');
              setSplitTabId('');
              await refreshWorkspace();
              await Promise.all([refreshGit(), refreshToolchains(), refreshDefaultDB(), refreshProjectModel(true)]);
              setLeftTool('project');
              if (res.entryFile) {
                await openFile(res.entryFile);
              }
              showToast(res.message || `✓ 已创建项目 ${res.projectDir}`);
            }}
          />
        )}

        {showGitClone && (
          <GitCloneModal
            open={showGitClone}
            defaultProjectsDir={appState?.defaultCloneDir || defaultProjectsDir}
            onClose={() => setShowGitClone(false)}
            onClonedOrPulled={async (targetDir, action) => {
              setTabs([]);
              setActiveTabId('');
              setSplitTabId('');
              await api('/api/workspace/open', { method: 'POST', body: JSON.stringify({ path: targetDir }) });
              await refreshWorkspace();
              await Promise.all([refreshGit(), refreshToolchains(), refreshDefaultDB(), refreshProjectModel(true)]);
              setLeftTool('project');
              const repoName = targetDir.split(/[\\/]/).pop() || targetDir;
              showToast(`✓ 已打开 Git 工程 ${repoName} (${action})`);
            }}
          />
        )}

        {showSettings && (
          <IntelliJSettingsModal
            open={showSettings}
            initialSection={settingsSection}
            appState={appState}
            importedThemes={importedThemes}
            workspaceName={workspaceName}
            workspaceRoot={workspaceRoot}
            projectModel={projectModel}
            onClose={() => setShowSettings(false)}
            onStateSaved={async (st) => {
              setAppState(st);
              setTheme(st.activeTheme || theme);
              setFontSize(st.fontSize || fontSize);
              setTabSize(st.tabSize || tabSize);
              setKeymap(st.keymap || keymap);
              if (st.pythonInterpreter) setActivePython(st.pythonInterpreter);
              if (st.fontFamily) {
                document.documentElement.style.setProperty('--font-mono', `${st.fontFamily}, "JetBrains Mono", Menlo, Consolas, monospace`);
              }
              applyThemeToDOM(st.activeTheme || theme, importedThemes);
              refreshToolchains();
            }}
            onThemeChange={(tid) => {
              setTheme(tid);
              applyThemeToDOM(tid, importedThemes);
            }}
            onImportThemeFile={async (file) => {
              try {
                const fd = new FormData();
                fd.append('file', file);
                const imported = await api<ImportedTheme>('/api/jetbrains/import-theme', {
                  method: 'POST',
                  body: fd,
                });
                if (imported) {
                  queueImportedTheme(imported);
                  const nextThemes = [...importedThemes.filter((x) => x.id !== imported.id), imported];
                  setImportedThemes(nextThemes);
                  setTheme(imported.id);
                  applyThemeToDOM(imported.id, nextThemes);
                  showToast(`✓ 已导入主题 ${imported.name}`);
                }
              } catch (e: any) {
                showToast(`导入主题失败: ${e.message}`);
              }
            }}
            onOpenFileInEditor={(p) => openFile(p)}
            onTrimMemory={trimAllMemory}
            onOpenMigrate={() => openMigrate('auto')}
            onOpenUpdates={() => setShowUpdateModal(true)}
            onOpenPluginWindow={(pid) => setRightTool(`plugin:${pid}`)}
            onActivateJoyCode={handleActivateJoyCode}
            onOpenAiHub={() => setRightTool('ai')}
            onOpenPythonConsole={() => setBottomTool('pyconsole')}
            onOpenTestRunner={() => setBottomTool('tests')}
            onImportDbFromJetBrains={async () => {
              await api('/api/db/import-jetbrains', { method: 'POST', body: '{}' }).catch(() => {});
              openSingletonTab('database', 'Database');
              showToast('✓ 已扫描并同步 IntelliJ / DataGrip 数据源');
            }}
            onPluginsChanged={() => {
              api<PluginManifest[]>('/api/jetbrains/plugins').then((l) => setInstalledPlugins(l || [])).catch(() => {});
            }}
            onTemplatesChanged={() => {
              api<LiveTemplate[]>('/api/jetbrains/live-templates').then((l) => queueLiveTemplates(l || [])).catch(() => {});
            }}
          />
        )}

        {runConfigModal.open && (
          <RunConfigModal
            open={runConfigModal.open}
            workspaceRoot={workspaceRoot}
            configs={runConfigs}
            selectedId={selectedRunId}
            createNewOnOpen={Boolean(runConfigModal.createNew)}
            onClose={() => setRunConfigModal({ open: false })}
            onSaved={(nextConfigs, activeCfgId, runNow) => {
              setRunConfigs(nextConfigs);
              if (activeCfgId) setSelectedRunId(activeCfgId);
              if (runNow) {
                runCommand(runNow.name, runNow.command, runNow.args || [], runNow.cwd || workspaceRoot, runNow.env);
              } else {
                showToast('✓ 运行配置已保存');
              }
            }}
          />
        )}

        {showHistory && activeTab?.kind === 'file' && !!activeTab.path && (
          <LocalHistoryModal
            open={true}
            filePath={activeTab.path}
            currentContent={activeTab.content || ''}
            language={activeTab.language || 'plaintext'}
            theme={theme}
            fontSize={fontSize}
            onClose={() => setShowHistory(false)}
            onRestored={(restored) => {
              setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, content: restored, savedContent: restored, dirty: false } : t)));
              showToast('Restored from Local History!');
              refreshGit();
            }}
          />
        )}

        {showMigrate && (
          <MigrateIDEModal
            open={showMigrate}
            initialTab={migrateTab}
            onClose={() => setShowMigrate(false)}
            onMigrated={handleMigrated}
          />
        )}

        {conflictModal.open && (
          <GitConflictModal
            open={conflictModal.open}
            initialPath={conflictModal.initialPath}
            conflictedFiles={(gitStatus?.files || []).filter((f) => f.conflicted).map((f) => f.path)}
            inProgressState={gitStatus?.inProgressState}
            onClose={() => setConflictModal({ open: false })}
            onRefreshGit={refreshGit}
            onAfterWorkingTreeChanged={(paths) => syncOpenTabsWithDisk(paths, true)}
            onAISmartMerge={handleAISmartMerge}
          />
        )}

        {(Boolean(compareBranchTarget) || showBranchCompareModal) && (
          <BranchCompareModal
            open={Boolean(compareBranchTarget) || showBranchCompareModal}
            targetBranch={compareBranchTarget}
            pathFilter={compareBranchPathFilter}
            onClearPathFilter={() => setCompareBranchPathFilter('')}
            theme={theme}
            fontSize={fontSize}
            onClose={() => {
              setCompareBranchTarget('');
              setShowBranchCompareModal(false);
              setCompareBranchPathFilter('');
            }}
            onRefreshGit={refreshGit}
            onOpenConflictResolver={handleOpenConflictResolver}
            onOpenFileDiffTab={(title, original, modified, _origTitle, _modTitle, language) => {
              openDiffTab({
                id: `diff:branch:${compareBranchTarget || 'cmp'}:${title}:${Date.now()}`,
                title,
                original,
                modified,
                language,
                readOnly: true,
              });
            }}
          />
        )}

        {gitRemotesModal.open && (
          <GitRemotesModal
            open={gitRemotesModal.open}
            repoRoot={gitRemotesModal.repoRoot}
            onClose={() => setGitRemotesModal((p) => ({ ...p, open: false }))}
            onRefreshGit={refreshGit}
            onFetch={() => runQuickGitOp('fetch')}
          />
        )}

        {gitCompareRevModal.open && (
          <GitCompareRevisionModal
            open={gitCompareRevModal.open}
            repoRoot={gitCompareRevModal.repoRoot}
            targetPath={gitCompareRevModal.targetPath}
            isDir={gitCompareRevModal.isDir}
            theme={theme}
            fontSize={fontSize}
            onClose={() => setGitCompareRevModal((p) => ({ ...p, open: false }))}
            onOpenFileDiffTab={(title, original, modified, _origTitle, _modTitle, language) => {
              openDiffTab({
                id: `diff:rev:${title}:${Date.now()}`,
                title,
                original,
                modified,
                language,
                readOnly: true,
              });
            }}
          />
        )}

        {gitPatchModal.open && (
          <GitPatchModal
            open={gitPatchModal.open}
            mode={gitPatchModal.mode}
            repoRoot={gitPatchModal.repoRoot}
            targetPaths={gitPatchModal.targetPaths}
            onClose={() => setGitPatchModal((p) => ({ ...p, open: false }))}
            onRefreshGit={refreshGit}
            onOpenPatchFile={(absPath) => openFile(absPath)}
          />
        )}

        {gitBranchOpModal.open && (
          <GitBranchOpModal
            open={gitBranchOpModal.open}
            op={gitBranchOpModal.op}
            repoRoot={gitBranchOpModal.repoRoot}
            onClose={() => setGitBranchOpModal((p) => ({ ...p, open: false }))}
            onRefreshGit={refreshGit}
            onOpenConflictResolver={handleOpenConflictResolver}
          />
        )}

        {gitPullModal.open && (
          <GitPullModal
            open={gitPullModal.open}
            repoRoot={gitPullModal.repoRoot}
            repos={gitStatus?.repos || []}
            currentBranch={gitStatus?.branch || ''}
            currentUpstream={gitStatus?.upstream || ''}
            onClose={() => setGitPullModal((p) => ({ ...p, open: false }))}
            onBeforeGitMutate={flushDirtyTabsForGit}
            onAfterWorkingTreeChanged={syncOpenTabsWithDisk}
            onRefreshGit={refreshGit}
            onOpenConflictResolver={handleOpenConflictResolver}
            onCommandLogged={appendGitConsole}
            onPullComplete={handlePullComplete}
            onOpenGitConsole={openGitConsole}
          />
        )}

        {visualAiReview.open && (
          <VisualAiReviewModal
            open={visualAiReview.open}
            plan={visualAiReview.plan}
            initialFilePath={visualAiReview.initialPath}
            summaryTitle={visualAiReview.summary}
            theme={theme}
            fontSize={fontSize}
            onClose={() => setVisualAiReview((p) => ({ ...p, open: false }))}
            onApplied={handleVisualPlanApplied}
          />
        )}

        {showFeatureMatrix && (
          <FeatureMatrixModal
            open={showFeatureMatrix}
            onClose={() => setShowFeatureMatrix(false)}
            onAction={handleAction}
          />
        )}

        {showUpdateModal && (
          <UpdateCenterModal
            open={showUpdateModal}
            initialStatus={updateStatus}
            onClose={() => setShowUpdateModal(false)}
            onStatusChange={(st) => setUpdateStatus(st)}
            onBeforeApplyFlush={flushSessionSnapshot}
          />
        )}
      </Suspense>
    </div>
  );
};
