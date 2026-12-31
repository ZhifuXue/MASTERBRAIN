import React, { useEffect, useRef, useState } from 'react';
import { Search, FileCode, Hash, Command, Replace, Folder, FileSearch } from 'lucide-react';
import { api } from '../../api/client';
import { useDialog } from './DialogContext';

export type SearchEverywhereScope = 'all' | 'classes' | 'files' | 'symbols' | 'actions';

interface SearchEverywhereModalProps {
  open: boolean;
  initialScope?: SearchEverywhereScope;
  onClose: () => void;
  onOpenFile: (path: string, line?: number) => void;
  onRunAction: (actionId: string) => void;
  onFindInFiles?: (query: string) => void;
}

const IDE_ACTIONS = [
  { id: 'new-project', name: '新建项目向导 (New Project Wizard: Java / Spring Boot / Python / Go / Web)', detail: 'File · New Project' },
  { id: 'reload-idea', name: '直接读取 / 同步 JetBrains .idea 与 *.iml 工程配置 (Reload .idea Project)', detail: 'File · JetBrains Compatibility' },
  { id: 'open-feature-hub', name: '打开全景功能矩阵 (All 30+ Features & Command Hub)', detail: 'View · Feature Hub' },
  { id: 'switcher-popup', name: 'Switcher 标签页与工具窗口快速切换器 (Ctrl+Tab)', detail: 'View · Switcher' },
  { id: 'quick-definition', name: 'Quick Definition 快速内联预览符号定义 (⌥Space)', detail: 'View · Quick Definition' },
  { id: 'refactor-this', name: 'Refactor This... 重构快捷菜单 (Ctrl+T)', detail: 'Refactor · Quick List' },
  { id: 'code-generate', name: 'Generate... 生成构造器 / Getter / Docstring (Alt+Ins)', detail: 'Code · Generate' },
  { id: 'code-surround-with', name: 'Surround With... 代码块包裹 (if / try-catch / region · ⌘⌥T)', detail: 'Code · Surround' },
  { id: 'extract-variable', name: 'Extract / Introduce Variable 提取局部变量 (⌘⌥V)', detail: 'Refactor · Extract' },
  { id: 'extract-method', name: 'Extract Method / Function 提取方法 (⌘⌥M)', detail: 'Refactor · Extract' },
  { id: 'rename-symbol', name: 'Rename Symbol... 跨文件安全重命名 (⇧F6)', detail: 'Refactor · Rename' },
  { id: 'toggle-web-preview', name: 'WebStorm 内置网页与响应式实时预览 (Live Browser Preview)', detail: 'WebStorm Preview' },
  { id: 'toggle-file-preview', name: '切换 Markdown / Mermaid / HTML / CSV / OpenAPI 分屏预览', detail: 'Editor · Live Preview' },
  { id: 'edit-run-configs', name: '运行与调试配置管理 (Edit Run/Debug Configurations...)', detail: 'Run · Configurations' },
  { id: 'run-selected', name: 'Run Selected Configuration 运行当前配置 (Ctrl+R)', detail: 'Run' },
  { id: 'run-current-file', name: 'Run Current File 直接运行当前编辑器文件 (Ctrl+Shift+R)', detail: 'Run · Context' },
  { id: 'build-project', name: 'Build Project 编译当前工程 (⌘F9)', detail: 'Build' },
  { id: 'rebuild-project', name: 'Rebuild Project 全量清理并重新编译', detail: 'Build' },
  { id: 'open-maven-settings', name: 'Maven 路径、settings.xml 与本地仓库配置', detail: 'Settings · Maven' },
  { id: 'check-updates', name: '检查更新与一键无感热升级 (Check for Updates · 100% 保留配置状态)', detail: 'Help · Seamless Update' },
  { id: 'open-download-portal', name: '官方安装包下载门户 (evergreen-8b.vercel.app/masterbrain)', detail: 'Help · Portal' },
  { id: 'open-about', name: 'About MASTERBRAIN 关于与系统架构信息', detail: 'Help · About' },
  { id: 'git-clone', name: '从 Git 克隆 / 拉取工程 (Get from Version Control...)', detail: 'File / Git' },
  { id: 'new-file', name: '新建文件 (New File...)', detail: 'File' },
  { id: 'new-folder', name: '新建文件夹 / 包 (New Directory...)', detail: 'File' },
  { id: 'save-all', name: 'Save All 保存全部修改 (⌘⌥S)', detail: 'File' },
  { id: 'reload-from-disk', name: 'Reload All from Disk 从磁盘重新同步文件', detail: 'File' },
  { id: 'inline-ai-edit', name: '✨ AI 可视化内联改写 / 生成代码 (⌘I / Ctrl+I)', detail: 'Visual AI Inline Edit' },
  { id: 'open-folder', name: 'Open Project Folder...', detail: 'Workspace Action' },
  { id: 'vcs-popup', name: 'Git / VCS Operations Quick Popup (Ctrl+V / Alt+`)', detail: 'VCS Quick Menu' },
  { id: 'resolve-conflicts', name: 'Git: Resolve Merge Conflicts (3-Way Hunk Merger)', detail: 'Git Merge' },
  { id: 'file-structure', name: 'File Structure Popup (⌘F12 / Ctrl+F12)', detail: 'Navigate' },
  { id: 'goto-class', name: 'Go to Class... (⌘O / Ctrl+N)', detail: 'Navigate' },
  { id: 'goto-symbol', name: 'Go to Symbol... (⌘⌥O)', detail: 'Navigate' },
  { id: 'goto-test', name: 'Go to Test / Test Subject (⌘⇧T)', detail: 'Navigate' },
  { id: 'last-edit-location', name: 'Navigate to Last Edit Location (⌘⇧⌫)', detail: 'Navigate' },
  { id: 'locate-in-tree', name: 'Select Opened File in Project Tree (Alt+F1)', detail: 'Navigate' },
  { id: 'open-migrate', name: '一键导入 IntelliJ / VS Code / Eclipse 全部配置与插件', detail: '1-Click IDE Migration Wizard' },
  { id: 'open-marketplace', name: '插件市场一键搜索安装 (Open VSX & JetBrains)', detail: 'Plugin Marketplace' },
  { id: 'open-doctor', name: 'Environment Doctor & Multi-IDE Ecosystem', detail: 'Diagnostics · Zero-Config' },
  { id: 'new-scratch-sql', name: 'New SQL Scratch File (⌘⇧N)', detail: 'Scratch · DB Fusion' },
  { id: 'new-scratch-http', name: 'New HTTP Request Scratch File', detail: 'Scratch · REST Client' },
  { id: 'new-scratch-py', name: 'New Python Scratch File', detail: 'Scratch · PyCharm' },
  { id: 'db-autodiscover', name: 'Database: Auto-Discover from Project Configs', detail: 'DataGrip Fusion' },
  { id: 'toggle-db', name: 'Database Explorer & SQL Console (MySQL / PG / SQLite / Redis / ES)', detail: 'DataGrip Tool' },
  { id: 'toggle-compare', name: 'Beyond Compare: Folder / Text / Hex Diff', detail: 'Compare Tool' },
  { id: 'show-ports', name: 'Local Listening Ports & Kill Process', detail: 'Dev Services' },
  { id: 'toggle-git', name: 'Git Commit & Local Changes (⌘K)', detail: 'VCS Tool' },
  { id: 'toggle-git-log', name: 'Git Log Graph, Branches & Stash Diff (Alt+9)', detail: 'VCS Tool' },
  { id: 'toggle-ai', name: 'AI Hub (DeepSeek / 豆包 / MiniMax / Claude / Codex / Antigravity)', detail: 'AI Assistant' },
  { id: 'activate-joycode', name: 'JoyCode Agent / Plan / Ask Tool Window', detail: 'AI Plugin' },
  { id: 'toggle-maven', name: 'Maven, Gradle, npm & Python Toolchain', detail: 'Build & Run' },
  { id: 'toggle-terminal', name: 'Toggle Embedded Terminal (Alt+F12 / ⌘`)', detail: 'Terminal' },
  { id: 'global-search', name: 'Find in Files (⌘⇧F)', detail: 'Search' },
  { id: 'replace-in-files', name: 'Replace in Files (⌘⇧R)', detail: 'Search · Replace' },
  { id: 'toggle-split', name: 'Toggle Split Editor Right (⌘\\)', detail: 'Editor' },
  { id: 'toggle-zen-mode', name: 'Toggle Distraction Free / Zen Mode', detail: 'View · Appearance' },
  { id: 'hide-all-tool-windows', name: 'Hide / Restore All Tool Windows (⌘⇧F12)', detail: 'View · Layout' },
  { id: 'toggle-blame', name: 'Toggle Git Blame (Annotate)', detail: 'Git' },
  { id: 'open-highlight-settings', name: '代码语义与职能分层着色设置 (Semantic & Role Highlighting)', detail: 'Editor · Color Scheme' },
  { id: 'cycle-theme', name: '切换界面外观主题 (Darcula / Midnight Obsidian / Daylight Light)', detail: 'View · Theme' },
  { id: 'trim-memory', name: '立即释放空闲内存与 GC 回收 (<100MB Memory Trim)', detail: 'System · Performance' },
  { id: 'open-settings', name: 'Settings & Keymap (Ctrl+Alt+S / ⌘,)', detail: 'Preferences' },
];

