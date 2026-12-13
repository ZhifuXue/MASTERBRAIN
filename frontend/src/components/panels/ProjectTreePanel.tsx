import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  ChevronDown, ChevronRight, File, Folder, FolderOpen,
  FilePlus, FolderPlus, RefreshCw, Eye, EyeOff, Crosshair, ChevronsDownUp, DownloadCloud
} from 'lucide-react';
import { api } from '../../api/client';
import { FileNode, GitFileStatus } from '../../types';
import { fmtShortcut } from '../../utils/platform';
import { useDialog } from '../modals/DialogContext';

const NewItemModal = lazy(() => import('../modals/NewItemModal').then((m) => ({ default: m.NewItemModal })));

interface ProjectTreeProps {
  workspaceRoot: string;
  defaultProjectsDir?: string;
  activePath?: string;
  locateSignal?: number;
  newItemSignal?: { nonce: number; isDir: boolean } | null;
  gitFiles: GitFileStatus[];
  onOpenFile: (path: string) => void;
  onOpenSplitFile?: (path: string) => void;
  onOpenLivePreview?: (path: string) => void;
  onComparePath: (path: string, isDir: boolean) => void;
  onGitDiffFile?: (relPath: string) => void;
  onGitHistoryFile?: (relPath: string) => void;
  onRunFile?: (node: FileNode) => void;
  onRefreshGit: () => void;
  onOpenFolder?: () => void;
  onOpenGitClone?: () => void;
  onWorkspaceOpened?: (newRoot: string) => Promise<void> | void;
  onCreateScratch?: () => void;
}

const FILE_BADGE_MAP: Record<string, { label: string; bg: string; fg: string }> = {
  java: { label: 'J', bg: 'rgba(217, 140, 74, 0.2)', fg: '#e59a54' },
  kt: { label: 'K', bg: 'rgba(84, 138, 247, 0.2)', fg: '#73a4ff' },
  py: { label: 'Py', bg: 'rgba(77, 176, 192, 0.2)', fg: '#5ec7d6' },
  ts: { label: 'TS', bg: 'rgba(53, 116, 240, 0.22)', fg: '#6ea1ff' },
  tsx: { label: 'TX', bg: 'rgba(53, 116, 240, 0.22)', fg: '#6ea1ff' },
  js: { label: 'JS', bg: 'rgba(217, 163, 74, 0.2)', fg: '#e5ba5c' },
  go: { label: 'Go', bg: 'rgba(77, 176, 192, 0.22)', fg: '#5dc6d6' },
  rs: { label: 'Rs', bg: 'rgba(217, 140, 74, 0.2)', fg: '#dea584' },
  sql: { label: 'DB', bg: 'rgba(95, 173, 101, 0.2)', fg: '#6cc472' },
  xml: { label: '<>', bg: 'rgba(217, 163, 74, 0.16)', fg: '#d9a34a' },
  json: { label: '{}', bg: 'rgba(154, 160, 173, 0.16)', fg: '#b4bac6' },
  md: { label: 'MD', bg: 'rgba(154, 160, 173, 0.16)', fg: '#9aa0ad' },
  sh: { label: '$_', bg: 'rgba(95, 173, 101, 0.2)', fg: '#6cc472' },
  yml: { label: 'Y', bg: 'rgba(229, 83, 96, 0.18)', fg: '#e8747e' },
  yaml: { label: 'Y', bg: 'rgba(229, 83, 96, 0.18)', fg: '#e8747e' },
  http: { label: 'HT', bg: 'rgba(95, 173, 101, 0.2)', fg: '#6cc472' },
};

