import React, { useEffect, useState } from 'react';
import { Search, FileCode, Hash, Command, Replace, X } from 'lucide-react';
import { api } from '../../api/client';
import { ImportedTheme } from '../../types';
import { useDialog } from './DialogContext';

export type SearchEverywhereScope = 'all' | 'classes' | 'files' | 'symbols' | 'actions';

interface SearchEverywhereModalProps {
  open: boolean;
  initialScope?: SearchEverywhereScope;
  onClose: () => void;
  onOpenFile: (path: string, line?: number) => void;
  onRunAction: (actionId: string) => void;
}

const IDE_ACTIONS = [
  { id: 'new-project', name: '新建项目向导 (New Project Wizard: Java / Spring Boot / Python / Go / Web)', detail: 'File · New Project' },
  { id: 'open-feature-hub', name: '打开全景功能矩阵 (All 30+ Features & Command Hub)', detail: 'View · Feature Hub' },
  { id: 'toggle-web-preview', name: 'WebStorm 内置网页与响应式实时预览 (Live Browser Preview)', detail: 'WebStorm Preview' },
  { id: 'toggle-file-preview', name: '切换 Markdown / Mermaid / HTML / CSV / OpenAPI 分屏预览', detail: 'Editor · Live Preview' },
  { id: 'edit-run-configs', name: '运行与调试配置管理 (Edit Run/Debug Configurations...)', detail: 'Run · Configurations' },
  { id: 'open-maven-settings', name: 'Maven 路径、settings.xml 与本地仓库配置', detail: 'Settings · Maven' },
  { id: 'check-updates', name: '检查更新与一键无感热升级 (Check for Updates · 100% 保留配置状态)', detail: 'Help · Seamless Update' },
  { id: 'open-download-portal', name: '官方安装包下载门户 (evergreen-8b.vercel.app/masterbrain)', detail: 'Help · Portal' },
  { id: 'git-clone', name: '从 Git 克隆 / 拉取工程 (Get from Version Control...)', detail: 'File / Git' },
  { id: 'new-file', name: '新建文件 (New File...)', detail: 'File' },
  { id: 'new-folder', name: '新建文件夹 / 包 (New Directory...)', detail: 'File' },
  { id: 'inline-ai-edit', name: '✨ AI 可视化内联改写 / 生成代码 (⌘I / Ctrl+I)', detail: 'Visual AI Inline Edit' },
  { id: 'open-folder', name: 'Open Project Folder...', detail: 'Workspace Action' },
  { id: 'vcs-popup', name: 'Git / VCS Operations Quick Popup (Ctrl+V / Alt+`)', detail: 'VCS Quick Menu' },
  { id: 'resolve-conflicts', name: 'Git: Resolve Merge Conflicts (3-Way Hunk Merger)', detail: 'Git Merge' },
  { id: 'file-structure', name: 'File Structure Popup (⌘F12 / Ctrl+F12)', detail: 'Navigate' },
  { id: 'goto-class', name: 'Go to Class... (⌘O / Ctrl+N)', detail: 'Navigate' },
  { id: 'goto-symbol', name: 'Go to Symbol... (⌘⌥O)', detail: 'Navigate' },
  { id: 'last-edit-location', name: 'Navigate to Last Edit Location (⌘⇧⌫)', detail: 'Navigate' },
  { id: 'locate-in-tree', name: 'Select Opened File in Project Tree (Alt+F1)', detail: 'Navigate' },
  { id: 'open-migrate', name: '一键导入 IntelliJ / VS Code / Eclipse 全部配置与插件', detail: '1-Click IDE Migration Wizard' },
  { id: 'open-marketplace', name: '插件市场一键搜索安装 (Open VSX & JetBrains)', detail: 'Plugin Marketplace' },
  { id: 'open-doctor', name: 'Environment Doctor & Multi-IDE Ecosystem', detail: 'Diagnostics · Zero-Config' },
  { id: 'new-scratch-sql', name: 'New SQL Scratch File (⌘⇧N)', detail: 'Scratch · DB Fusion' },
  { id: 'new-scratch-http', name: 'New HTTP Request Scratch File', detail: 'Scratch · REST Client' },
  { id: 'new-scratch-py', name: 'New Python Scratch File', detail: 'Scratch · PyCharm' },
  { id: 'db-autodiscover', name: 'Database: Auto-Discover from Project Configs', detail: 'DataGrip Fusion' },
  { id: 'toggle-db', name: 'Database Explorer & SQL Console (MySQL / PG / SQLite)', detail: 'DataGrip Tool' },
  { id: 'toggle-compare', name: 'Beyond Compare: Folder / Text / Hex Diff', detail: 'Compare Tool' },
  { id: 'show-ports', name: 'Local Listening Ports & Kill Process', detail: 'Dev Services' },
  { id: 'toggle-git', name: 'Git Commit & Local Changes (⌘K)', detail: 'VCS Tool' },
  { id: 'toggle-git-log', name: 'Git Log Graph, Branches & Stash Diff (Alt+9)', detail: 'VCS Tool' },
  { id: 'toggle-ai', name: 'AI Hub (DeepSeek / 豆包 / MiniMax / Claude / Codex / Antigravity)', detail: 'AI Assistant' },
  { id: 'toggle-maven', name: 'Maven, Gradle & Python Toolchain', detail: 'Build & Run' },
  { id: 'toggle-terminal', name: 'Toggle Embedded Terminal (⌘`)', detail: 'Terminal' },
  { id: 'global-search', name: 'Find & Replace in Files (⌘⇧F)', detail: 'Search' },
  { id: 'toggle-split', name: 'Toggle Split Editor Right (⌘\\)', detail: 'Editor' },
  { id: 'toggle-blame', name: 'Toggle Git Blame (Annotate)', detail: 'Git' },
  { id: 'cycle-theme', name: '切换界面外观主题 (Cyber Carbon / Tactical Onyx / Polar Light)', detail: 'View · Theme' },
  { id: 'trim-memory', name: '立即释放空闲内存与 GC 回收 (<100MB Memory Trim)', detail: 'System · Performance' },
  { id: 'open-settings', name: 'Settings & Keymap (Ctrl+Alt+S · IntelliJ / VS Code / Eclipse)', detail: 'Preferences' },
];