export const SearchEverywhereModal: React.FC<SearchEverywhereModalProps> = ({
  open,
  initialScope = 'all',
  onClose,
  onOpenFile,
  onRunAction,
  onFindInFiles,
}) => {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchEverywhereScope>(initialScope);
  const [results, setResults] = useState<any[]>([]);
  const [resultsQuery, setResultsQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [selIdx, setSelIdx] = useState(0);
  const reqSeqRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setScope(initialScope);
    setQuery('');
    setResults([]);
    setResultsQuery('');
    setSelIdx(0);
  }, [open, initialScope]);

  const fetchForQuery = async (q: string, curScope: SearchEverywhereScope, signal?: AbortSignal) => {
    const matchedActions = IDE_ACTIONS
      .filter((a) => !q || a.name.toLowerCase().includes(q.toLowerCase()) || a.detail.toLowerCase().includes(q.toLowerCase()))
      .map((a) => ({ kind: 'action', name: a.name, detail: a.detail, id: a.id }));

    if (curScope === 'actions') {
      return matchedActions;
    }

    const items = await api<any[]>(
      `/api/search/everywhere?q=${encodeURIComponent(q)}&scope=${encodeURIComponent(curScope)}&limit=100`,
      signal ? { signal } : undefined,
    );
    const filtered = Array.isArray(items) ? items : [];
    const combined = curScope === 'all' ? [...filtered, ...matchedActions.slice(0, 8)] : filtered;
    if (q && onFindInFiles && combined.length === 0) {
      combined.push({
        kind: 'find-in-files',
        name: `在全部文件内容中搜索 "${q}"`,
        detail: 'Find in Files · ⌘⇧F',
        query: q,
      });
    }
    return combined;
  };

  useEffect(() => {
    if (!open) return;
    const seq = ++reqSeqRef.current;
    const ctrl = new AbortController();
    const q = query.trim();

    if (scope === 'actions') {
      fetchForQuery(q, scope).then((list) => {
        if (seq !== reqSeqRef.current) return;
        setLoading(false);
        setResults(list);
        setResultsQuery(q);
        setSelIdx(0);
      });
      return () => ctrl.abort();
    }

    setLoading(true);
    const delay = q ? 50 : 10;
    const timer = setTimeout(async () => {
      try {
        const combined = await fetchForQuery(q, scope, ctrl.signal);
        if (seq !== reqSeqRef.current) return;
        setResults(combined);
        setResultsQuery(q);
        setSelIdx(0);
      } catch (e: any) {
        if (e?.name === 'AbortError' || seq !== reqSeqRef.current) return;
        const matchedActions = IDE_ACTIONS
          .filter((a) => !q || a.name.toLowerCase().includes(q.toLowerCase()) || a.detail.toLowerCase().includes(q.toLowerCase()))
          .map((a) => ({ kind: 'action', name: a.name, detail: a.detail, id: a.id }));
        setResults(scope === 'all' ? matchedActions : []);
        setResultsQuery(q);
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    }, delay);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, scope, open]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-se-idx="${selIdx}"]`) as HTMLElement | null;
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [selIdx]);

  if (!open) return null;

  const activate = (item: any) => {
    if (!item) return;
    if (item.kind === 'action') onRunAction(item.id);
    else if (item.kind === 'find-in-files') onFindInFiles?.(item.query || query.trim());
    else onOpenFile(item.path, item.line);
    onClose();
  };

  const handleEnterKey = async () => {
    const q = query.trim();
    if (resultsQuery === q && !loading) {
      activate(results[selIdx] || results[0]);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const fresh = await fetchForQuery(q, scope);
      if (seq !== reqSeqRef.current) return;
      setResults(fresh);
      setResultsQuery(q);
      setSelIdx(0);
      if (fresh.length > 0) activate(fresh[0]);
    } catch {
      // ignore
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  const scopeLabels: Record<SearchEverywhereScope, string> = {
    all: 'All',
    classes: 'Classes',
    files: 'Files',
    symbols: 'Symbols',
    actions: 'Actions',
  };

  const visibleResults = resultsQuery === query.trim() ? results : [];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="search-everywhere-modal" style={{ width: 700 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-toolbar)' }}>
          <div className="segmented">
            {(['all', 'classes', 'files', 'symbols', 'actions'] as const).map((s) => (
              <button key={s} className={`seg-btn ${scope === s ? 'active' : ''}`} onClick={() => setScope(s)}>
                {scopeLabels[s]}
              </button>
            ))}
          </div>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)' }}>
            <span className="kbd">⇧⇧</span> <span className="kbd">⌘O</span> <span className="kbd">⌘⇧O</span> <span className="kbd">⌘⇧A</span>
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', padding: '10px 14px', gap: 9, borderBottom: '1px solid var(--border)' }}>
          <Search size={15} color="var(--accent-text)" />
          <input
            autoFocus
            data-testid="search-everywhere-input"
            style={{ flex: 1, background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: 14, outline: 'none' }}
            placeholder={
              scope === 'classes' ? 'Go to Class / Interface / FQN (e.g. ResumeOrderHandler, ROH, com.jd...Handler)...'
                : scope === 'files' ? 'Go to File (supports path, FQN, file:line e.g. App.tsx:120)...'
                  : scope === 'symbols' ? 'Go to Symbol (supports Class#method, FQN#method, CamelCase)...'
                    : scope === 'actions' ? 'Find Action (e.g. Git, Merge, Migrate, Theme, Preview, Update)...'
                      : 'Search Everywhere: Class#method, FQN, file:line, CamelCase, or action...'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') { e.preventDefault(); setSelIdx((i) => Math.min(i + 1, Math.max(0, visibleResults.length - 1))); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSelIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter') { e.preventDefault(); handleEnterKey(); }
            }}
          />
          {loading && <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>检索中…</span>}
        </div>
        <div ref={listRef} data-testid="search-everywhere-results" data-results-query={resultsQuery} style={{ maxHeight: 420, overflow: 'auto', padding: '5px 2px' }}>
          {visibleResults.map((r, i) => {
            const symKind = r.kind?.startsWith('symbol:') ? r.kind.replace('symbol:', '') : '';
            const ownerLabel = r.container
              ? (r.package ? `${r.package}.${r.container}` : r.container)
              : (r.package || '');
            const rightDetail = r.kind === 'action' || r.kind === 'find-in-files'
              ? r.detail
              : `${r.relPath || r.detail || ''}${r.line && !String(r.relPath || r.detail || '').endsWith(`:${r.line}`) ? `:${r.line}` : ''}`;
            return (
              <div
                key={`${r.kind}-${r.path || r.id || r.name}-${r.line || 0}-${i}`}
                data-se-idx={i}
                data-testid="search-everywhere-item"
                className={`tree-row ${i === selIdx ? 'selected' : ''}`}
                style={{ height: 32, padding: '0 10px', borderRadius: 6, gap: 7 }}
                title={`${r.name}${ownerLabel ? ` (${ownerLabel})` : ''} — ${rightDetail}`}
                onMouseEnter={() => setSelIdx(i)}
                onClick={() => activate(r)}
              >
                {r.kind === 'action' ? <Command size={13} color="var(--accent-text)" style={{ flexShrink: 0 }} /> :
                  r.kind === 'find-in-files' ? <FileSearch size={13} color="var(--green-bright)" style={{ flexShrink: 0 }} /> :
                    r.kind === 'dir' ? <Folder size={13} color="var(--accent-text)" style={{ flexShrink: 0 }} /> :
                      r.kind === 'file' ? <FileCode size={13} color="var(--cyan)" style={{ flexShrink: 0 }} /> :
                        <Hash size={13} color="var(--orange)" style={{ flexShrink: 0 }} />}
                <span style={{ fontWeight: 600, flexShrink: 0 }}>{r.name}</span>
                {symKind && (
                  <span className="pill" style={{ fontSize: 9.5, flexShrink: 0 }}>{symKind}</span>
                )}
                {ownerLabel && (
                  <span style={{ color: 'var(--text-muted)', fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 230 }}>
                    ({ownerLabel})
                  </span>
                )}
                <span style={{ color: i === selIdx ? 'var(--accent-text)' : 'var(--text-secondary)', fontSize: 11.2, marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 290 }}>
                  {rightDetail}
                </span>
              </div>
            );
          })}
          {!loading && visibleResults.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>No matches found.</div>
          )}
          {loading && visibleResults.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>正在检索工程文件与符号…</div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 12px', borderTop: '1px solid var(--border)', background: 'var(--bg-toolbar)', fontSize: 11, color: 'var(--text-muted)' }}>
          <div style={{ display: 'flex', gap: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span className="kbd">↑↓</span> Navigate</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span className="kbd">↵</span> Open</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span className="kbd">Esc</span> Dismiss</span>
          </div>
          <span>{loading ? 'Indexing...' : `${visibleResults.length} item(s)`}</span>
        </div>
      </div>
    </div>
  );
};

interface GlobalSearchPanelProps {
  workspaceRoot?: string;
  onOpenFile: (path: string, line?: number) => void;
  onFilesModified?: () => void;
  initialScope?: { glob: string; query?: string; replace?: boolean; nonce: number } | null;
}

export const GlobalSearchPanel: React.FC<GlobalSearchPanelProps> = React.memo(({ workspaceRoot, onOpenFile, onFilesModified, initialScope }) => {
  const { showConfirm } = useDialog();
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [includeGlob, setIncludeGlob] = useState('');
  const [excludeGlob, setExcludeGlob] = useState('');
  const [result, setResult] = useState<any>(null);
  const [status, setStatus] = useState('');
  const reqSeqRef = useRef(0);

  useEffect(() => {
    setResult(null);
    setStatus('');
  }, [workspaceRoot]);

  const runSearch = async (overrideQuery?: string, overrideGlob?: string) => {
    const q = (overrideQuery !== undefined ? overrideQuery : query).trim();
    const inc = overrideGlob !== undefined ? overrideGlob : includeGlob;
    if (!q) return;
    const seq = ++reqSeqRef.current;
    setStatus('Searching...');
    try {
      const r = await api<any>('/api/search/grep', {
        method: 'POST',
        body: JSON.stringify({
          query: q,
          regex,
          caseSensitive,
          wholeWord,
          includeGlob: inc,
          excludeGlob,
          maxResults: 500,
        }),
      });
      if (seq !== reqSeqRef.current) return;
      setResult(r);
      setStatus(
        `${r.totalMatches} match(es) across ${r.filesScanned} file(s)${r.truncated ? ' (已截断)' : ''}`,
      );
    } catch (e: any) {
      if (seq !== reqSeqRef.current) return;
      setStatus(`Error: ${e.message}`);
    }
  };

  useEffect(() => {
    if (!initialScope?.nonce) return;
    const nextGlob = initialScope.glob || '';
    setIncludeGlob(nextGlob);
    if (typeof initialScope.replace === 'boolean') {
      setShowReplace(initialScope.replace);
    }
    if (initialScope.query) {
      setQuery(initialScope.query);
      runSearch(initialScope.query, nextGlob);
    }
  }, [initialScope?.nonce]);

  const doSearch = () => runSearch();

  const doReplaceAll = async () => {
    if (!query.trim()) return;
    const ok = await showConfirm({
      title: '全局替换确认 · Replace in Files',
      message: `确定在工作区所有匹配文件中将 "${query}" 替换为 "${replacement}" 吗？`,
      confirmText: '全部替换',
    });
    if (!ok) return;
    try {
      const r = await api<any>('/api/search/replace', {
        method: 'POST',
        body: JSON.stringify({ query, replacement, regex, caseSensitive, wholeWord, includeGlob, excludeGlob }),
      });
      setStatus(`Replaced ${r.replacements} match(es) in ${r.filesModified} file(s)`);
      onFilesModified?.();
      doSearch();
    } catch (e: any) {
      setStatus(`Replace error: ${e.message}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span>Find in Files</span>
        <button className="btn btn-ghost btn-sm" onClick={() => setShowReplace(!showReplace)} title="Toggle Replace">
          <Replace size={13} />
        </button>
      </div>
      <div style={{ padding: 8, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', gap: 4 }}>
          <input className="input" style={{ flex: 1 }} placeholder="Search query..." value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
          <button className="btn btn-primary btn-sm" onClick={doSearch}><Search size={12} /></button>
        </div>
        {showReplace && (
          <div style={{ display: 'flex', gap: 4 }}>
            <input className="input" style={{ flex: 1 }} placeholder="Replace with..." value={replacement} onChange={(e) => setReplacement(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && doReplaceAll()} />
            <button className="btn btn-danger btn-sm" onClick={doReplaceAll}>All</button>
          </div>
        )}
        <div style={{ display: 'flex', gap: 4 }}>
          <input className="input mono" style={{ flex: 1, minWidth: 0 }} placeholder="Include (e.g. *.java, jdl-eca-api)" value={includeGlob} onChange={(e) => setIncludeGlob(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
          <input className="input mono" style={{ width: 96, minWidth: 0 }} placeholder="Exclude" value={excludeGlob} onChange={(e) => setExcludeGlob(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && doSearch()} title="排除文件或目录掩码 (e.g. *.log, **/test/**)" />
        </div>
        <div style={{ display: 'flex', gap: 8, fontSize: 11, color: 'var(--text-secondary)' }}>
          <label><input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} /> Aa</label>
          <label><input type="checkbox" checked={wholeWord} onChange={(e) => setWholeWord(e.target.checked)} /> Word</label>
          <label><input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} /> .*</label>
        </div>
        {status && <div style={{ fontSize: 11, color: 'var(--cyan)' }}>{status}</div>}
      </div>
      <div className="panel-body" style={{ padding: 4 }}>
        {(result?.matches || []).map((m: any, i: number) => (
          <div
            key={`${m.path}-${m.line}-${m.column}-${i}`}
            className="tree-row"
            style={{ flexDirection: 'column', alignItems: 'flex-start', height: 'auto', padding: '5px 8px', borderBottom: '1px solid var(--border)' }}
            onClick={() => onOpenFile(m.path, m.line)}
          >
            <div style={{ fontSize: 11, color: 'var(--cyan)' }}>{m.relPath}:{m.line}</div>
            <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-primary)', width: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {m.preview.trim()}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});
