import React, { useEffect, useState } from 'react';
import {
  FolderOpen, GitCommit, GitBranch, Terminal, Database, GitCompare,
  Sparkles, Hammer, ListTree, Bookmark, FileCode, Clock, Globe, Settings, LayoutGrid,
} from 'lucide-react';

interface RecentFilesModalProps {
  open: boolean;
  recentFiles: { path: string; relPath: string; title: string }[];
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onSelectTool: (toolAction: string) => void;
}

const TOOL_WINDOWS = [
  { id: 'toggle-project', label: 'Project', key: 'Alt+1', icon: FolderOpen },
  { id: 'toggle-git', label: 'Commit', key: '⌘K', icon: GitCommit },
  { id: 'toggle-git-log', label: 'Git Log & Branches', key: 'Alt+9', icon: GitBranch },
  { id: 'toggle-terminal', label: 'Terminal', key: '⌘`', icon: Terminal },
  { id: 'toggle-maven', label: 'Maven / Python / Run', key: 'Alt+4', icon: Hammer },
  { id: 'toggle-db', label: 'Database Explorer', key: 'DB', icon: Database },
  { id: 'toggle-compare', label: 'Beyond Compare', key: 'BC', icon: GitCompare },
  { id: 'toggle-web-preview', label: 'WebStorm Live Preview', key: 'Web', icon: Globe },
  { id: 'toggle-ai', label: 'AI Hub (Claude/Codex/agy)', key: '⌘⇧I', icon: Sparkles },
  { id: 'open-feature-hub', label: 'All Features Hub', key: 'Hub', icon: LayoutGrid },
  { id: 'open-settings', label: 'Settings (Maven/JDK)', key: '⌃⌥S', icon: Settings },
  { id: 'toggle-structure', label: 'Structure', key: 'Alt+7', icon: ListTree },
  { id: 'toggle-bookmarks', label: 'Bookmarks', key: 'F11', icon: Bookmark },
];

export const RecentFilesModal: React.FC<RecentFilesModalProps> = ({
  open,
  recentFiles,
  onClose,
  onOpenFile,
  onSelectTool,
}) => {
  const [filter, setFilter] = useState('');
  const [selIdx, setSelIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setFilter('');
      setSelIdx(0);
    }
  }, [open]);

  if (!open) return null;

  const q = filter.trim().toLowerCase();
  const filteredFiles = recentFiles.filter(
    (f) => !q || f.title.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q)
  );
  const filteredTools = TOOL_WINDOWS.filter(
    (t) => !q || t.label.toLowerCase().includes(q)
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ width: 660 }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header" style={{ padding: '0 12px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Clock size={13} color="var(--accent-text)" /> Recent Files &amp; Tool Windows
          </span>
          <span className="kbd">⌘E / Ctrl+E</span>
        </div>
        <div style={{ padding: '7px 10px', borderBottom: '1px solid var(--border)' }}>
          <input
            autoFocus
            className="input"
            style={{ width: '100%' }}
            placeholder="Filter recent files or tool windows..."
            value={filter}
            onChange={(e) => { setFilter(e.target.value); setSelIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') { e.preventDefault(); setSelIdx((i) => Math.min(i + 1, Math.max(0, filteredFiles.length - 1))); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSelIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter') {
                e.preventDefault();
                if (filteredFiles[selIdx]) {
                  onOpenFile(filteredFiles[selIdx].path);
                  onClose();
                } else if (filteredTools[0]) {
                  onSelectTool(filteredTools[0].id);
                  onClose();
                }
              }
            }}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', maxHeight: 380, minHeight: 260 }}>
          {/* Left: Tool Windows (Authentic IntelliJ Cmd+E layout) */}
          <div style={{ borderRight: '1px solid var(--border)', padding: '6px 2px', overflow: 'auto', background: 'var(--bg-panel-alt)' }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', padding: '2px 10px 6px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Tool Windows
            </div>
            {filteredTools.map((t) => {
              const Icon = t.icon;
              return (
                <div
                  key={t.id}
                  className="tree-row"
                  style={{ height: 27, paddingLeft: 8 }}
                  onClick={() => { onSelectTool(t.id); onClose(); }}
                >
                  <Icon size={13} color="var(--text-secondary)" />
                  <span style={{ flex: 1 }}>{t.label}</span>
                  <span className="kbd" style={{ fontSize: 9.5 }}>{t.key}</span>
                </div>
              );
            })}
          </div>
          {/* Right: Recent Files */}
          <div style={{ padding: '6px 2px', overflow: 'auto' }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', padding: '2px 10px 6px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Recent Files ({filteredFiles.length})
            </div>
            {filteredFiles.map((f, idx) => (
              <div
                key={f.path}
                className={`tree-row ${idx === selIdx ? 'selected' : ''}`}
                style={{ height: 28, paddingLeft: 8 }}
                onMouseEnter={() => setSelIdx(idx)}
                onClick={() => { onOpenFile(f.path); onClose(); }}
              >
                <FileCode size={13} color="var(--accent-text)" />
                <span style={{ fontWeight: 500 }}>{f.title}</span>
                <span style={{ marginLeft: 'auto', fontSize: 11, color: idx === selIdx ? 'var(--accent-text)' : 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 210 }}>
                  {f.relPath}
                </span>
              </div>
            ))}
            {filteredFiles.length === 0 && (
              <div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>
                No recently opened files yet. Open files from the Project tree or press Shift+Shift.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