export const SearchEverywhereModal: React.FC<SearchEverywhereModalProps> = ({
  open,
  initialScope = 'all',
  onClose,
  onOpenFile,
  onRunAction,
}) => {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchEverywhereScope>(initialScope);
  const [results, setResults] = useState<any[]>([]);
  const [selIdx, setSelIdx] = useState(0);

  useEffect(() => {
    if (!open) return;
    setScope(initialScope);
    setQuery('');
    setSelIdx(0);
  }, [open, initialScope]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(async () => {
      const q = query.trim();
      const matchedActions = IDE_ACTIONS
        .filter((a) => !q || a.name.toLowerCase().includes(q.toLowerCase()) || a.detail.toLowerCase().includes(q.toLowerCase()))
        .map((a) => ({ kind: 'action', name: a.name, detail: a.detail, id: a.id }));

      if (scope === 'actions') {
        setResults(matchedActions);
        setSelIdx(0);
        return;
      }

      try {
        const items = await api<any[]>(`/api/search/everywhere?q=${encodeURIComponent(q)}&scope=${encodeURIComponent(scope)}`);
        const filtered = items || [];
        const combined = scope === 'all' ? [...filtered, ...matchedActions.slice(0, 8)] : filtered;
        setResults(combined);
        setSelIdx(0);
      } catch {
        setResults(matchedActions);
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [query, scope, open]);

  if (!open) return null;

  const activate = (item: any) => {
    if (!item) return;
    if (item.kind === 'action') onRunAction(item.id);
    else onOpenFile(item.path, item.line);
    onClose();
  };

  const scopeLabels: Record<SearchEverywhereScope, string> = {
    all: 'All',
    classes: 'Classes',
    files: 'Files',
    symbols: 'Symbols',
    actions: 'Actions',
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ width: 670 }} onClick={(e) => e.stopPropagation()}>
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
            style={{ flex: 1, background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: 14, outline: 'none' }}
            placeholder={
              scope === 'classes' ? 'Go to Class / Interface / Struct (CamelCase supported, e.g. GHP)...'
                : scope === 'files' ? 'Go to File (supports file:line syntax, e.g. App.tsx:120)...'
                  : scope === 'symbols' ? 'Go to Symbol (class, method, function, field)...'
                    : scope === 'actions' ? 'Find Action (e.g. Git, Merge, Migrate, Theme, Preview, Update)...'
                      : 'Search Everywhere: file:line, CamelCase class/method, or IDE action...'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') { e.preventDefault(); setSelIdx((i) => Math.min(i + 1, Math.max(0, results.length - 1))); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSelIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter') { e.preventDefault(); activate(results[selIdx]); }
            }}
          />
        </div>
        <div style={{ maxHeight: 410, overflow: 'auto', padding: '5px 2px' }}>
          {results.map((r, i) => (
            <div
              key={`${r.kind}-${r.path || r.id}-${r.line || i}`}
              className={`tree-row ${i === selIdx ? 'selected' : ''}`}
              style={{ height: 32, padding: '0 10px', borderRadius: 6 }}
              onMouseEnter={() => setSelIdx(i)}
              onClick={() => activate(r)}
            >
              {r.kind === 'action' ? <Command size={13} color="var(--accent-text)" /> :
                r.kind === 'file' ? <FileCode size={13} color="var(--cyan)" /> :
                  <Hash size={13} color="var(--orange)" />}
              <span style={{ fontWeight: 600 }}>{r.name}</span>
              {r.kind?.startsWith('symbol:') && (
                <span className="pill" style={{ fontSize: 9.5 }}>{r.kind.replace('symbol:', '')}</span>
              )}
              <span style={{ color: i === selIdx ? 'var(--accent-text)' : 'var(--text-secondary)', fontSize: 11.5, marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 320 }}>
                {r.detail}{r.line && !String(r.detail || '').endsWith(`:${r.line}`) ? `:${r.line}` : ''}
              </span>
            </div>
          ))}
          {results.length === 0 && <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>No matches found.</div>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 12px', borderTop: '1px solid var(--border)', background: 'var(--bg-toolbar)', fontSize: 11, color: 'var(--text-muted)' }}>
          <div style={{ display: 'flex', gap: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span className="kbd">↑↓</span> Navigate</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span className="kbd">↵</span> Open</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span className="kbd">Esc</span> Dismiss</span>
          </div>
          <span>{results.length} item(s)</span>
        </div>
      </div>
    </div>
  );
};

interface GlobalSearchPanelProps {
  onOpenFile: (path: string, line?: number) => void;
  initialScope?: { glob: string; replace?: boolean; nonce: number } | null;
}

export const GlobalSearchPanel: React.FC<GlobalSearchPanelProps> = ({ onOpenFile, initialScope }) => {
  const { showConfirm } = useDialog();
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [includeGlob, setIncludeGlob] = useState('');
  const [result, setResult] = useState<any>(null);
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (!initialScope?.nonce) return;
    setIncludeGlob(initialScope.glob || '');
    if (typeof initialScope.replace === 'boolean') {
      setShowReplace(initialScope.replace);
    }
  }, [initialScope?.nonce]);

  const doSearch = async () => {
    if (!query.trim()) return;
    setStatus('Searching...');
    try {
      const r = await api<any>('/api/search/grep', {
        method: 'POST',
        body: JSON.stringify({ query, regex, caseSensitive, wholeWord, includeGlob, maxResults: 500 }),
      });
      setResult(r);
      setStatus(`${r.totalMatches} match(es) across ${r.filesScanned} file(s)`);
    } catch (e: any) {
      setStatus(`Error: ${e.message}`);
    }
  };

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
        body: JSON.stringify({ query, replacement, regex, caseSensitive, wholeWord, includeGlob }),
      });
      setStatus(`Replaced ${r.replacements} match(es) in ${r.filesModified} file(s)`);
      doSearch();
    } catch (e: any) {
      setStatus(`Replace error: ${e.message}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span>Find in Files (Ctrl+Shift+F)</span>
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
            <input className="input" style={{ flex: 1 }} placeholder="Replace with..." value={replacement} onChange={(e) => setReplacement(e.target.value)} />
            <button className="btn btn-danger btn-sm" onClick={doReplaceAll}>All</button>
          </div>
        )}
        <input className="input mono" placeholder="File mask (e.g. *.java, *.py)" value={includeGlob} onChange={(e) => setIncludeGlob(e.target.value)} />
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
};

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  theme: string;
  fontSize: number;
  tabSize: number;
  keymap: string;
  appState?: any;
  importedThemes: ImportedTheme[];
  onOpenMigrate?: () => void;
  onSave: (patch: Record<string, any>) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open, onClose, theme, fontSize, tabSize, keymap, appState, importedThemes, onOpenMigrate, onSave,
}) => {
  if (!open) return null;
  const shortcuts = [
    ['Shift + Shift', 'Search Everywhere (IntelliJ: Classes, Files, Symbols, Actions)'],
    ['⌘O / Ctrl+N', 'Go to Class / Interface / Struct (IntelliJ)'],
    ['⌘⇧O / Ctrl+Shift+N', 'Go to File (supports file:line syntax, e.g. App.tsx:120)'],
    ['⌘⌥O / Ctrl+Alt+Shift+N', 'Go to Symbol (IntelliJ)'],
    ['⌘⇧A / ⌘⇧P', 'Find Action / Command Palette (IntelliJ / VS Code)'],
    ['⌘F12 / Ctrl+F12', 'File Structure Popup — fuzzy jump to class/method/field (IntelliJ)'],
    ['⌘B / ⌘+Click / F12', 'Go to Declaration or Usages (auto-switches to Usages on definition!)'],
    ['⌘⌥B / Ctrl+Alt+B', 'Go to Implementation(s) (Java / TS / Python / Go / Rust)'],
    ['Alt + F7 / ⌘⇧G', 'Find Usages Across Project (IntelliJ / Eclipse)'],
    ['⌘⇧⌫ / Ctrl+Shift+⌫', 'Navigate to Last Edit Location (IntelliJ)'],
    ['⌘⌥←/→ · ⌘[/] · Alt+←/→', 'Navigate Back / Forward History (IntelliJ)'],
    ['Alt + F1', 'Select Opened File in Project Tree (IntelliJ)'],
    ['F2 / Shift+F2', 'Next / Previous Highlighted Error (IntelliJ) · Rename in VS Code'],
    ['Shift+F6 / ⌥⇧R', 'Safe Symbol Rename with Preview (IntelliJ / Eclipse)'],
    ['Ctrl+V (Mac) / Alt+`', 'VCS Operations Quick Popup (Commit, Pull, Push, Compare, Stash, Merge)'],
    ['⌘K / ⌘T / ⌘⇧K', 'Git Commit / Update (Pull) / Push with Conflict & Push-Rejected Recovery'],
    ['⌘E', 'Recent Files & Tool Windows Switcher'],
    ['⌘⇧F', 'Find & Replace in Files (Format in Eclipse keymap)'],
    ['⌘⇧Enter', 'Execute Selected SQL in Active Database'],
    ['⌘⌥L', 'Reformat Code (JSON / XML / SQL / Go / Python)'],
    ['⌘L / ⌘G', 'Go to Line'],
    ['F11', 'Toggle Bookmark at Current Line'],
    ['⌘` / ⌘\\ / ⌘,', 'Embedded Terminal / Split Editor / Settings & Keymap'],
  ];
  const customKbs: any[] = appState?.customKeybindings || [];
  const importedSdks: any[] = appState?.importedSdks || [];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ width: 650, maxHeight: '85vh' }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span>Settings &amp; Multi-IDE Keymap (IntelliJ · VS Code · Eclipse)</span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {onOpenMigrate && (
              <button className="btn btn-primary btn-sm" onClick={() => { onClose(); onOpenMigrate(); }}>
                一键从 IntelliJ / VS Code / Eclipse 导入
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, overflow: 'auto' }}>
          {appState?.lastMigratedFrom && (
            <div style={{ fontSize: 11.5, color: 'var(--green-bright)', background: 'rgba(94,194,110,0.08)', border: '1px solid rgba(94,194,110,0.3)', borderRadius: 7, padding: '6px 10px' }}>
              ✓ 已同步历史配置来源：<b>{appState.lastMigratedFrom}</b>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>UI &amp; Editor Theme</span>
              <select className="select" value={theme} onChange={(e) => onSave({ activeTheme: e.target.value })}>
                <option value="darcula">JetBrains Darcula (Islands Dark)</option>
                <option value="islands-dark">Midnight Obsidian Pro</option>
                <option value="intellij-light">IntelliJ Daylight Light</option>
                {importedThemes.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} (Imported Theme)</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Keymap Preset</span>
              <select className="select" value={keymap} onChange={(e) => onSave({ keymap: e.target.value })}>
                <option value="intellij-mac">IntelliJ IDEA Classic (macOS)</option>
                <option value="intellij-win">IntelliJ IDEA Classic (Windows/Linux)</option>
                <option value="vscode">VS Code (⌘⇧P / ⌘P / F2)</option>
                <option value="eclipse">Eclipse (⌘⇧R / ⌘⇧T / ⌥⇧R / ⌘⇧F Format)</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Editor Font Family</span>
              <input
                className="input mono"
                placeholder="JetBrains Mono, Fira Code"
                value={appState?.fontFamily || ''}
                onChange={(e) => onSave({ fontFamily: e.target.value })}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Editor Font Size ({fontSize}px)</span>
              <input className="input" type="number" min={10} max={24} value={fontSize} onChange={(e) => onSave({ fontSize: Number(e.target.value) })} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Tab Size &amp; Indentation</span>
              <select className="select" value={tabSize} onChange={(e) => onSave({ tabSize: Number(e.target.value) })}>
                <option value={2}>2 spaces</option>
                <option value={4}>4 spaces</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Word Wrap</span>
              <select className="select" value={appState?.wordWrap || 'off'} onChange={(e) => onSave({ wordWrap: e.target.value })}>
                <option value="off">Off</option>
                <option value="on">On (Soft Wrap)</option>
                <option value="bounded">Bounded</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Default Encoding</span>
              <input className="input mono" value={appState?.encoding || 'UTF-8'} onChange={(e) => onSave({ encoding: e.target.value })} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>HTTP Proxy (Migrated / Optional)</span>
              <input className="input mono" placeholder="http://127.0.0.1:7890" value={appState?.httpProxy || ''} onChange={(e) => onSave({ httpProxy: e.target.value })} />
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12, color: 'var(--text-secondary)', padding: '6px 10px', borderRadius: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input type="checkbox" checked={appState?.insertSpaces !== false} onChange={(e) => onSave({ insertSpaces: e.target.checked })} /> Insert Spaces
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!appState?.minimap} onChange={(e) => onSave({ minimap: e.target.checked })} /> Show Minimap
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!appState?.formatOnSave} onChange={(e) => onSave({ formatOnSave: e.target.checked })} /> Format on Save
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!appState?.trimTrailingWhitespace} onChange={(e) => onSave({ trimTrailingWhitespace: e.target.checked })} /> Trim Trailing Whitespace
            </label>
          </div>

          {importedSdks.length > 0 && (
            <div>
              <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 5 }}>已同步本机 SDK / JDK / Python ({importedSdks.length})</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {importedSdks.slice(0, 8).map((sdk, idx) => (
                  <div key={idx} style={{ display: 'flex', gap: 8, fontSize: 11, padding: '4px 8px', borderRadius: 6, background: 'var(--bg-panel-alt)', alignItems: 'center' }}>
                    <span className="pill pill-blue">{sdk.kind.toUpperCase()}</span>
                    <b>{sdk.name || sdk.kind}</b>
                    <span className="mono" style={{ color: 'var(--text-muted)', marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sdk.path}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {customKbs.length > 0 && (
            <div>
              <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 5 }}>已导入自定义快捷键映射 ({customKbs.length})</div>
              <table className="data-table">
                <tbody>
                  {customKbs.slice(0, 12).map((kb, i) => (
                    <tr key={i}>
                      <td style={{ width: 90 }}><span className="pill">{kb.source}</span></td>
                      <td style={{ width: 145, color: 'var(--cyan)', fontWeight: 600 }}>{kb.key}</td>
                      <td className="mono">{kb.command}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div>
            <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6 }}>Unified Multi-IDE Keyboard Shortcuts Reference</div>
            <table className="data-table">
              <tbody>
                {shortcuts.map(([k, desc]) => (
                  <tr key={k}>
                    <td style={{ width: 175, color: 'var(--cyan)', fontWeight: 600 }}>{k}</td>
                    <td style={{ fontFamily: 'var(--font-ui)' }}>{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