export const ProjectTreePanel: React.FC<ProjectTreeProps> = ({
  workspaceRoot,
  defaultProjectsDir = '',
  activePath,
  locateSignal,
  newItemSignal,
  gitFiles,
  onOpenFile,
  onOpenSplitFile,
  onOpenLivePreview,
  onComparePath,
  onGitDiffFile,
  onGitHistoryFile,
  onRunFile,
  onRefreshGit,
  onOpenFolder,
  onOpenGitClone,
  onWorkspaceOpened,
  onCreateScratch,
}) => {
  const { showPrompt, showConfirm, showAlert } = useDialog();
  const [nodes, setNodes] = useState<FileNode[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenMap, setChildrenMap] = useState<Record<string, FileNode[]>>({});
  const [showHidden, setShowHidden] = useState(false);
  const [selected, setSelected] = useState<FileNode | null>(null);
  const [filter, setFilter] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; node: FileNode } | null>(null);
  const [createModal, setCreateModal] = useState<{ open: boolean; isDir: boolean; baseDir: string }>({
    open: false,
    isDir: false,
    baseDir: '',
  });

  const gitMap = new Map<string, GitFileStatus>();
  for (const gf of gitFiles) gitMap.set(gf.path, gf);

  useEffect(() => {
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  const loadRoot = async () => {
    if (!workspaceRoot) {
      setNodes([]);
      return;
    }
    try {
      const list = await api<FileNode[]>(`/api/fs/tree?depth=2&hidden=${showHidden}`);
      setNodes(list || []);
      const cmap: Record<string, FileNode[]> = {};
      const walk = (arr: FileNode[]) => {
        for (const n of arr) {
          if (n.children) {
            cmap[n.path] = n.children;
            walk(n.children);
          }
        }
      };
      walk(list || []);
      setChildrenMap((prev) => ({ ...prev, ...cmap }));
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    loadRoot();
  }, [workspaceRoot, showHidden]);

  const toggleDir = async (node: FileNode) => {
    const next = !expanded[node.path];
    setExpanded((prev) => ({ ...prev, [node.path]: next }));
    if (next && !childrenMap[node.path]) {
      try {
        const kids = await api<FileNode[]>(`/api/fs/tree?path=${encodeURIComponent(node.path)}&depth=1&hidden=${showHidden}`);
        setChildrenMap((prev) => ({ ...prev, [node.path]: kids || [] }));
      } catch (e) {
        console.error(e);
      }
    }
  };

  const locateActiveFile = async () => {
    if (!activePath || !workspaceRoot || !activePath.startsWith(workspaceRoot)) return;
    const sep = workspaceRoot.includes('\\') ? '\\' : '/';
    const rel = activePath.slice(workspaceRoot.length).replace(/^[\\/]+/, '');
    const segs = rel.split(/[\\/]/);
    let cur = workspaceRoot;
    const nextExp: Record<string, boolean> = { ...expanded };
    for (let i = 0; i < segs.length - 1; i++) {
      cur = `${cur}${sep}${segs[i]}`;
      nextExp[cur] = true;
      if (!childrenMap[cur]) {
        try {
          const kids = await api<FileNode[]>(`/api/fs/tree?path=${encodeURIComponent(cur)}&depth=1&hidden=${showHidden}`);
          setChildrenMap((prev) => ({ ...prev, [cur]: kids || [] }));
        } catch {}
      }
    }
    setExpanded(nextExp);
    setTimeout(() => {
      const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(activePath) : activePath.replace(/"/g, '\\"');
      const el = document.querySelector(`[data-tree-path="${esc}"]`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 80);
  };

  useEffect(() => {
    if (locateSignal && locateSignal > 0) {
      locateActiveFile();
    }
  }, [locateSignal]);

  const handleCreate = (isDir: boolean, targetNode: FileNode | null = selected) => {
    const baseDir = targetNode
      ? (targetNode.isDir ? targetNode.path : targetNode.path.replace(/[\\/][^\\/]+$/, ''))
      : workspaceRoot;
    setCreateModal({ open: true, isDir, baseDir });
  };

  useEffect(() => {
    if (newItemSignal && newItemSignal.nonce > 0) {
      handleCreate(newItemSignal.isDir, selected);
    }
  }, [newItemSignal?.nonce]);

  const handleRename = async (node: FileNode) => {
    const newName = await showPrompt({
      title: '重命名文件 / 目录 · Rename',
      message: `重命名 "${node.relPath || node.name}" 为：`,
      defaultValue: node.name,
      placeholder: '输入新名称...',
      confirmText: '重命名',
    });
    if (!newName || !newName.trim() || newName.trim() === node.name) return;
    try {
      const parent = node.path.replace(/[\\/][^\\/]+$/, '');
      const sep = node.path.includes('\\') ? '\\' : '/';
      await api('/api/fs/rename', {
        method: 'POST',
        body: JSON.stringify({ oldPath: node.path, newPath: `${parent}${sep}${newName.trim()}` }),
      });
      await loadRoot();
      onRefreshGit();
    } catch (e: any) {
      await showAlert({ title: '重命名失败', message: e?.message || String(e) });
    }
  };

  const handleDelete = async (node: FileNode) => {
    const ok = await showConfirm({
      title: '删除确认 · Delete',
      message: `确定永久删除 "${node.relPath || node.name}" 吗？`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/fs/delete', { method: 'POST', body: JSON.stringify({ path: node.path }) });
      if (selected?.path === node.path) setSelected(null);
      await loadRoot();
      onRefreshGit();
    } catch (e: any) {
      await showAlert({ title: '删除失败', message: e?.message || String(e) });
    }
  };

  const statusColor = (relPath: string) => {
    const st = gitMap.get(relPath);
    if (!st) return undefined;
    if (st.conflicted) return 'var(--red)';
    if (st.status === 'untracked' || st.status === 'added') return 'var(--git-added)';
    if (st.status === 'modified') return 'var(--git-modified)';
    if (st.status === 'deleted') return 'var(--git-deleted)';
    return 'var(--orange)';
  };

  const fileIcon = (n: FileNode) => {
    if (n.isDir) {
      const folderColor = n.name === '.idea' ? '#4db0c0' : n.name === 'src' ? '#5fad65' : '#d9a34a';
      return expanded[n.path] ? <FolderOpen size={14} color={folderColor} /> : <Folder size={14} color={folderColor} />;
    }
    if (n.name === 'pom.xml') {
      return <span className="file-ext-badge" style={{ background: 'rgba(77, 176, 192, 0.22)', color: '#56c2d3' }}>M</span>;
    }
    const badge = FILE_BADGE_MAP[n.extension || ''];
    if (badge) {
      return <span className="file-ext-badge" style={{ background: badge.bg, color: badge.fg }}>{badge.label}</span>;
    }
    return <File size={13} color="var(--text-secondary)" />;
  };

  const renderNodes = (list: FileNode[], depth: number): React.ReactNode => {
    return list
      .filter((n) => !filter || n.name.toLowerCase().includes(filter.toLowerCase()) || n.isDir)
      .map((node) => {
        const isOpen = !!expanded[node.path];
        const isSelected = activePath === node.path || selected?.path === node.path;
        const kids = childrenMap[node.path] || node.children || [];
        const color = statusColor(node.relPath);
        const gst = gitMap.get(node.relPath);
        return (
          <React.Fragment key={node.path}>
            <div
              data-tree-path={node.path}
              className={`tree-row ${isSelected ? 'selected' : ''}`}
              style={{ paddingLeft: 6 + depth * 14 }}
              onClick={() => {
                setSelected(node);
                if (node.isDir) toggleDir(node);
                else onOpenFile(node.path);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setSelected(node);
                setCtxMenu({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 310), node });
              }}
              title={node.relPath}
            >
              <span style={{ width: 13, display: 'inline-flex', flexShrink: 0, opacity: 0.72 }}>
                {node.isDir ? (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : null}
              </span>
              {fileIcon(node)}
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', color: isSelected ? 'var(--accent-text)' : color, fontWeight: isSelected ? 600 : 400 }}>
                {node.name}
              </span>
              {gst && (
                <span style={{ fontSize: 10, fontWeight: 700, color: isSelected ? 'var(--accent-text)' : color, paddingRight: 3 }}>
                  {gst.status === 'untracked' ? 'U' : gst.status[0].toUpperCase()}
                </span>
              )}
            </div>
            {node.isDir && isOpen && renderNodes(kids, depth + 1)}
          </React.Fragment>
        );
      });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span>Project</span>
        <div style={{ display: 'flex', gap: 1 }}>
          <button className="btn btn-ghost btn-sm" title="Select Opened File" onClick={locateActiveFile}><Crosshair size={13} /></button>
          <button className="btn btn-ghost btn-sm" title="Collapse All" onClick={() => setExpanded({})}><ChevronsDownUp size={13} /></button>
          <button
            className="btn btn-ghost btn-sm"
            data-testid="project-new-file-btn"
            title="新建文件 (New File)"
            onClick={() => handleCreate(false)}
          >
            <FilePlus size={13} />
          </button>
          <button
            className="btn btn-ghost btn-sm"
            data-testid="project-new-folder-btn"
            title="新建文件夹 (New Folder)"
            onClick={() => handleCreate(true)}
          >
            <FolderPlus size={13} />
          </button>
          <button className="btn btn-ghost btn-sm" title={showHidden ? 'Hide Dotfiles' : 'Show Dotfiles'} onClick={() => setShowHidden(!showHidden)}>
            {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
          </button>
          <button className="btn btn-ghost btn-sm" title="Refresh" onClick={loadRoot}><RefreshCw size={13} /></button>
        </div>
      </div>

      <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
        <input
          className="input"
          style={{ width: '100%', padding: '4px 8px', fontSize: 11.5 }}
          placeholder="Quick filter tree..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      <div className="panel-body" style={{ padding: '4px 0' }}>
        {!workspaceRoot ? (
          <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8, color: 'var(--text-secondary)', fontSize: 12 }}>
            <div style={{ lineHeight: 1.5 }}>
              尚未打开工程目录。您可以打开本地目录、从 Git 克隆/拉取工程，或直接新建文件与工程：
            </div>
            {onOpenFolder && (
              <button className="btn btn-primary btn-sm" style={{ justifyContent: 'flex-start' }} onClick={onOpenFolder}>
                <FolderOpen size={13} /> 打开本地工程目录 (Open Folder)
              </button>
            )}
            {onOpenGitClone && (
              <button className="btn btn-sm" style={{ justifyContent: 'flex-start' }} onClick={onOpenGitClone}>
                <DownloadCloud size={13} color="var(--accent-hover)" /> 从 Git 克隆 / 拉取工程 (Clone / Pull)
              </button>
            )}
            <button className="btn btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => handleCreate(false)}>
              <FilePlus size={13} color="var(--green-bright)" /> 新建文件 / 初始化新工程 (New File)
            </button>
          </div>
        ) : (
          renderNodes(nodes, 0)
        )}
      </div>

      {/* Authentic IntelliJ Right-Click Context Menu */}
      {ctxMenu && (
        <div className="context-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }} onClick={(e) => e.stopPropagation()}>
          {!ctxMenu.node.isDir && (
            <>
              <div className="ctx-item" onClick={() => { onOpenFile(ctxMenu.node.path); setCtxMenu(null); }}>
                <span>Open</span>
              </div>
              {onOpenSplitFile && (
                <div className="ctx-item" onClick={() => { onOpenSplitFile(ctxMenu.node.path); setCtxMenu(null); }}>
                  <span>Open in Split Right</span>
                </div>
              )}
              {onOpenLivePreview &&
                ['md', 'mdx', 'markdown', 'html', 'htm', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'csv', 'tsv', 'json', 'yaml', 'yml', 'css', 'jsx', 'tsx', 'vue'].includes(
                  (ctxMenu.node.extension || '').toLowerCase()
                ) && (
                  <div className="ctx-item" onClick={() => { onOpenLivePreview(ctxMenu.node.path); setCtxMenu(null); }}>
                    <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>⚡ Open Live Preview (WebStorm / MD)</span>
                  </div>
                )}
              {(ctxMenu.node.extension === 'py' || ctxMenu.node.extension === 'sh' || ctxMenu.node.name === 'pom.xml') && onRunFile && (
                <div className="ctx-item" onClick={() => { onRunFile(ctxMenu.node); setCtxMenu(null); }}>
                  <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ Run '{ctxMenu.node.name}'</span>
                </div>
              )}
              <div className="ctx-sep" />
            </>
          )}
          <div className="ctx-item" onClick={() => { const n = ctxMenu.node; setCtxMenu(null); handleCreate(false, n); }}>
            <span>New File...</span>
          </div>
          <div className="ctx-item" onClick={() => { const n = ctxMenu.node; setCtxMenu(null); handleCreate(true, n); }}>
            <span>New Directory...</span>
          </div>
          <div className="ctx-sep" />
          <div className="ctx-item" onClick={() => { onComparePath(ctxMenu.node.path, ctxMenu.node.isDir); setCtxMenu(null); }}>
            <span>Compare With... (Beyond Compare)</span>
          </div>
          {!ctxMenu.node.isDir && onGitDiffFile && (
            <div className="ctx-item" onClick={() => { onGitDiffFile(ctxMenu.node.relPath); setCtxMenu(null); }}>
              <span>Git → Show Diff</span>
            </div>
          )}
          {!ctxMenu.node.isDir && onGitHistoryFile && (
            <div className="ctx-item" onClick={() => { onGitHistoryFile(ctxMenu.node.relPath); setCtxMenu(null); }}>
              <span>Git → Show File History</span>
            </div>
          )}
          <div className="ctx-sep" />
          <div className="ctx-item" onClick={() => { navigator.clipboard.writeText(ctxMenu.node.relPath); setCtxMenu(null); }}>
            <span>Copy Relative Path</span>
          </div>
          <div className="ctx-item" onClick={() => { navigator.clipboard.writeText(ctxMenu.node.path); setCtxMenu(null); }}>
            <span>Copy Absolute Path</span>
          </div>
          <div className="ctx-sep" />
          <div className="ctx-item" onClick={() => { const n = ctxMenu.node; setCtxMenu(null); handleRename(n); }}>
            <span>Rename...</span><span className="kbd">{fmtShortcut('⇧F6')}</span>
          </div>
          <div className="ctx-item danger" onClick={() => { const n = ctxMenu.node; setCtxMenu(null); handleDelete(n); }}>
            <span>Delete...</span>
          </div>
        </div>
      )}

      {createModal.open && (
        <Suspense fallback={null}>
          <NewItemModal
            open={createModal.open}
            initialIsDir={createModal.isDir}
            baseDir={createModal.baseDir}
            workspaceRoot={workspaceRoot}
            defaultProjectsDir={defaultProjectsDir}
            onClose={() => setCreateModal((prev) => ({ ...prev, open: false }))}
            onCreateScratch={onCreateScratch}
            onCreated={async ({ createdPath, isDir, openedWorkspace }) => {
              if (openedWorkspace && onWorkspaceOpened) {
                await onWorkspaceOpened(openedWorkspace);
              } else {
                await loadRoot();
              }
              if (!isDir) {
                onOpenFile(createdPath);
              }
              onRefreshGit();
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

