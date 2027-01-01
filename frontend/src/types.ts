export interface FileNode {
  name: string;
  displayName?: string;
  path: string;
  relPath: string;
  isDir: boolean;
  compacted?: boolean;
  role?: 'module' | 'sources' | 'resources' | 'test-sources' | 'test-resources' | 'package' | 'excluded' | string;
  badge?: string;
  size: number;
  modTime: string;
  extension?: string;
  hasChildren?: boolean;
  children?: FileNode[];
}

export interface ProjectModule {
  name: string;
  relPath: string;
  absPath: string;
  kind: string;
  buildFile?: string;
  groupId?: string;
  artifactId?: string;
  version?: string;
  packaging?: string;
  sourceRoots?: string[];
  resourceRoots?: string[];
  testRoots?: string[];
  testResourceRoots?: string[];
  excludedDirs?: string[];
}

export interface DiscoveredRunTarget {
  id: string;
  name: string;
  kind: string;
  module?: string;
  mainClass?: string;
  filePath?: string;
  relPath?: string;
  command: string;
  args: string[];
  cwd?: string;
}

export interface ExternalLibrary {
  name: string;
  version?: string;
  scope?: string;
  kind: string;
}

export interface ProjectModel {
  workspaceRoot: string;
  primaryKind: string;
  summary: string;
  modules: ProjectModule[];
  directoryRoles: Record<string, string>;
  moduleBadges: Record<string, string>;
  runTargets: DiscoveredRunTarget[];
  externalLibraries: ExternalLibrary[];
  buildCommand?: string[];
  buildCwd?: string;
  autoCompileReady: boolean;
}

export interface CompileResult {
  ok: boolean;
  tool: string;
  command: string;
  cwd: string;
  durationMs: number;
  summary: string;
  errorCount: number;
  warningCount: number;
  diagnostics: DiagnosticItem[];
  output: string;
}

export type FilePreviewMode = 'editor' | 'split' | 'preview';

export interface OpenTab {
  id: string;
  kind: 'file' | 'diff' | 'compare' | 'database' | 'http' | 'webpreview';
  title: string;
  path?: string;
  relPath?: string;
  content?: string;
  savedContent?: string;
  language?: string;
  dirty?: boolean;
  pinned?: boolean;
  isBinary?: boolean;
  eol?: string;
  encoding?: string;
  lineCount?: number;
  jumpLine?: number;
  jumpCol?: number;
  jumpNonce?: number;
  previewMode?: FilePreviewMode;
  previewUrl?: string;
  // For diff tabs
  diffOriginal?: string;
  diffModified?: string;
  diffOriginalTitle?: string;
  diffModifiedTitle?: string;
  diffReadOnly?: boolean;
  onApplyModified?: (newContent: string) => void;
}

export interface SymbolItem {
  name: string;
  kind: string;
  detail?: string;
  preview?: string;
  path: string;
  relPath: string;
  line: number;
  column: number;
  container?: string;
}

export interface GutterNavItem {
  line: number;
  direction: 'implementations' | 'super';
  symbol: string;
  tooltip: string;
  targets: SymbolItem[];
}

export interface GitRepoSummary {
  root: string;
  relPath: string;
  name: string;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  changedCount: number;
  conflictCount: number;
  inProgressState?: string;
  isWorktree?: boolean;
}

export interface GitFileStatus {
  path: string;
  workspacePath?: string;
  repoRoot?: string;
  origPath?: string;
  indexCode: string;
  workCode: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  conflicted: boolean;
  changelist: string;
}

export interface GitStatusReport {
  isRepo: boolean;
  root: string;
  activeRepo?: string;
  repos?: GitRepoSummary[];
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  inProgressState?: string;
  mergeMessage?: string;
  conflictCount?: number;
  files: GitFileStatus[];
  workspaceFiles?: GitFileStatus[];
  changelists: string[];
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  relDate: string;
  subject: string;
  refs: string[];
}

export interface GitCommitFile {
  status: string;
  path: string;
  oldPath?: string;
  adds: number;
  dels: number;
}

export interface ConflictHunk {
  id: number;
  startLine: number;
  endLine: number;
  oursLabel: string;
  theirsLabel: string;
  oursLines: string[];
  baseLines?: string[];
  theirsLines: string[];
}

export interface ConflictData {
  path: string;
  base: string;
  ours: string;
  theirs: string;
  merged: string;
  hunks: ConflictHunk[];
}

export interface GitCheckoutResult {
  ok: boolean;
  output: string;
  dirtyTree?: boolean;
  stashed?: boolean;
  popConflict?: boolean;
  errorMessage?: string;
}

export interface GitOpResult {
  ok: boolean;
  output: string;
  command?: string;
  summary?: string;
  upToDate?: boolean;
  updatedFiles?: number;
  updatedCommits?: number;
  oldHead?: string;
  newHead?: string;
  hasConflicts?: boolean;
  pushRejected?: boolean;
  noUpstream?: boolean;
  conflictList?: string[];
  errorMessage?: string;
}

export interface GitConsoleEntry {
  id: string;
  time: string;
  repoName: string;
  command: string;
  output: string;
  ok: boolean;
}

