import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Box, CheckCircle2, ChevronDown, ChevronRight, ChevronsDownUp, Crosshair,
  DownloadCloud, Eye, EyeOff, File, FilePlus, Folder, FolderCode, FolderGit2,
  FolderOpen, FolderPlus, GitBranch, Hammer, Layers, Library, Package, RefreshCw, XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  DiscoveredRunTarget, FileNode, GitFileStatus, GitRepoSummary, ProjectModel,
} from '../../types';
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
  gitRepos?: GitRepoSummary[];
  activeGitRepo?: string;
  projectModel?: ProjectModel | null;
  compileStatus?: { busy: boolean; ok?: boolean; summary?: string; errorCount?: number } | null;
  onCompileProject?: (moduleRelPath?: string) => void;
  onSelectGitRepo?: (repoRoot: string) => void;
  onInitGitInDir?: (dirPath: string) => void;
  onRunTarget?: (target: DiscoveredRunTarget) => void;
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
  properties: { label: 'P', bg: 'rgba(77, 176, 192, 0.18)', fg: '#5ec7d6' },
  http: { label: 'HT', bg: 'rgba(95, 173, 101, 0.2)', fg: '#6cc472' },
};

export const ProjectTreePanel: React.FC<ProjectTreeProps> = ({
  workspaceRoot,
  defaultProjectsDir = '',
  activePath,
  locateSignal,
  newItemSignal,
  gitFiles,
  gitRepos = [],
  activeGitRepo = '',
  projectModel,
  compileStatus,
  onCompileProject,
  onSelectGitRepo,
  onInitGitInDir,
  onRunTarget,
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
  // Authentic IntelliJ default: Compact Empty Middle Packages (com.jd.intl.core.track)!
  const [compactPackages, setCompactPackages] = useState(true);
  const [libsExpanded, setLibsExpanded] = useState(false);
  const [selected, setSelected] = useState<FileNode | null>(null);
  const [filter, setFilter] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; node: FileNode } | null>(null);
  const [createModal, setCreateModal] = useState<{ open: boolean; isDir: boolean; baseDir: string }>({
    open: false,
    isDir: false,
    baseDir: '',
  });

  const gitMap = useMemo(() => {
    const m = new Map<string, GitFileStatus>();
    for (const gf of gitFiles) {
      m.set(gf.path, gf);
      if (gf.workspacePath) m.set(gf.workspacePath, gf);
    }
    return m;
  }, [gitFiles]);

  const gitRepoByRel = useMemo(() => {
    const m = new Map<string, GitRepoSummary>();
    for (const r of gitRepos) {
      if (r.relPath && r.relPath !== '.') m.set(r.relPath, r);
      m.set(r.root, r);
    }
    return m;
  }, [gitRepos]);

  const runTargetByPath = useMemo(() => {
    const m = new Map<string, DiscoveredRunTarget>();
    for (const t of projectModel?.runTargets || []) {
      if (t.filePath) m.set(t.filePath, t);
      if (t.relPath) m.set(t.relPath, t);
    }
    return m;
  }, [projectModel]);

  useEffect(() => {
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  const loadRoot = async (clearExpandedCache = false) => {
    if (!workspaceRoot) {
      setNodes([]);
      setChildrenMap({});
      return;
    }
    try {
      const list = await api<FileNode[]>(`/api/fs/tree?depth=2&hidden=${showHidden}&compact=${compactPackages}`);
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
      if (clearExpandedCache) {
        setChildrenMap(cmap);
      } else {
        setChildrenMap((prev) => ({ ...prev, ...cmap }));
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    loadRoot(true);
  }, [workspaceRoot, showHidden, compactPackages]);

  const toggleDir = async (node: FileNode) => {
    const next = !expanded[node.path];
    setExpanded((prev) => ({ ...prev, [node.path]: next }));
    if (next && !childrenMap[node.path]) {
      try {
        const kids = await api<FileNode[]>(
          `/api/fs/tree?path=${encodeURIComponent(node.path)}&depth=1&hidden=${showHidden}&compact=${compactPackages}`
        );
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
    const nextMap: Record<string, FileNode[]> = { ...childrenMap };

    for (let i = 0; i < segs.length - 1; i++) {
      cur = `${cur}${sep}${segs[i]}`;
      // Skip intermediate segments that were collapsed into a compacted package node
      const parentKids = nextMap[cur.slice(0, cur.lastIndexOf(sep))] || (i === 0 ? nodes : []);
      const compactedJump = parentKids.find(
        (k) => k.isDir && k.compacted && (activePath === k.path || activePath.startsWith(k.path + sep))
      );
      if (compactedJump) {
        cur = compactedJump.path;
        // Advance segment index to match compacted path depth
        const compSegs = compactedJump.relPath.split('/');
        i = Math.max(i, compSegs.length - 1);
      }
      nextExp[cur] = true;
      if (!nextMap[cur]) {
        try {
          const kids = await api<FileNode[]>(
            `/api/fs/tree?path=${encodeURIComponent(cur)}&depth=1&hidden=${showHidden}&compact=${compactPackages}`
          );
          nextMap[cur] = kids || [];
        } catch {}
      }
    }
    setChildrenMap(nextMap);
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
      await loadRoot(true);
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
      await loadRoot(true);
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

  const effectiveRole = (n: FileNode): string => {
    if (!n.isDir) return '';
    return projectModel?.directoryRoles?.[n.relPath] || n.role || '';
  };

  const fileIcon = (n: FileNode) => {
    if (n.isDir) {
      const role = effectiveRole(n);
      const isOpen = !!expanded[n.path];
      const repoHere = gitRepoByRel.get(n.relPath) || gitRepoByRel.get(n.path);
      if (role === 'sources') {
        return <FolderCode size={14} color="#3b9eff" />;
      }
      if (role === 'test-sources') {
        return <FolderCode size={14} color="#34d399" />;
      }
      if (role === 'resources' || role === 'test-resources') {
        return <Layers size={14} color={role === 'resources' ? '#c084fc' : '#2dd4bf'} />;
      }
      if (role === 'package') {
        return <Package size={13.5} color="#60a5fa" />;
      }
      if (role === 'excluded') {
        return isOpen ? <FolderOpen size={14} color="#b45309" style={{ opacity: 0.7 }} /> : <Folder size={14} color="#b45309" style={{ opacity: 0.7 }} />;
      }
      if (role === 'module') {
        return <Box size={14} color="#38bdf8" />;
      }
      if (repoHere) {
        return <FolderGit2 size={14} color="var(--green-bright)" />;
      }
      const folderColor = n.name === '.idea' ? '#4db0c0' : n.name === 'src' ? '#5fad65' : '#d9a34a';
      return isOpen ? <FolderOpen size={14} color={folderColor} /> : <Folder size={14} color={folderColor} />;
    }
    if (n.name === 'pom.xml') {
      return <span className="file-ext-badge" style={{ background: 'rgba(77, 176, 192, 0.22)', color: '#56c2d3' }}>M</span>;
    }
    if (n.name === 'build.gradle' || n.name === 'build.gradle.kts') {
      return <span className="file-ext-badge" style={{ background: 'rgba(34, 197, 94, 0.22)', color: '#4ade80' }}>G</span>;
    }
    const rt = runTargetByPath.get(n.path) || runTargetByPath.get(n.relPath);
    if (rt?.kind === 'spring-boot') {
      return <span className="file-ext-badge" style={{ background: 'rgba(34, 197, 94, 0.24)', color: '#4ade80' }} title={rt.name}>🍃</span>;
    }
    const badge = FILE_BADGE_MAP[n.extension || ''];
    if (badge) {
      return <span className="file-ext-badge" style={{ background: badge.bg, color: badge.fg }}>{badge.label}</span>;
    }
    return <File size={13} color="var(--text-secondary)" />;
  };

  const renderNodes = (list: FileNode[], depth: number): React.ReactNode => {
    return list
      .filter((n) => {
        if (!filter) return true;
        const label = (n.displayName || n.name).toLowerCase();
        return label.includes(filter.toLowerCase()) || n.isDir;
      })
      .map((node) => {
        const isOpen = !!expanded[node.path];
        const isSelected = activePath === node.path || selected?.path === node.path;
        const kids = childrenMap[node.path] || node.children || [];
        const color = statusColor(node.relPath);
        const gst = gitMap.get(node.relPath);
        const role = effectiveRole(node);
        const modBadge = node.isDir ? (projectModel?.moduleBadges?.[node.relPath] || node.badge) : undefined;
        const repoHere = node.isDir ? (gitRepoByRel.get(node.relPath) || gitRepoByRel.get(node.path)) : undefined;
        const runTarget = !node.isDir ? (runTargetByPath.get(node.path) || runTargetByPath.get(node.relPath)) : undefined;
        const label = node.displayName || node.name;
        const isExcluded = role === 'excluded';

        return (
          <React.Fragment key={node.path}>
            <div
              data-tree-path={node.path}
              data-tree-role={role || undefined}
              className={`tree-row ${isSelected ? 'selected' : ''}`}
              style={{ paddingLeft: 6 + depth * 14, opacity: isExcluded && !isSelected ? 0.62 : 1 }}
              onClick={() => {
                setSelected(node);
                if (node.isDir) toggleDir(node);
                else onOpenFile(node.path);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setSelected(node);
                setCtxMenu({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 330), node });
              }}
              title={
                role === 'sources' ? `${node.relPath} (Sources Root)` :
                role === 'resources' ? `${node.relPath} (Resources Root)` :
                role === 'test-sources' ? `${node.relPath} (Test Sources Root)` :
                role === 'excluded' ? `${node.relPath} (Excluded)` :
                repoHere ? `${node.relPath} (Git: ${repoHere.branch})` :
                node.relPath
              }
            >
              <span style={{ width: 13, display: 'inline-flex', flexShrink: 0, opacity: 0.72 }}>
                {node.isDir ? (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : null}
              </span>
              {fileIcon(node)}
              <span
                style={{
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  color: isSelected ? 'var(--accent-text)' : (color || (role === 'sources' ? '#60a5fa' : role === 'test-sources' ? '#4ade80' : undefined)),
                  fontWeight: isSelected || role === 'module' ? 600 : 400,
                }}
              >
                {label}
              </span>
              {role === 'sources' && (
                <span style={{ fontSize: 9.5, color: '#60a5fa', opacity: 0.85, flexShrink: 0, paddingRight: 3 }}>sources</span>
              )}
              {role === 'resources' && (
                <span style={{ fontSize: 9.5, color: '#c084fc', opacity: 0.85, flexShrink: 0, paddingRight: 3 }}>resources</span>
              )}
              {role === 'test-sources' && (
                <span style={{ fontSize: 9.5, color: '#4ade80', opacity: 0.85, flexShrink: 0, paddingRight: 3 }}>test</span>
              )}
              {role === 'excluded' && (
                <span style={{ fontSize: 9.5, color: 'var(--text-muted)', opacity: 0.8, flexShrink: 0, paddingRight: 3 }}>excluded</span>
              )}
              {modBadge && (
                <span
                  className={`pill ${modBadge === 'Spring Boot' ? 'pill-green' : 'pill-blue'}`}
                  style={{ fontSize: 9, padding: '0 4px', height: 15, flexShrink: 0 }}
                >
                  {modBadge}
                </span>
              )}
              {repoHere && (
                <span
                  data-testid="tree-git-repo-badge"
                  className={`pill ${activeGitRepo === repoHere.root ? 'pill-green' : 'pill-blue'}`}
                  style={{ fontSize: 9, padding: '0 4px', height: 15, flexShrink: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 2 }}
                  title={`Git 仓库 (${repoHere.branch}${repoHere.changedCount > 0 ? ` · ${repoHere.changedCount} 改动` : ''}) — 点击切换为当前 Git 仓库`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectGitRepo?.(repoHere.root);
                  }}
                >
                  <GitBranch size={8.5} />
                  {repoHere.branch}
                </span>
              )}
              {runTarget && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ padding: '0 4px', height: 16, fontSize: 9.5, color: 'var(--green-bright)', flexShrink: 0 }}
                  title={`运行 ${runTarget.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRunTarget?.(runTarget);
                  }}
                >
                  ▶
                </button>
              )}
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

  const extLibs = projectModel?.externalLibraries || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          Project
          {projectModel && projectModel.modules.length > 0 && (
            <span className="pill pill-blue" style={{ fontSize: 9.5, padding: '0 5px' }}>
              {projectModel.modules.length} 模块
            </span>
          )}
        </span>
        <div style={{ display: 'flex', gap: 1 }}>
          <button
            className={`btn btn-sm ${compactPackages ? 'btn-primary' : 'btn-ghost'}`}
            data-testid="project-compact-toggle"
            style={{ padding: '2px 4px' }}
            title={compactPackages ? '已开启合并空中间包 (com.jd.intl.core.track) · 点击展开原始文件夹' : '开启 IntelliJ 合并空中间包 (Compact Middle Packages)'}
            onClick={() => setCompactPackages((v) => !v)}
          >
            <Package size={12.5} />
          </button>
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
          <button className="btn btn-ghost btn-sm" title="Refresh" onClick={() => loadRoot(true)}><RefreshCw size={13} /></button>
        </div>
      </div>

      {/* Auto-Recognized IntelliJ Project Model & Build Status Bar */}
      {workspaceRoot && (projectModel?.modules.length || gitRepos.length > 0) ? (
        <div
          data-testid="project-model-banner"
          style={{
            padding: '5px 8px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            fontSize: 10.5,
          }}
        >
          <div style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 5, overflow: 'hidden' }}>
            {compileStatus?.busy ? (
              <RefreshCw size={11} className="spin" color="var(--accent-text)" style={{ flexShrink: 0 }} />
            ) : compileStatus?.ok === true ? (
              <CheckCircle2 size={11} color="var(--green-bright)" style={{ flexShrink: 0 }} />
            ) : compileStatus?.ok === false ? (
              <XCircle size={11} color="var(--orange)" style={{ flexShrink: 0 }} />
            ) : (
              <Box size={11} color="var(--accent-text)" style={{ flexShrink: 0 }} />
            )}
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                color: compileStatus?.ok === false ? 'var(--orange)' : 'var(--text-secondary)',
              }}
              title={compileStatus?.summary || projectModel?.summary || ''}
            >
              {compileStatus?.busy
                ? '正在自动编译识别工程...'
                : compileStatus?.summary || projectModel?.summary || `Git · ${gitRepos.length} 仓库`}
            </span>
          </div>
          {onCompileProject && projectModel?.autoCompileReady && (
            <button
              className="btn btn-sm"
              data-testid="project-compile-btn"
              disabled={compileStatus?.busy}
              style={{ height: 20, padding: '0 6px', fontSize: 10, flexShrink: 0 }}
              title={`编译当前工程 (${fmtShortcut('⌘F9')})`}
              onClick={() => onCompileProject()}
            >
              <Hammer size={10} /> 编译
            </button>
          )}
        </div>
      ) : null}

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
          <>
            {renderNodes(nodes, 0)}

            {/* IntelliJ External Libraries Virtual Node */}
            {extLibs.length > 0 && (
              <div style={{ marginTop: 6, borderTop: '1px solid var(--border)', paddingTop: 4 }}>
                <div
                  className="tree-row"
                  style={{ paddingLeft: 6, fontWeight: 600, color: 'var(--text-secondary)' }}
                  onClick={() => setLibsExpanded((v) => !v)}
                >
                  <span style={{ width: 13, display: 'inline-flex', flexShrink: 0, opacity: 0.72 }}>
                    {libsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </span>
                  <Library size={13.5} color="var(--cyan)" />
                  <span style={{ flex: 1 }}>External Libraries</span>
                  <span className="pill" style={{ fontSize: 9.5 }}>{extLibs.length}</span>
                </div>
                {libsExpanded &&
                  extLibs.slice(0, 80).map((lib, idx) => (
                    <div
                      key={`${lib.kind}-${lib.name}-${idx}`}
                      className="tree-row"
                      style={{ paddingLeft: 26, height: 22, fontSize: 11, color: 'var(--text-secondary)' }}
                      title={`${lib.name}${lib.version ? `:${lib.version}` : ''}${lib.scope ? ` (${lib.scope})` : ''}`}
                    >
                      <span className="file-ext-badge" style={{ background: 'rgba(92,232,255,0.14)', color: 'var(--cyan)', fontSize: 8.5 }}>
                        {lib.kind === 'maven' ? 'JAR' : lib.kind.slice(0, 2).toUpperCase()}
                      </span>
                      <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {lib.name}
                      </span>
                      {lib.version && (
                        <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', paddingRight: 4 }}>
                          {lib.version}
                        </span>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </>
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
              {(() => {
                const rt = runTargetByPath.get(ctxMenu.node.path) || runTargetByPath.get(ctxMenu.node.relPath);
                if (rt && onRunTarget) {
                  return (
                    <div className="ctx-item" onClick={() => { onRunTarget(rt); setCtxMenu(null); }}>
                      <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ Run '{rt.name}'</span>
                    </div>
                  );
                }
                if ((ctxMenu.node.extension === 'py' || ctxMenu.node.extension === 'sh' || ctxMenu.node.extension === 'go' || ctxMenu.node.name === 'pom.xml') && onRunFile) {
                  return (
                    <div className="ctx-item" onClick={() => { onRunFile(ctxMenu.node); setCtxMenu(null); }}>
                      <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ Run '{ctxMenu.node.name}'</span>
                    </div>
                  );
                }
                return null;
              })()}
              <div className="ctx-sep" />
            </>
          )}
          {ctxMenu.node.isDir && effectiveRole(ctxMenu.node) === 'module' && onCompileProject && (
            <>
              <div className="ctx-item" onClick={() => { onCompileProject(ctxMenu.node.relPath); setCtxMenu(null); }}>
                <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>🔨 Build Module '{ctxMenu.node.name}'</span>
              </div>
              <div className="ctx-sep" />
            </>
          )}
          {ctxMenu.node.isDir && (() => {
            const repoHere = gitRepoByRel.get(ctxMenu.node.relPath) || gitRepoByRel.get(ctxMenu.node.path);
            if (repoHere && onSelectGitRepo) {
              return (
                <>
                  <div className="ctx-item" onClick={() => { onSelectGitRepo(repoHere.root); setCtxMenu(null); }}>
                    <span style={{ color: 'var(--green-bright)' }}>⎇ Git → Switch Active Repo ({repoHere.branch})</span>
                  </div>
                  <div className="ctx-sep" />
                </>
              );
            }
            if (!repoHere && onInitGitInDir) {
              return (
                <>
                  <div className="ctx-item" onClick={() => { onInitGitInDir(ctxMenu.node.path); setCtxMenu(null); }}>
                    <span>⎇ Git → Initialize Git Repository Here</span>
                  </div>
                  <div className="ctx-sep" />
                </>
              );
            }
            return null;
          })()}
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
                await loadRoot(true);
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
