import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Archive, ArrowLeftRight, Download, Eye, GitBranch,
  GitCommit, GitMerge, History, Layers, ListTree, Search, Upload, X,
} from 'lucide-react';
import { SymbolItem } from '../../types';
import { fmtShortcut } from '../../utils/platform';

function fuzzyMatch(query: string, text: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const t = text.toLowerCase();
  if (t.includes(q)) return true;
  let qi = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

function kindBadge(kind: string): { label: string; cls: string } {
  switch (kind) {
    case 'class': case 'record': return { label: 'CLS', cls: 'pill-blue' };
    case 'interface': case 'trait': return { label: 'INT', cls: 'pill-green' };
    case 'struct': case 'type': return { label: 'STR', cls: 'pill-blue' };
    case 'enum': return { label: 'ENM', cls: 'pill-orange' };
    case 'method': return { label: 'MTD', cls: 'pill-orange' };
    case 'function': return { label: 'FN', cls: 'pill-orange' };
    case 'mapper': return { label: 'XML', cls: 'pill-green' };
    case 'field': return { label: 'FLD', cls: 'pill' };
    default: return { label: kind.slice(0, 3).toUpperCase(), cls: 'pill' };
  }
}

/* ==================== 1. FILE STRUCTURE POPUP (IntelliJ ⌘F12 / Ctrl+F12) ==================== */
interface FileStructureModalProps {
  open: boolean;
  fileName: string;
  symbols: SymbolItem[];
  onClose: () => void;
  onJump: (line: number, col?: number) => void;
}

export const FileStructureModal: React.FC<FileStructureModalProps> = ({
  open, fileName, symbols, onClose, onJump,
}) => {
  const [query, setQuery] = useState('');
  const [selIdx, setSelIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelIdx(0);
    }
  }, [open]);

  const filtered = useMemo(() => {
    return (symbols || []).filter((s) =>
      fuzzyMatch(query, `${s.container || ''} ${s.name} ${s.kind}`),
    );
  }, [symbols, query]);

  useEffect(() => {
    setSelIdx(0);
  }, [query]);

  if (!open) return null;

  const pick = (s?: SymbolItem) => {
    if (!s) return;
    onJump(s.line, s.column);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="file-structure-modal" style={{ width: 580 }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <ListTree size={14} color="var(--accent-text)" />
            File Structure — <span className="mono" style={{ color: 'var(--cyan)' }}>{fileName || 'Active File'}</span>
          </span>
          <span className="kbd" data-testid="file-structure-shortcut">{fmtShortcut('⌘F12')}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', padding: '9px 12px', gap: 8, borderBottom: '1px solid var(--border)' }}>
          <Search size={14} color="var(--text-muted)" />
          <input
            autoFocus
            style={{ flex: 1, background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: 13.5, outline: 'none' }}
            placeholder="Filter classes, methods, functions, fields (CamelCase supported)..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') { e.preventDefault(); setSelIdx((i) => Math.min(i + 1, Math.max(0, filtered.length - 1))); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSelIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter') { e.preventDefault(); pick(filtered[selIdx]); }
            }}
          />
        </div>
        <div style={{ maxHeight: 400, overflow: 'auto', padding: '5px 2px' }}>
          {filtered.map((s, i) => {
            const b = kindBadge(s.kind);
            return (
              <div
                key={`${s.name}-${s.line}-${i}`}
                data-testid="file-structure-item"
                data-symbol-name={s.name}
                className={`tree-row ${i === selIdx ? 'selected' : ''}`}
                style={{ height: 31, paddingLeft: s.container && !query ? 24 : 10, paddingRight: 10, gap: 7 }}
                onMouseEnter={() => setSelIdx(i)}
                onClick={() => pick(s)}
              >
                <span className={`pill ${b.cls}`} style={{ fontSize: 9.5, width: 32, justifyContent: 'center' }}>{b.label}</span>
                <span style={{ fontWeight: 600 }}>{s.name}</span>
                {s.detail && (
                  <span className="mono" style={{ fontSize: 11, color: i === selIdx ? 'var(--accent-text)' : 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 200 }}>
                    {s.detail}
                  </span>
                )}
                {s.container && (
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    in {s.container}
                  </span>
                )}
                <span className="mono" style={{ marginLeft: 'auto', fontSize: 11, color: i === selIdx ? 'var(--accent-text)' : 'var(--text-muted)' }}>
                  :{s.line}
                </span>
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
              {symbols.length === 0 ? '当前文件未解析到类/方法结构。' : '无匹配符号。'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 2. MULTI-DEFINITION / IMPLEMENTATION PICKER ==================== */
interface SymbolPickerModalProps {
  open: boolean;
  title: string;
  items: SymbolItem[];
  onClose: () => void;
  onSelect: (sym: SymbolItem) => void;
}

export const SymbolPickerModal: React.FC<SymbolPickerModalProps> = ({
  open, title, items, onClose, onSelect,
}) => {
  const [query, setQuery] = useState('');
  const [selIdx, setSelIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelIdx(0);
    }
  }, [open, title]);

  const filtered = useMemo(() => {
    return (items || []).filter((s) =>
      fuzzyMatch(query, `${s.name} ${s.relPath} ${s.container || ''} ${s.preview || ''}`),
    );
  }, [items, query]);

  if (!open) return null;

  const choose = (s?: SymbolItem) => {
    if (!s) return;
    onSelect(s);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="symbol-picker-modal" style={{ width: 660 }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Layers size={14} color="var(--accent-text)" />
            {title}
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', padding: '8px 12px', gap: 8, borderBottom: '1px solid var(--border)' }}>
          <Search size={14} color="var(--text-muted)" />
          <input
            autoFocus
            style={{ flex: 1, background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: 13, outline: 'none' }}
            placeholder="Filter targets by class, file path, or signature..."
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') { e.preventDefault(); setSelIdx((i) => Math.min(i + 1, Math.max(0, filtered.length - 1))); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSelIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter') { e.preventDefault(); choose(filtered[selIdx]); }
            }}
          />
        </div>
        <div style={{ maxHeight: 380, overflow: 'auto', padding: '5px 2px' }}>
          {filtered.map((s, i) => {
            const b = kindBadge(s.kind);
            return (
              <div
                key={`${s.path}-${s.line}-${i}`}
                data-testid="symbol-picker-item"
                className={`tree-row ${i === selIdx ? 'selected' : ''}`}
                style={{ height: 'auto', padding: '6px 10px', flexDirection: 'column', alignItems: 'stretch', gap: 3 }}
                onMouseEnter={() => setSelIdx(i)}
                onClick={() => choose(s)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <span className={`pill ${b.cls}`} style={{ fontSize: 9.5, width: 32, justifyContent: 'center' }}>{b.label}</span>
                  <span style={{ fontWeight: 600 }}>{s.name}</span>
                  {s.container && <span style={{ fontSize: 11, opacity: 0.78 }}>({s.container})</span>}
                  <span className="mono" style={{ marginLeft: 'auto', fontSize: 11, color: i === selIdx ? 'var(--accent-text)' : 'var(--cyan)' }}>
                    {s.relPath}:{s.line}
                  </span>
                </div>
                {s.preview && (
                  <div className="mono" style={{ fontSize: 11, opacity: 0.75, overflow: 'hidden', textOverflow: 'ellipsis', paddingLeft: 39 }}>
                    {s.preview}
                  </div>
                )}
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>No matching symbols.</div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 3. VCS OPERATIONS QUICK POPUP (IntelliJ Ctrl+V / Alt+`) ==================== */
interface VcsPopupModalProps {
  open: boolean;
  branchName: string;
  conflictCount: number;
  inProgressState?: string;
  branches: { name: string; current?: boolean }[];
  onClose: () => void;
  onAction: (action: string, arg?: string) => void;
}

export const VcsPopupModal: React.FC<VcsPopupModalProps> = ({
  open, branchName, conflictCount, inProgressState, branches, onClose, onAction,
}) => {
  const [selIdx, setSelIdx] = useState(0);
  const [pickingCompare, setPickingCompare] = useState(false);

  useEffect(() => {
    if (open) {
      setSelIdx(0);
      setPickingCompare(false);
    }
  }, [open]);

  const otherBranches = useMemo(() => branches.filter((b) => !b.current), [branches]);

  const items = useMemo(() => {
    const list: { key: string; id: string; label: string; hint: string; danger?: boolean; icon: React.ReactNode }[] = [
      { key: '1', id: 'commit', label: 'Commit Changes...', hint: fmtShortcut('⌘K'), icon: <GitCommit size={13} color="var(--green-bright)" /> },
      { key: '2', id: 'fetch', label: 'Fetch', hint: 'Remote', icon: <Download size={13} color="var(--text-secondary)" /> },
      { key: '3', id: 'pull', label: 'Pull... (Update Project)', hint: fmtShortcut('⌘T'), icon: <Download size={13} color="var(--accent-text)" /> },
      { key: '4', id: 'push', label: 'Push Commits...', hint: fmtShortcut('⌘⇧K'), icon: <Upload size={13} color="var(--green-bright)" /> },
      { key: '5', id: 'branches', label: 'Branches & Smart Checkout...', hint: branchName, icon: <GitBranch size={13} color="var(--cyan)" /> },
      { key: '6', id: 'compare-branch', label: 'Compare Current Branch with...', hint: `${otherBranches.length} branches`, icon: <ArrowLeftRight size={13} color="var(--accent-text)" /> },
      { key: '7', id: 'stash', label: 'Stash / Unstash Changes & Diff Preview...', hint: 'Stash', icon: <Archive size={13} color="var(--orange)" /> },
      { key: '8', id: 'patch', label: 'Create / Apply Patch...', hint: 'Patch', icon: <GitCommit size={13} color="var(--accent-text)" /> },
      {
        key: '9',
        id: 'conflicts',
        label: conflictCount > 0 ? `Resolve Merge Conflicts (${conflictCount} files)` : 'Resolve Conflicts / Merge Status',
        hint: inProgressState || '3-Way',
        danger: conflictCount > 0,
        icon: conflictCount > 0 ? <AlertTriangle size={13} color="var(--red)" /> : <GitMerge size={13} color="var(--orange)" />,
      },
      { key: '0', id: 'log', label: 'Git Log Graph', hint: 'Alt+9', icon: <GitBranch size={13} color="var(--text-secondary)" /> },
      { key: 'r', id: 'remotes', label: 'Manage Remotes...', hint: 'Remote', icon: <GitBranch size={13} color="var(--cyan)" /> },
      { key: 'b', id: 'blame', label: 'Toggle Git Blame (Annotate)', hint: 'Annotate', icon: <Eye size={13} color="var(--text-secondary)" /> },
      { key: 'h', id: 'history', label: 'Local History (Revisions & Revert)', hint: 'Local', icon: <History size={13} color="var(--text-secondary)" /> },
    ];
    return list;
  }, [branchName, conflictCount, inProgressState, otherBranches.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (pickingCompare) setPickingCompare(false);
        else onClose();
        return;
      }
      if (pickingCompare) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelIdx((i) => Math.min(i + 1, items.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelIdx((i) => Math.max(i - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        trigger(items[selIdx]?.id);
      } else {
        const hit = items.find((it) => it.key === e.key.toLowerCase());
        if (hit) {
          e.preventDefault();
          trigger(hit.id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, selIdx, items, pickingCompare]);

  if (!open) return null;

  const trigger = (id?: string) => {
    if (!id) return;
    if (id === 'compare-branch') {
      if (otherBranches.length > 1) {
        setPickingCompare(true);
        return;
      }
      onAction('compare-branch', otherBranches[0]?.name || '');
      onClose();
      return;
    }
    onAction(id);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="vcs-popup-modal" style={{ width: 430 }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <GitBranch size={14} color="var(--accent-text)" />
            {pickingCompare ? `Compare "${branchName}" with...` : 'VCS Operations Popup'}
          </span>
          <span className="kbd">Ctrl+V / Alt+`</span>
        </div>

        {pickingCompare ? (
          <div style={{ padding: '6px 4px', maxHeight: 340, overflow: 'auto' }}>
            {otherBranches.map((b) => (
              <div
                key={b.name}
                className="tree-row"
                style={{ height: 30, padding: '0 10px', gap: 8 }}
                onClick={() => {
                  onAction('compare-branch', b.name);
                  onClose();
                }}
              >
                <GitBranch size={13} color="var(--cyan)" />
                <span style={{ flex: 1, fontWeight: 500 }}>{b.name}</span>
                <span style={{ fontSize: 11, color: 'var(--accent-text)' }}>Compare ⇄</span>
              </div>
            ))}
            {otherBranches.length === 0 && (
              <div style={{ padding: 18, color: 'var(--text-muted)', fontSize: 12, textAlign: 'center' }}>
                当前仓库没有其他分支可供对比。
              </div>
            )}
          </div>
        ) : (
          <div style={{ padding: '6px 4px' }}>
            {items.map((it, idx) => (
              <div
                key={it.id}
                className={`tree-row ${idx === selIdx ? 'selected' : ''}`}
                style={{ height: 32, padding: '0 10px', gap: 9 }}
                onMouseEnter={() => setSelIdx(idx)}
                onClick={() => trigger(it.id)}
              >
                <span className="kbd" style={{ minWidth: 18, justifyContent: 'center' }}>{it.key}</span>
                {it.icon}
                <span style={{ flex: 1, fontWeight: it.danger ? 700 : 500, color: it.danger && idx !== selIdx ? 'var(--red)' : undefined }}>
                  {it.label}
                </span>
                <span style={{ fontSize: 11, color: idx === selIdx ? 'var(--accent-text)' : 'var(--text-muted)' }}>
                  {it.hint}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

/* ==================== 4. JETBRAINS SWITCHER POPUP (Ctrl+Tab) ==================== */
export interface SwitcherTabEntry {
  id: string;
  title: string;
  path?: string;
  dirty?: boolean;
}

interface SwitcherPopupModalProps {
  open: boolean;
  tabs: SwitcherTabEntry[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onTriggerTool: (actionId: string) => void;
  onClose: () => void;
}

const SWITCHER_TOOLS: { key: string; actionId: string; label: string }[] = [
  { key: '1', actionId: 'toggle-project', label: 'Project' },
  { key: '0', actionId: 'toggle-git', label: 'Commit (Git)' },
  { key: '9', actionId: 'toggle-git-log', label: 'Git Log & Branches' },
  { key: '2', actionId: 'toggle-db', label: 'Database Studio' },
  { key: '3', actionId: 'global-search', label: 'Find in Files' },
  { key: '4', actionId: 'toggle-tests', label: 'Test Runner' },
  { key: '5', actionId: 'toggle-pyconsole', label: 'Python Console' },
  { key: '6', actionId: 'toggle-terminal', label: 'Terminal' },
  { key: '7', actionId: 'toggle-maven', label: 'Maven / Gradle / npm' },
  { key: '8', actionId: 'toggle-ai', label: 'AI Studio Hub' },
];

export const SwitcherPopupModal: React.FC<SwitcherPopupModalProps> = ({
  open, tabs, activeTabId, onSelectTab, onTriggerTool, onClose,
}) => {
  const [col, setCol] = useState<'tools' | 'files'>('files');
  const [selIdx, setSelIdx] = useState(0);

  useEffect(() => {
    if (!open) return;
    if (tabs.length > 0) {
      setCol('files');
      const curIdx = tabs.findIndex((t) => t.id === activeTabId);
      setSelIdx(tabs.length > 1 ? (curIdx + 1) % tabs.length : 0);
    } else {
      setCol('tools');
      setSelIdx(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && e.ctrlKey) {
        e.preventDefault();
        if (tabs.length > 0) {
          setCol('files');
          setSelIdx((i) => (e.shiftKey ? (i - 1 + tabs.length) % tabs.length : (i + 1) % tabs.length));
        }
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCol('tools');
        setSelIdx((i) => Math.min(i, SWITCHER_TOOLS.length - 1));
        return;
      }
      if (e.key === 'ArrowRight' && tabs.length > 0) {
        e.preventDefault();
        setCol('files');
        setSelIdx((i) => Math.min(i, tabs.length - 1));
        return;
      }
      const listLen = col === 'tools' ? SWITCHER_TOOLS.length : tabs.length;
      if (e.key === 'ArrowDown' && listLen > 0) {
        e.preventDefault();
        setSelIdx((i) => (i + 1) % listLen);
      } else if (e.key === 'ArrowUp' && listLen > 0) {
        e.preventDefault();
        setSelIdx((i) => (i - 1 + listLen) % listLen);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (col === 'tools') {
          const t = SWITCHER_TOOLS[selIdx];
          if (t) { onTriggerTool(t.actionId); onClose(); }
        } else {
          const f = tabs[selIdx];
          if (f) { onSelectTab(f.id); onClose(); }
        }
      } else if (/^[0-9]$/.test(e.key)) {
        const hit = SWITCHER_TOOLS.find((t) => t.key === e.key);
        if (hit) {
          e.preventDefault();
          onTriggerTool(hit.actionId);
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, col, selIdx, tabs, onSelectTab, onTriggerTool, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="switcher-popup-modal" style={{ width: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Layers size={14} color="var(--accent-text)" /> Switcher
          </span>
          <span className="kbd">Ctrl+Tab</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', minHeight: 280, maxHeight: 400 }}>
          <div style={{ borderRight: '1px solid var(--border)', padding: '6px 4px', overflowY: 'auto', background: 'var(--bg-panel-alt)' }}>
            <div style={{ padding: '2px 10px 5px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
              Tool Windows
            </div>
            {SWITCHER_TOOLS.map((t, idx) => (
              <div
                key={t.key}
                className={`tree-row ${col === 'tools' && selIdx === idx ? 'selected' : ''}`}
                style={{ height: 28, padding: '0 8px', gap: 8 }}
                onMouseEnter={() => { setCol('tools'); setSelIdx(idx); }}
                onClick={() => { onTriggerTool(t.actionId); onClose(); }}
              >
                <span className="kbd" style={{ minWidth: 17, justifyContent: 'center' }}>{t.key}</span>
                <span>{t.label}</span>
              </div>
            ))}
          </div>
          <div style={{ padding: '6px 4px', overflowY: 'auto' }}>
            <div style={{ padding: '2px 10px 5px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
              Open Tabs ({tabs.length})
            </div>
            {tabs.map((f, idx) => (
              <div
                key={f.id}
                className={`tree-row ${col === 'files' && selIdx === idx ? 'selected' : ''}`}
                style={{ height: 28, padding: '0 10px', gap: 8 }}
                onMouseEnter={() => { setCol('files'); setSelIdx(idx); }}
                onClick={() => { onSelectTab(f.id); onClose(); }}
              >
                <span style={{ fontWeight: f.id === activeTabId ? 700 : 500, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {f.title}{f.dirty ? ' •' : ''}
                </span>
                {f.id === activeTabId && <span className="pill pill-blue" style={{ fontSize: 9.5 }}>Active</span>}
              </div>
            ))}
            {tabs.length === 0 && (
              <div style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
                当前没有已打开的编辑器标签页
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==================== 5. REFACTOR THIS QUICK LIST (IntelliJ Ctrl+T) ==================== */
interface RefactorThisModalProps {
  open: boolean;
  symbolWord?: string;
  onAction: (actionId: string) => void;
  onClose: () => void;
}

const REFACTOR_ITEMS: { key: string; id: string; label: string; shortcut: string }[] = [
  { key: '1', id: 'rename-symbol', label: 'Rename... (跨文件安全重命名)', shortcut: '⇧F6' },
  { key: '2', id: 'extract-variable', label: 'Extract / Introduce Variable...', shortcut: '⌘⌥V' },
  { key: '3', id: 'extract-method', label: 'Extract Method / Function...', shortcut: '⌘⌥M' },
  { key: '4', id: 'code-surround-with', label: 'Surround With... (if / try / region)', shortcut: '⌘⌥T' },
  { key: '5', id: 'optimize-imports', label: 'Optimize Imports', shortcut: '⌃⌥O' },
  { key: '6', id: 'format-file', label: 'Reformat Code', shortcut: '⌘⌥L' },
  { key: '7', id: 'edit-toggle-case', label: 'Toggle Case (camelCase ↔ snake_case)', shortcut: '⇧⌘U' },
  { key: '8', id: 'inline-ai-edit', label: 'AI Refactor & Visual Inline Diff...', shortcut: '⌘I' },
];

export const RefactorThisModal: React.FC<RefactorThisModalProps> = ({
  open, symbolWord, onAction, onClose,
}) => {
  const [selIdx, setSelIdx] = useState(0);

  useEffect(() => {
    if (open) setSelIdx(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelIdx((i) => (i + 1) % REFACTOR_ITEMS.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelIdx((i) => (i - 1 + REFACTOR_ITEMS.length) % REFACTOR_ITEMS.length); return; }
      if (e.key === 'Enter') {
        e.preventDefault();
        const it = REFACTOR_ITEMS[selIdx];
        if (it) { onClose(); onAction(it.id); }
        return;
      }
      const hit = REFACTOR_ITEMS.find((it) => it.key === e.key);
      if (hit) {
        e.preventDefault();
        onClose();
        onAction(hit.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, selIdx, onAction, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="refactor-this-modal" style={{ width: 410 }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span>Refactor This{symbolWord ? ` — ${symbolWord}` : ''}</span>
          <span className="kbd">Ctrl+T</span>
        </div>
        <div style={{ padding: '6px 4px' }}>
          {REFACTOR_ITEMS.map((it, idx) => (
            <div
              key={it.id}
              className={`tree-row ${idx === selIdx ? 'selected' : ''}`}
              style={{ height: 31, padding: '0 10px', gap: 9 }}
              onMouseEnter={() => setSelIdx(idx)}
              onClick={() => { onClose(); onAction(it.id); }}
            >
              <span className="kbd" style={{ minWidth: 18, justifyContent: 'center' }}>{it.key}</span>
              <span style={{ flex: 1, fontWeight: 500 }}>{it.label}</span>
              <span className="kbd">{fmtShortcut(it.shortcut)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ==================== 6. QUICK DEFINITION POPUP (IntelliJ ⌥Space / Ctrl+Shift+I) ==================== */
interface QuickDefinitionModalProps {
  open: boolean;
  symbolName: string;
  filePath: string;
  relPath: string;
  line: number;
  snippet: string;
  onOpenInEditor: () => void;
  onClose: () => void;
}

export const QuickDefinitionModal: React.FC<QuickDefinitionModalProps> = ({
  open, symbolName, relPath, line, snippet, onOpenInEditor, onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'Enter' || e.key === 'F4') { e.preventDefault(); onOpenInEditor(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenInEditor, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="quick-definition-modal" style={{ width: 680, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Eye size={14} color="var(--accent-text)" />
            <span>Definition of <code className="mono" style={{ color: 'var(--cyan)' }}>{symbolName}</code></span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{relPath}:{line}</span>
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button className="btn btn-primary btn-sm" onClick={() => { onOpenInEditor(); onClose(); }}>
              Open in Editor (Enter)
            </button>
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
          </div>
        </div>
        <pre
          className="mono"
          style={{
            margin: 0,
            padding: '12px 14px',
            maxHeight: 360,
            overflow: 'auto',
            fontSize: 12,
            lineHeight: 1.55,
            background: 'var(--bg-editor)',
            color: 'var(--text-primary)',
          }}
        >
          {snippet || '(Empty preview)'}
        </pre>
      </div>
    </div>
  );
};

/* ==================== 7. ABOUT MASTERBRAIN MODAL ==================== */
interface AboutMasterbrainModalProps {
  open: boolean;
  version?: string;
  workspaceRoot?: string;
  memoryMB?: number;
  onCheckUpdates?: () => void;
  onClose: () => void;
}

export const AboutMasterbrainModal: React.FC<AboutMasterbrainModalProps> = ({
  open, version = __MASTERBRAIN_VERSION__, workspaceRoot, memoryMB, onCheckUpdates, onClose,
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const sysText = [
    `MASTERBRAIN ${version} (Ultra-Lightweight Native Polyglot IDE)`,
    `Architecture: Go Native Engine + Monaco Per-File Model Core + Electron Shell`,
    `Compatibility: IntelliJ IDEA / PyCharm / WebStorm / DataGrip (.idea, *.iml, dataSources.xml, runConfigurations)`,
    memoryMB ? `Active Footprint: ${memoryMB.toFixed(1)} MB` : '',
    workspaceRoot ? `Workspace: ${workspaceRoot}` : '',
    `License: MIT Open Source`,
  ].filter(Boolean).join('\n');

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="about-masterbrain-modal" style={{ width: 500, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ fontWeight: 700 }}>About MASTERBRAIN</span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
        </div>
        <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontSize: 17, fontWeight: 800, letterSpacing: '0.04em', color: 'var(--text-bright)' }}>
                MASTERBRAIN {version}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                Next-Generation Ultra-Lightweight JetBrains-Compatible Polyglot IDE
              </div>
            </div>
            <span className="pill pill-green" style={{ fontSize: 10.5 }}>MIT Free</span>
          </div>
          <div
            className="mono"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              background: 'var(--bg-panel-alt)',
              border: '1px solid var(--border)',
              fontSize: 11.2,
              lineHeight: 1.65,
              color: 'var(--text-secondary)',
              whiteSpace: 'pre-wrap',
            }}
          >
            {sysText}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button
              className="btn btn-sm"
              onClick={() => {
                navigator.clipboard?.writeText(sysText).catch(() => {});
                setCopied(true);
              }}
            >
              {copied ? '✓ Copied Info' : 'Copy System Info'}
            </button>
            {onCheckUpdates && (
              <button className="btn btn-sm" onClick={() => { onClose(); onCheckUpdates(); }}>
                Check for Updates...
              </button>
            )}
            <button className="btn btn-primary btn-sm" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
};