export interface BranchCompareReport {
  currentBranch: string;
  targetBranch: string;
  commitsOnlyInTarget: GitCommitInfo[];
  commitsOnlyInCurrent: GitCommitInfo[];
  changedFiles: GitCommitFile[];
}

export interface GitBlameLine {
  line: number;
  hash: string;
  fullHash?: string;
  author: string;
  email?: string;
  time: number;
  dateStr?: string;
  summary: string;
  uncommitted?: boolean;
}

export interface AIProvider {
  id: string;
  name: string;
  shortName?: string;
  category?: 'cli' | 'cloud' | 'local';
  mode: 'cli' | 'http';
  command?: string;
  argsTemplate?: string[];
  interactiveCmd?: string;
  useStdin: boolean;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  presetModels?: string[];
  envVars?: string[];
  consoleUrl?: string;
  webChatUrl?: string;
  modelHint?: string;
  requiresKey?: boolean;
  authSource?: string;
  detected: boolean;
  detectedPath?: string;
  detectedVersion?: string;
}

export interface DesktopAppDetection {
  id: string;
  name: string;
  providerId: string;
  kind: 'cli-oauth' | 'config-key' | 'local-server' | 'desktop-web' | string;
  installed: boolean;
  authenticated: boolean;
  authMode: 'oauth-session' | 'api-key' | 'local-api' | 'embedded-login' | 'not-found' | string;
  sourcePath?: string;
  detail: string;
  canDirectConnect: boolean;
  webChatUrl?: string;
  models?: string[];
  hasDesktopApp?: boolean;
  desktopAppPath?: string;
  cliPath?: string;
  bridgeMode?: string;
  installHint?: string;
}

export interface DesktopSyncResult {
  ok: boolean;
  syncedCount: number;
  summary: string;
  syncedItems: string[];
  apps: DesktopAppDetection[];
  providers: AIProvider[];
}

export interface VisualDiffHunk {
  id: number;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  contextBefore: string[];
  removedLines: string[];
  addedLines: string[];
  contextAfter: string[];
}

export interface PlannedFileChange {
  id: string;
  path: string;
  absPath: string;
  action: 'create' | 'modify';
  language: string;
  original: string;
  proposed: string;
  additions: number;
  deletions: number;
  hunks: VisualDiffHunk[];
}

export interface VisualEditPlan {
  changes: PlannedFileChange[];
  totalAdditions: number;
  totalDeletions: number;
  newFiles: number;
  modifiedFiles: number;
}

export interface AICheckpoint {
  id: string;
  createdAt: string;
  summary: string;
  files: { path: string; absPath: string; existed: boolean }[];
}

export interface ApplyPlanResult {
  ok: boolean;
  checkpointId: string;
  summary: string;
  appliedPaths: string[];
  createdPaths: string[];
  modifiedPaths: string[];
}

export interface RollbackResult {
  ok: boolean;
  checkpointId: string;
  restoredPaths: string[];
  removedPaths: string[];
}

export interface ImportedTheme {
  id: string;
  name: string;
  dark: boolean;
  source: string;
  uiColors: Record<string, string>;
  editorColors: Record<string, string>;
  tokenRules: { token: string; foreground?: string; background?: string; fontStyle?: string }[];
}

export interface LiveTemplate {
  abbrev: string;
  description: string;
  language: string;
  template: string;
}

export interface RunConfig {
  id: string;
  name: string;
  type: string;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  source?: string;
  workspaceRoot?: string;
  selected?: boolean;
}

export interface BookmarkItem {
  id: string;
  path: string;
  line: number;
  label: string;
  created: number;
}

export interface DiagnosticItem {
  path: string;
  relPath: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  source: string;
  code?: string;
}

export interface HistoryEntry {
  id: string;
  path: string;
  timestamp: string;
  size: number;
  hash: string;
  label?: string;
}

export interface TodoItem {
  tag: string;
  text: string;
  path: string;
  relPath: string;
  line: number;
}

export interface UsageItem {
  path: string;
  relPath: string;
  line: number;
  column: number;
  preview: string;
  kind: 'definition' | 'usage';
}

export interface RenameLinePreview {
  line: number;
  before: string;
  after: string;
}

export interface RenameFilePreview {
  path: string;
  relPath: string;
  count: number;
  matches: RenameLinePreview[];
}

export interface RenameReport {
  oldName: string;
  newName: string;
  dryRun: boolean;
  totalOccurrences: number;
  filesAffected: number;
  changes: RenameFilePreview[];
}

export interface ScratchFile {
  name: string;
  path: string;
  language: string;
  size: number;
  modTime: string;
}

export interface PortProcess {
  port: number;
  protocol: string;
  address: string;
  pid: number;
  process: string;
}

export interface SavedQuery {
  id: string;
  name: string;
  connectionId?: string;
  sql: string;
  updatedAt: number;
}

export interface DBColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultVal?: string;
}

export interface DBSchemaTree {
  connectionId: string;
  driver: string;
  database: string;
  tables: { schema: string; name: string; type: string }[];
  columns?: Record<string, DBColumnInfo[]>;
}

export interface GitCloneResult {
  ok: boolean;
  action: 'cloned' | 'pulled' | 'opened';
  targetDir: string;
  repoName: string;
  branch: string;
  output: string;
  alreadyExists?: boolean;
  isGitRepo?: boolean;
  errorMessage?: string;
}

export interface SessionTabSnapshot {
  id: string;
  kind: string;
  title: string;
  path?: string;
  relPath?: string;
  language?: string;
  previewMode?: FilePreviewMode;
  previewUrl?: string;
  dirty?: boolean;
  draftContent?: string;
  cursorLine?: number;
  cursorCol?: number;
}

export interface SessionSnapshot {
  activeWorkspace?: string;
  openTabs?: SessionTabSnapshot[];
  activeTabId?: string;
  splitTabId?: string;
  leftTool?: string;
  rightTool?: string;
  leftWidth?: number;
  rightWidth?: number;
  updatedAt?: number;
}

export interface UpdatePackageAsset {
  name: string;
  fileId?: string;
  url: string;
  portalDownloadUrl?: string;
  driveViewUrl?: string;
  sizeBytes: number;
  sha256: string;
}

export interface ReleaseManifest {
  app: string;
  version: string;
  buildTimestamp: number;
  buildTimeISO: string;
  commit?: string;
  portalUrl: string;
  githubUrl?: string;
  driveFolderUrl?: string;
  preserveUserData: boolean;
  notes: string;
  packages: Record<string, UpdatePackageAsset>;
}

export interface UpdateStatus {
  localVersion: string;
  localCommit?: string;
  localBuildTimestamp: number;
  localBuildTimeISO: string;
  portalUrl: string;
  pollIntervalSeconds: number;
  hasUpdate: boolean;
  reason: 'up_to_date' | 'new_version' | 'newer_build_timestamp' | string;
  recommendedKey: string;
  latestManifest?: ReleaseManifest;
  manifestSourceUrl?: string;
  lastCheckedAt?: string;
  checkError?: string;
  downloadState: 'idle' | 'downloading' | 'ready' | 'error' | string;
  downloadKey?: string;
  downloadedBuildKey?: string;
  downloadedBytes: number;
  totalBytes: number;
  progressPct: number;
  downloadedPath?: string;
  verifiedSha256: boolean;
  downloadError?: string;
  silentAutoDownload?: boolean;
  silentDownloadActive?: boolean;
  readyToRestart?: boolean;
  preservedDir: string;
}

export interface UpdateApplyResult {
  ok: boolean;
  dryRun: boolean;
  relaunching: boolean;
  launchByHost?: boolean;
  strategy: string;
  installer: string;
  scriptPath?: string;
  preservedDir: string;
  message: string;
}

export interface PluginToolWindow {
  id: string;
  title: string;
  anchor: 'left' | 'right' | 'bottom' | string;
  iconPath?: string;
  iconDataUrl?: string;
  secondary?: boolean;
}

export interface PluginAction {
  id: string;
  text: string;
  description?: string;
  shortcut?: string;
  group?: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  kind?: string;
  sourceIde?: string;
  compatStatus?: string;
  compatNote?: string;
  capabilities?: string[];
  enabled: boolean;
  iconDataUrl?: string;
  toolWindows?: PluginToolWindow[];
  actions?: PluginAction[];
  hasWebView?: boolean;
  webViewEntry?: string;
  webViewDir?: string;
  sourcePluginDir?: string;
  uiAdapter?: string;
}

export interface GutterRunItem {
  line: number;
  label: string;
  kind: 'run' | 'test' | 'npm' | 'spring' | 'http' | string;
  framework?: string;
  command: string;
  args: string[];
  cwd?: string;
  testName?: string;
}

export interface PythonVariable {
  name: string;
  type: string;
  shape?: string;
  preview: string;
  isTable?: boolean;
  tableCols?: string[];
  tableRows?: string[][];
}

export interface NodeProjectInfo {
  packageJsonPath: string;
  relPath: string;
  name: string;
  version: string;
  packageManager: string;
  framework?: string;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  hasTypeScript: boolean;
  hasVitest: boolean;
  hasJest: boolean;
  hasEslint: boolean;
  hasPrettier: boolean;
}

export interface TestItem {
  id: string;
  name: string;
  className?: string;
  file: string;
  relFile: string;
  line: number;
  framework: string;
}

export interface TestCaseResult {
  id: string;
  name: string;
  file?: string;
  line?: number;
  status: 'passed' | 'failed' | 'skipped' | 'error' | string;
  durationMs: number;
  output?: string;
}

export interface TestRunReport {
  framework: string;
  command: string;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  cases: TestCaseResult[];
  rawOutput: string;
}

export interface RoleColorRule {
  id: string;
  name: string;
  color: string;
  keywords: string[];
  enabled: boolean;
}

export interface CodeHighlightConfig {
  semanticHighlighting: boolean;
  semanticVarColors: boolean;
  roleHighlightEnabled: boolean;
  roleHighlightStyle: 'gutter' | 'tint' | 'both';
  scopeFileColors: boolean;
  customRoleColors: RoleColorRule[];
}



