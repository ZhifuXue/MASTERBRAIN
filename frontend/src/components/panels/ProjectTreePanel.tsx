import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, CheckCircle2, ChevronDown, ChevronRight, ChevronsDownUp, Crosshair,
  DownloadCloud, Eye, EyeOff, File, FilePlus, FolderGit2, FolderOpen,
  FolderPlus, GitBranch, Hammer, Hash, Library, Package, RefreshCw, Search, X, XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  DiscoveredRunTarget, FileNode, GitFileStatus, GitRepoSummary, ProjectModel, RoleColorRule,
} from '../../types';
import { detectFileRole } from '../../editor/roleColorizer';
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
  isWorkspaceGitRepo?: boolean;
  gitConflictCount?: number;
  projectModel?: ProjectModel | null;
  compileStatus?: { busy: boolean; ok?: boolean; summary?: string; errorCount?: number } | null;
  scopeFileColors?: boolean;
  roleRules?: RoleColorRule[];
  onCompileProject?: (moduleRelPath?: string) => void;
  onSelectGitRepo?: (repoRoot: string) => void;
  onInitGitInDir?: (dirPath: string) => void;
  onGitAction?: (action: string, payload: { node: FileNode; repoRoot: string; repoRelPath: string }) => void;
  onRunTarget?: (target: DiscoveredRunTarget) => void;
  onOpenFile: (path: string, line?: number) => void;
  onOpenSplitFile?: (path: string) => void;
  onOpenLivePreview?: (path: string) => void;
  onComparePath: (path: string, isDir: boolean) => void;
  onCompareWithClipboard?: (path: string) => void;
  onGitCommit?: () => void;
  onGitDiffFile?: (relPath: string) => void;
  onGitHistoryFile?: (relPath: string) => void;
  onGitBlameFile?: (path: string) => void;
  onLocalHistoryFile?: (path: string) => void;
  onFindInDir?: (relDir: string, replace?: boolean) => void;
  onOpenTerminalInDir?: (dirPath: string, title?: string) => void;
  onReformatFile?: (path: string) => void;
  onRunCommand?: (title: string, command: string, args: string[], cwd?: string) => void;
  onAiActionOnPath?: (action: 'explain' | 'review' | 'tests' | 'refactor', node: FileNode) => void;
  onProjectModelUpdated?: (model: ProjectModel) => void;
  onRunFile?: (node: FileNode) => void;
  onRefreshGit: () => void;
  onOpenFolder?: () => void;
  onOpenGitClone?: () => void;
  onWorkspaceOpened?: (newRoot: string) => Promise<void> | void;
  onCreateScratch?: (ext?: string) => void;
  onNotify?: (msg: string) => void;
  activePython?: string;
  onReloadIdea?: () => void;
  onOpenSettings?: (section?: string) => void;
  onPathRenamed?: (oldPath: string, newPath: string, isDir: boolean) => void;
  onPathDeleted?: (deletedPath: string, isDir: boolean) => void;
}

const FILE_BADGE_MAP: Record<string, { label: string; bg: string; fg: string }> = {
  java: { label: 'C', bg: 'rgba(53, 116, 240, 0.22)', fg: '#6ea1ff' },
  kt: { label: 'K', bg: 'rgba(124, 106, 247, 0.22)', fg: '#a78bfa' },
  py: { label: 'Py', bg: 'rgba(77, 176, 192, 0.2)', fg: '#5ec7d6' },
  ts: { label: 'TS', bg: 'rgba(53, 116, 240, 0.22)', fg: '#6ea1ff' },
  tsx: { label: 'TX', bg: 'rgba(53, 116, 240, 0.22)', fg: '#6ea1ff' },
  js: { label: 'JS', bg: 'rgba(217, 163, 74, 0.2)', fg: '#e5ba5c' },
  jsx: { label: 'JX', bg: 'rgba(217, 163, 74, 0.2)', fg: '#e5ba5c' },
  vue: { label: 'V', bg: 'rgba(63, 185, 80, 0.2)', fg: '#4ade80' },
  html: { label: '<>', bg: 'rgba(229, 115, 74, 0.2)', fg: '#fb923c' },
  css: { label: '#', bg: 'rgba(56, 189, 248, 0.2)', fg: '#38bdf8' },
  scss: { label: 'S', bg: 'rgba(244, 114, 182, 0.2)', fg: '#f472b6' },
  go: { label: 'Go', bg: 'rgba(77, 176, 192, 0.22)', fg: '#5dc6d6' },
  rs: { label: 'Rs', bg: 'rgba(217, 140, 74, 0.2)', fg: '#dea584' },
  sql: { label: 'DB', bg: 'rgba(95, 173, 101, 0.2)', fg: '#6cc472' },
  xml: { label: '<>', bg: 'rgba(217, 163, 74, 0.16)', fg: '#d9a34a' },
  json: { label: '{}', bg: 'rgba(154, 160, 173, 0.16)', fg: '#b4bac6' },
  md: { label: 'M↓', bg: 'rgba(154, 160, 173, 0.16)', fg: '#9aa0ad' },
  sh: { label: '$_', bg: 'rgba(95, 173, 101, 0.2)', fg: '#6cc472' },
  yml: { label: 'Y', bg: 'rgba(229, 83, 96, 0.18)', fg: '#e8747e' },
  yaml: { label: 'Y', bg: 'rgba(229, 83, 96, 0.18)', fg: '#e8747e' },
  properties: { label: 'P', bg: 'rgba(77, 176, 192, 0.18)', fg: '#5ec7d6' },
  http: { label: 'HT', bg: 'rgba(95, 173, 101, 0.2)', fg: '#6cc472' },
};

// ==================== AUTHENTIC INTELLIJ IDEA NEW UI SVG ICONS (15x15) ====================
const JBPlainFolderIcon: React.FC<{ color?: string; fill?: string }> = ({ color = '#9aa4b2', fill = 'none' }) => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
    <path
      d="M2 4.2C2 3.54 2.54 3 3.2 3H6.15L7.6 4.5H12.8C13.46 4.5 14 5.04 14 5.7V11.8C14 12.46 13.46 13 12.8 13H3.2C2.54 13 2 12.46 2 11.8V4.2Z"
      fill={fill}
      stroke={color}
      strokeWidth="1.25"
      strokeLinejoin="round"
    />
  </svg>
);

const JBModuleIcon: React.FC = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
    <path
      d="M2 4.2C2 3.54 2.54 3 3.2 3H6.15L7.6 4.5H12.8C13.46 4.5 14 5.04 14 5.7V8.2"
      stroke="#9aa4b2"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M2 4.2V11.8C2 12.46 2.54 13 3.2 13H8.2"
      stroke="#9aa4b2"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect x="9.6" y="9.4" width="5.2" height="5.2" rx="1.1" fill="#3574f0" />
  </svg>
);

const JBPackageIcon: React.FC = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
    <path
      d="M2 4.2C2 3.54 2.54 3 3.2 3H6.15L7.6 4.5H12.8C13.46 4.5 14 5.04 14 5.7V11.8C14 12.46 13.46 13 12.8 13H3.2C2.54 13 2 12.46 2 11.8V4.2Z"
      stroke="#9aa4b2"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <circle cx="8" cy="8.8" r="2.1" stroke="#9aa4b2" strokeWidth="1.15" />
    <circle cx="8" cy="8.8" r="0.65" fill="#9aa4b2" />
  </svg>
);

const JBSourcesIcon: React.FC<{ isTest?: boolean }> = ({ isTest }) => {
  const stroke = isTest ? '#3fb950' : '#3574f0';
  const fill = isTest ? 'rgba(63, 185, 80, 0.24)' : 'rgba(53, 116, 240, 0.28)';
  return <JBPlainFolderIcon color={stroke} fill={fill} />;
};

const JBResourcesIcon: React.FC<{ isTest?: boolean }> = ({ isTest }) => {
  const accent = isTest ? '#2dd4bf' : '#d2a856';
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
      <path
        d="M2 4.2C2 3.54 2.54 3 3.2 3H6.15L7.6 4.5H12.8C13.46 4.5 14 5.04 14 5.7V8.4M2 4.2V11.8C2 12.46 2.54 13 3.2 13H8.3"
        stroke="#9aa4b2"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="9.5" y="9.4" width="5.2" height="1.2" rx="0.6" fill={accent} />
      <rect x="9.5" y="11.3" width="5.2" height="1.2" rx="0.6" fill={accent} />
      <rect x="9.5" y="13.2" width="5.2" height="1.2" rx="0.6" fill={accent} />
    </svg>
  );
};

// Infer Java/Kotlin package name from a path under src/main/java, src/test/java, src/main/kotlin, etc.
function inferJvmPackageFromPath(absPath: string, isDir: boolean): string {
  const slash = absPath.replace(/\\/g, '/');
  const dir = isDir ? slash : slash.replace(/\/[^/]+$/, '');
  const m = dir.match(/\/src\/(?:main|test)\/(?:java|kotlin|scala|groovy)\/(.+)$/i) || dir.match(/\/src\/(?:java|kotlin)\/(.+)$/i);
  if (!m) return '';
  return m[1].replace(/^\/+|\/+$/g, '').replace(/\//g, '.');
}

function inferQualifiedReference(node: FileNode): string {
  const pkg = inferJvmPackageFromPath(node.path, node.isDir);
  if (node.isDir) {
    return pkg || node.displayName || node.relPath.replace(/\//g, '.');
  }
  const stem = node.name.replace(/\.[^.]+$/, '');
  if (pkg && ['java', 'kt', 'scala', 'groovy'].includes((node.extension || '').toLowerCase())) {
    return `${pkg}.${stem}`;
  }
  if ((node.extension || '').toLowerCase() === 'py') {
    return node.relPath.replace(/\.py$/i, '').replace(/\//g, '.');
  }
  return node.relPath;
}

function parentDirOf(p: string): string {
  return p.replace(/[\\/][^\\/]+$/, '');
}

function joinPath(base: string, child: string): string {
  const sep = base.includes('\\') ? '\\' : '/';
  const cleanChild = child.replace(/^[\\/]+/, '').replace(/\//g, sep);
  return `${base.replace(/[\\/]+$/, '')}${sep}${cleanChild}`;
}

export const ProjectTreePanel: React.FC<ProjectTreeProps> = React.memo(({
  workspaceRoot,
  defaultProjectsDir = '',
  activePath,
  locateSignal,
  newItemSignal,
  gitFiles,
  gitRepos = [],
  activeGitRepo = '',
  isWorkspaceGitRepo = false,
  gitConflictCount = 0,
  projectModel,
  compileStatus,
  scopeFileColors = true,
  roleRules,
  onCompileProject,
  onSelectGitRepo,
  onInitGitInDir,
  onGitAction,
  onRunTarget,
  onOpenFile,
  onOpenSplitFile,
  onOpenLivePreview,
  onComparePath,
  onCompareWithClipboard,
  onGitCommit,
  onGitDiffFile,
  onGitHistoryFile,
  onGitBlameFile,
  onLocalHistoryFile,
  onFindInDir,
  onOpenTerminalInDir,
  onReformatFile,
  onRunCommand,
  onAiActionOnPath,
  onProjectModelUpdated,
  onRunFile,
  onRefreshGit,
  onOpenFolder,
  onOpenGitClone,
  onWorkspaceOpened,
  onCreateScratch,
  onNotify,
  activePython,
  onReloadIdea,
  onOpenSettings,
  onPathRenamed,
  onPathDeleted,
}) => {
  const { showPrompt, showConfirm, showAlert } = useDialog();
  const [nodes, setNodes] = useState<FileNode[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenMap, setChildrenMap] = useState<Record<string, FileNode[]>>({});
  const [showHidden, setShowHidden] = useState(false);
  // Authentic IntelliJ default: Compact Empty Middle Packages (com.jd.intl.core.track.infra)
  const [compactPackages, setCompactPackages] = useState(true);
  const [libsExpanded, setLibsExpanded] = useState(false);
  const [selected, setSelected] = useState<FileNode | null>(null);
  const [filter, setFilter] = useState('');
  const [deepMatches, setDeepMatches] = useState<any[]>([]);
  const [deepMatchesQuery, setDeepMatchesQuery] = useState('');
  const [deepSearching, setDeepSearching] = useState(false);
  const [deepSelIdx, setDeepSelIdx] = useState(0);
  const filterReqRef = useRef(0);
  const [clipboardNode, setClipboardNode] = useState<{ mode: 'cut' | 'copy'; node: FileNode } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; flipLeft: boolean; flipUp: boolean; node: FileNode } | null>(null);
  const [emptyCtxMenu, setEmptyCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [libCtxMenu, setLibCtxMenu] = useState<{ x: number; y: number; lib: { name: string; version?: string; kind: string; scope?: string } } | null>(null);
  const [createModal, setCreateModal] = useState<{ open: boolean; isDir: boolean; baseDir: string }>({
    open: false,
    isDir: false,
    baseDir: '',
  });

  useEffect(() => {
    setFilter('');
    setDeepMatches([]);
    setDeepMatchesQuery('');
    setDeepSearching(false);
    setDeepSelIdx(0);
  }, [workspaceRoot]);

  useEffect(() => {
    const q = filter.trim();
    if (!q || !workspaceRoot) {
      filterReqRef.current++;
      setDeepMatches([]);
      setDeepMatchesQuery('');
      setDeepSearching(false);
      setDeepSelIdx(0);
      return;
    }
    const seq = ++filterReqRef.current;
    const ctrl = new AbortController();
    setDeepSearching(true);
    const timer = setTimeout(async () => {
      try {
        const items = await api<any[]>(
          `/api/search/everywhere?q=${encodeURIComponent(q)}&scope=tree&limit=100`,
          { signal: ctrl.signal },
        );
        if (seq !== filterReqRef.current) return;
        setDeepMatches(Array.isArray(items) ? items : []);
        setDeepMatchesQuery(q);
        setDeepSelIdx(0);
      } catch (e: any) {
        if (e?.name === 'AbortError' || seq !== filterReqRef.current) return;
        setDeepMatches([]);
        setDeepMatchesQuery(q);
      } finally {
        if (seq === filterReqRef.current) setDeepSearching(false);
      }
    }, 80);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [filter, workspaceRoot]);

  const notify = (msg: string) => onNotify?.(msg);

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

  const resolveNodeGitRepo = (node: FileNode): {
    isInsideGitRepo: boolean;
    isExactRepoRoot: boolean;
    repoRoot: string;
    repoRelPath: string;
    repoSummary?: GitRepoSummary;
  } => {
    const normRel = (node.relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const normPath = (node.path || '').replace(/\\/g, '/').replace(/\/+$/g, '');
    let best: GitRepoSummary | undefined;
    let bestLen = -1;
    let bestRel = '';

    for (const r of gitRepos) {
      const rRel = (r.relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const rRoot = (r.root || '').replace(/\\/g, '/').replace(/\/+$/g, '');
      if (rRel && rRel !== '.') {
        if (normRel === rRel) {
          if (rRel.length > bestLen) { best = r; bestLen = rRel.length; bestRel = '.'; }
        } else if (normRel.startsWith(`${rRel}/`)) {
          if (rRel.length > bestLen) { best = r; bestLen = rRel.length; bestRel = normRel.slice(rRel.length + 1); }
        }
      } else if (rRoot) {
        if (normPath === rRoot) {
          if (0 > bestLen) { best = r; bestLen = 0; bestRel = '.'; }
        } else if (normPath.startsWith(`${rRoot}/`)) {
          if (0 > bestLen) { best = r; bestLen = 0; bestRel = normPath.slice(rRoot.length + 1); }
        }
      }
    }

    if (best) {
      return {
        isInsideGitRepo: true,
        isExactRepoRoot: bestRel === '.',
        repoRoot: best.root,
        repoRelPath: bestRel,
        repoSummary: best,
      };
    }
    if (isWorkspaceGitRepo) {
      const wsRoot = (workspaceRoot || activeGitRepo || '').replace(/\\/g, '/').replace(/\/+$/g, '');
      const exact = !normRel || normRel === '.' || (wsRoot && normPath === wsRoot);
      return {
        isInsideGitRepo: true,
        isExactRepoRoot: Boolean(exact),
        repoRoot: activeGitRepo || workspaceRoot,
        repoRelPath: exact ? '.' : normRel,
      };
    }
    return {
      isInsideGitRepo: false,
      isExactRepoRoot: false,
      repoRoot: '',
      repoRelPath: normRel || '.',
    };
  };

  const clampSubmenuOnEnter = (e: React.MouseEvent<HTMLDivElement>) => {
    const wrap = e.currentTarget;
    const sub = wrap.querySelector(':scope > .ctx-submenu') as HTMLElement | null;
    if (!sub) return;
    wrap.classList.add('submenu-open');
    sub.classList.remove('flip-left', 'flip-up');
    sub.style.bottom = 'auto';
    sub.style.top = '-5px';
    const rect = sub.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    if (rect.right > window.innerWidth - 12) {
      sub.classList.add('flip-left');
    }
    const r2 = sub.getBoundingClientRect();
    // Account for popIn keyframe (translateY(-5px) scale(0.98)) so resting bottom never exceeds viewport
    const fullH = Math.max(r2.height, sub.offsetHeight);
    const restingBottom = r2.top + 6 + fullH;
    const maxBottom = window.innerHeight - 14;
    let topPx = -5;
    if (restingBottom > maxBottom) {
      topPx -= (restingBottom - maxBottom);
    }
    const projectedTop = r2.top + (topPx + 5);
    if (projectedTop < 8) {
      topPx += (8 - projectedTop);
    }
    sub.style.top = `${Math.round(topPx)}px`;
  };

  const resetSubmenuOnLeave = (e: React.MouseEvent<HTMLDivElement>) => {
    const wrap = e.currentTarget;
    wrap.classList.remove('submenu-open');
    const sub = wrap.querySelector(':scope > .ctx-submenu') as HTMLElement | null;
    if (!sub) return;
    sub.style.top = '';
    sub.style.bottom = '';
  };

  const runTargetByPath = useMemo(() => {
    const m = new Map<string, DiscoveredRunTarget>();
    for (const t of projectModel?.runTargets || []) {
      if (t.filePath) m.set(t.filePath, t);
      if (t.relPath) m.set(t.relPath, t);
    }
    return m;
  }, [projectModel]);

  useEffect(() => {
    const close = () => { setCtxMenu(null); setEmptyCtxMenu(null); setLibCtxMenu(null); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setCtxMenu(null); setEmptyCtxMenu(null); setLibCtxMenu(null); }
    };
    const onGlobalClose = (ev: Event) => {
      const src = (ev as CustomEvent)?.detail?.source;
      if (src !== 'tree') { setCtxMenu(null); setEmptyCtxMenu(null); setLibCtxMenu(null); }
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mb:close-menus', onGlobalClose);
    };
  }, []);

  useEffect(() => {
    if (ctxMenu || emptyCtxMenu || libCtxMenu) {
      window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'tree' } }));
    }
  }, [ctxMenu, emptyCtxMenu, libCtxMenu]);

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
        // Also refresh any currently expanded deep directories so user keeps their open folders!
        const openDirs = Object.keys(expanded).filter((k) => expanded[k] && !cmap[k]);
        await Promise.all(
          openDirs.slice(0, 20).map(async (dirPath) => {
            try {
              const kids = await api<FileNode[]>(
                `/api/fs/tree?path=${encodeURIComponent(dirPath)}&depth=1&hidden=${showHidden}&compact=${compactPackages}`
              );
              cmap[dirPath] = kids || [];
            } catch {}
          })
        );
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
    if (node.hasChildren === false && !childrenMap[node.path]?.length) {
      return;
    }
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

  const revealPathInTree = async (targetPath: string, includeTargetDir = false) => {
    if (!targetPath || !workspaceRoot || !targetPath.startsWith(workspaceRoot)) return;
    const sep = workspaceRoot.includes('\\') ? '\\' : '/';
    const rel = targetPath.slice(workspaceRoot.length).replace(/^[\\/]+/, '');
    const segs = rel.split(/[\\/]/).filter(Boolean);
    let cur = workspaceRoot;
    const nextExp: Record<string, boolean> = { ...expanded };
    const nextMap: Record<string, FileNode[]> = { ...childrenMap };
    const stopIdx = includeTargetDir ? segs.length : segs.length - 1;

    for (let i = 0; i < stopIdx; i++) {
      cur = `${cur}${sep}${segs[i]}`;
      const parentKids = nextMap[cur.slice(0, cur.lastIndexOf(sep))] || (i === 0 ? nodes : []);
      const compactedJump = parentKids.find(
        (k) => k.isDir && k.compacted && (targetPath === k.path || targetPath.startsWith(k.path + sep))
      );
      if (compactedJump) {
        cur = compactedJump.path;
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
      const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(targetPath) : targetPath.replace(/"/g, '\\"');
      const el = document.querySelector(`[data-tree-path="${esc}"]`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 80);
  };

  const locateActiveFile = () => {
    if (activePath) revealPathInTree(activePath, false);
  };

  useEffect(() => {
    if (locateSignal && locateSignal > 0) {
      locateActiveFile();
    }
  }, [locateSignal]);

  const targetDirOf = (node: FileNode | null): string => {
    if (!node) return workspaceRoot;
    return node.isDir ? node.path : parentDirOf(node.path);
  };

  const handleCreate = (isDir: boolean, targetNode: FileNode | null = selected) => {
    setCreateModal({ open: true, isDir, baseDir: targetDirOf(targetNode) });
  };

  // JetBrains-style Quick Typed New (Java Class/Interface/Enum/Record, Python File/Package/Jupyter, TS/TSX/Vue/HTML/CSS/HTTP/SQL)
  const handleQuickNewTemplate = async (
    kind: 'java-class' | 'java-interface' | 'java-enum' | 'java-record' | 'py-file' | 'py-pkg' | 'ipynb' | 'ts-file' | 'tsx-comp' | 'vue-sfc' | 'html' | 'css' | 'http' | 'sql' | 'package',
    targetNode: FileNode | null
  ) => {
    const baseDir = targetDirOf(targetNode);
    const meta: Record<string, { title: string; placeholder: string; ext?: string }> = {
      'java-class': { title: 'New Java Class', placeholder: 'OrderService (or sub.OrderService)', ext: '.java' },
      'java-interface': { title: 'New Java Interface', placeholder: 'TrackRepository', ext: '.java' },
      'java-enum': { title: 'New Java Enum', placeholder: 'OrderStatus', ext: '.java' },
      'java-record': { title: 'New Java Record', placeholder: 'OrderDTO', ext: '.java' },
      'py-file': { title: 'New Python File', placeholder: 'service.py', ext: '.py' },
      'py-pkg': { title: 'New Python Package', placeholder: 'analytics' },
      ipynb: { title: 'New Jupyter Notebook', placeholder: 'analysis.ipynb', ext: '.ipynb' },
      'ts-file': { title: 'New TypeScript File', placeholder: 'utils.ts', ext: '.ts' },
      'tsx-comp': { title: 'New React TSX Component', placeholder: 'OrderCard', ext: '.tsx' },
      'vue-sfc': { title: 'New Vue Component', placeholder: 'OrderView', ext: '.vue' },
      html: { title: 'New HTML File', placeholder: 'index.html', ext: '.html' },
      css: { title: 'New Stylesheet (CSS / SCSS)', placeholder: 'styles.css', ext: '.css' },
      http: { title: 'New HTTP Request', placeholder: 'api.http', ext: '.http' },
      sql: { title: 'New SQL File', placeholder: 'migration.sql', ext: '.sql' },
      package: { title: 'New Package / Directory', placeholder: 'com.example.service' },
    };
    const m = meta[kind];
    const raw = await showPrompt({
      title: m.title,
      message: `在 "${targetNode?.relPath || targetNode?.name || workspaceRoot}" 下新建：`,
      placeholder: m.placeholder,
      confirmText: '创建',
    });
    const trimmed = (raw || '').trim();
    if (!trimmed) return;

    try {
      if (kind === 'package') {
        const sub = trimmed.replace(/\./g, '/');
        await api('/api/fs/create', { method: 'POST', body: JSON.stringify({ path: joinPath(baseDir, sub), isDir: true }) });
        await loadRoot(true);
        notify(`已创建包目录: ${trimmed}`);
        return;
      }
      if (kind === 'py-pkg') {
        const pkgDir = joinPath(baseDir, trimmed.replace(/\./g, '/'));
        await api('/api/fs/create', { method: 'POST', body: JSON.stringify({ path: pkgDir, isDir: true }) });
        const initFile = joinPath(pkgDir, '__init__.py');
        const res = await api<{ path: string }>('/api/fs/create', {
          method: 'POST',
          body: JSON.stringify({ path: initFile, isDir: false, content: `"""${trimmed} package."""\n` }),
        });
        await loadRoot(true);
        if (res?.path) onOpenFile(res.path);
        onRefreshGit();
        return;
      }

      let relInput = trimmed;
      if (kind.startsWith('java-')) {
        relInput = trimmed.replace(/\.java$/i, '').replace(/\./g, '/') + '.java';
      } else if (m.ext && !trimmed.includes('.')) {
        relInput = trimmed + m.ext;
      }
      const fullTarget = joinPath(baseDir, relInput);
      const className = relInput.split('/').pop()!.replace(/\.[^.]+$/, '');
      const pkg = inferJvmPackageFromPath(fullTarget, false);
      const pkgLine = pkg ? `package ${pkg};\n\n` : '';
      let content = '';
      switch (kind) {
        case 'java-class':
          content = `${pkgLine}public class ${className} {\n\n}\n`;
          break;
        case 'java-interface':
          content = `${pkgLine}public interface ${className} {\n\n}\n`;
          break;
        case 'java-enum':
          content = `${pkgLine}public enum ${className} {\n    \n}\n`;
          break;
        case 'java-record':
          content = `${pkgLine}public record ${className}() {\n}\n`;
          break;
        case 'py-file':
          content = `"""${className} module."""\n\n\ndef main() -> None:\n    pass\n\n\nif __name__ == "__main__":\n    main()\n`;
          break;
        case 'ipynb':
          content = JSON.stringify({
            cells: [
              { cell_type: 'markdown', metadata: {}, source: [`# ${className}\n`] },
              { cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: ['print("Hello from MASTERBRAIN Jupyter!")\n'] },
            ],
            metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
            nbformat: 4,
            nbformat_minor: 5,
          }, null, 2) + '\n';
          break;
        case 'ts-file':
          content = `export function ${className.replace(/[^a-zA-Z0-9_]/g, '_')}() {\n  \n}\n`;
          break;
        case 'tsx-comp':
          content = `import React from 'react';\n\nexport const ${className}: React.FC = () => {\n  return <div>${className}</div>;\n};\n`;
          break;
        case 'vue-sfc':
          content = `<template>\n  <div class="${className.toLowerCase()}">\n    <h2>${className}</h2>\n  </div>\n</template>\n\n<script setup lang="ts">\n</script>\n\n<style scoped>\n</style>\n`;
          break;
        case 'html':
          content = `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <title>${className}</title>\n</head>\n<body>\n  <h1>${className}</h1>\n</body>\n</html>\n`;
          break;
        case 'css':
          content = `/* ${className} */\n:root {\n  --accent: #3b7cf6;\n}\n`;
          break;
        case 'http':
          content = `### ${className}\nGET http://127.0.0.1:8080/api/health\nAccept: application/json\n`;
          break;
        case 'sql':
          content = `-- ${className}\nSELECT 1;\n`;
          break;
      }

      const res = await api<{ ok: boolean; path: string }>('/api/fs/create', {
        method: 'POST',
        body: JSON.stringify({ path: fullTarget, isDir: false, content }),
      });
      await loadRoot(true);
      if (res?.path) onOpenFile(res.path);
      onRefreshGit();
    } catch (e: any) {
      await showAlert({ title: '创建失败', message: e?.message || String(e) });
    }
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
    const nextPath = joinPath(parentDirOf(node.path), newName.trim());
    try {
      await api('/api/fs/rename', {
        method: 'POST',
        body: JSON.stringify({ oldPath: node.path, newPath: nextPath }),
      });
      onPathRenamed?.(node.path, nextPath, node.isDir);
      await loadRoot(true);
      onRefreshGit();
    } catch (e: any) {
      await showAlert({ title: '重命名失败', message: e?.message || String(e) });
    }
  };

  const handlePasteInto = async (targetNode: FileNode) => {
    if (!clipboardNode) return;
    const dstDir = targetDirOf(targetNode);
    const dstPath = joinPath(dstDir, clipboardNode.node.name);
    try {
      if (clipboardNode.mode === 'cut') {
        if (clipboardNode.node.path === dstPath) return;
        const srcNode = clipboardNode.node;
        await api('/api/fs/rename', {
          method: 'POST',
          body: JSON.stringify({ oldPath: srcNode.path, newPath: dstPath }),
        });
        onPathRenamed?.(srcNode.path, dstPath, srcNode.isDir);
        setClipboardNode(null);
        notify(`已移动: ${srcNode.name}`);
      } else {
        const res = await api<{ ok: boolean; path: string; relPath: string }>('/api/fs/copy', {
          method: 'POST',
          body: JSON.stringify({ src: clipboardNode.node.path, dst: dstDir }),
        });
        notify(`已粘贴副本: ${res?.relPath || clipboardNode.node.name}`);
      }
      await loadRoot(true);
      onRefreshGit();
    } catch (e: any) {
      await showAlert({ title: '粘贴失败', message: e?.message || String(e) });
    }
  };

  const handleDuplicate = async (node: FileNode) => {
    try {
      const res = await api<{ ok: boolean; path: string; relPath: string }>('/api/fs/copy', {
        method: 'POST',
        body: JSON.stringify({ src: node.path, dst: parentDirOf(node.path) }),
      });
      await loadRoot(true);
      if (res?.path && !node.isDir) onOpenFile(res.path);
      onRefreshGit();
      notify(`已创建副本: ${res?.relPath || node.name}`);
    } catch (e: any) {
      await showAlert({ title: '创建副本失败', message: e?.message || String(e) });
    }
  };

  const handleMarkDirectory = async (node: FileNode, role: string) => {
    try {
      const res = await api<{ ok: boolean; model: ProjectModel }>('/api/workspace/mark-dir', {
        method: 'POST',
        body: JSON.stringify({ relPath: node.relPath, role }),
      });
      if (res?.model && onProjectModelUpdated) {
        onProjectModelUpdated(res.model);
      }
      await loadRoot(true);
      const label = role === 'unmarked' || role === '' ? '已取消目录标记' : `已标记为 ${role}`;
      notify(`${node.name}: ${label}`);
    } catch (e: any) {
      await showAlert({ title: '目录标记失败', message: e?.message || String(e) });
    }
  };

  const handleGitStagePath = async (node: FileNode, repoInfo?: { repoRoot: string; repoRelPath: string }) => {
    const rel = repoInfo?.repoRelPath || node.relPath;
    const repo = repoInfo?.repoRoot || '';
    try {
      await api('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths: [rel], repo }) });
      onRefreshGit();
      notify(`Git Add 已暂存: ${rel}`);
    } catch (e: any) {
      await showAlert({ title: 'Git Add 失败', message: e?.message || String(e) });
    }
  };

  const handleGitRollbackPath = async (node: FileNode, repoInfo?: { repoRoot: string; repoRelPath: string }) => {
    const rel = repoInfo?.repoRelPath || node.relPath;
    const repo = repoInfo?.repoRoot || '';
    const ok = await showConfirm({
      title: 'Git Rollback · 放弃本地修改',
      message: `确定放弃 "${rel}" 未提交的修改并恢复到 HEAD 状态吗？此操作不可撤销。`,
      confirmText: '放弃修改',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/git/discard', { method: 'POST', body: JSON.stringify({ paths: [rel], repo }) });
      await loadRoot(true);
      onRefreshGit();
      notify(`已回滚更改: ${rel}`);
    } catch (e: any) {
      await showAlert({ title: 'Git Rollback 失败', message: e?.message || String(e) });
    }
  };

  const handleRevealInOS = async (node: FileNode) => {
    try {
      await api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: node.path }) });
    } catch (e: any) {
      await showAlert({ title: '打开文件管理器失败', message: e?.message || String(e) });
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
      onPathDeleted?.(node.path, node.isDir);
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
      const repoHere = gitRepoByRel.get(n.relPath) || gitRepoByRel.get(n.path);
      if (role === 'sources') return <JBSourcesIcon />;
      if (role === 'test-sources') return <JBSourcesIcon isTest />;
      if (role === 'resources') return <JBResourcesIcon />;
      if (role === 'test-resources') return <JBResourcesIcon isTest />;
      if (role === 'package') return <JBPackageIcon />;
      if (role === 'excluded') return <JBPlainFolderIcon color="#c27834" fill="rgba(194,120,52,0.16)" />;
      if (role === 'module') return <JBModuleIcon />;
      if (repoHere) return <FolderGit2 size={14} color="var(--green-bright)" />;
      if (n.name === '.idea') return <JBPlainFolderIcon color="#56b6c2" />;
      return <JBPlainFolderIcon />;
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

  const nodeMatchesFilter = (n: FileNode, q: string): boolean => {
    const label = (n.displayName || n.name).toLowerCase();
    const rel = (n.relPath || '').toLowerCase();
    if (label.includes(q) || rel.includes(q)) return true;
    if (!n.isDir) return false;
    const loadedKids = childrenMap[n.path] || n.children;
    if (!loadedKids) return Boolean(n.hasChildren);
    return loadedKids.some((child) => nodeMatchesFilter(child, q));
  };

  const renderNodes = (list: FileNode[], depth: number): React.ReactNode => {
    const q = filter.trim().toLowerCase();
    return list
      .filter((n) => (!q ? true : nodeMatchesFilter(n, q)))
      .map((node) => {
        const kids = childrenMap[node.path] || node.children || [];
        const hasAnyChildren = node.isDir ? (childrenMap[node.path] ? kids.length > 0 : Boolean(node.hasChildren)) : false;
        const isOpen = !!expanded[node.path] || (Boolean(q) && kids.length > 0);
        const isSelected = activePath === node.path || selected?.path === node.path;
        const color = statusColor(node.relPath);
        const gst = gitMap.get(node.relPath);
        const role = effectiveRole(node);
        const modBadge = node.isDir ? (projectModel?.moduleBadges?.[node.relPath] || node.badge) : undefined;
        const repoHere = node.isDir ? (gitRepoByRel.get(node.relPath) || gitRepoByRel.get(node.path)) : undefined;
        const runTarget = !node.isDir ? (runTargetByPath.get(node.path) || runTargetByPath.get(node.relPath)) : undefined;
        const label = node.displayName || node.name;
        const isExcluded = role === 'excluded';
        const isCut = clipboardNode?.mode === 'cut' && clipboardNode.node.path === node.path;

        return (
          <React.Fragment key={node.path}>
            <div
              data-tree-path={node.path}
              data-tree-rel={node.relPath}
              data-tree-role={role || undefined}
              data-has-children={node.isDir ? String(hasAnyChildren) : undefined}
              className={`tree-row ${isSelected ? 'selected' : ''}`}
              style={{
                paddingLeft: 6 + depth * 15,
                opacity: isCut ? 0.45 : isExcluded && !isSelected ? 0.62 : 1,
              }}
              onClick={() => {
                setSelected(node);
                if (node.isDir) toggleDir(node);
                else onOpenFile(node.path);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setSelected(node);
                const menuW = 250;
                const menuH = 440;
                const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
                const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
                setCtxMenu({
                  x,
                  y,
                  flipLeft: x + menuW + 240 > window.innerWidth,
                  flipUp: y + 260 > window.innerHeight,
                  node,
                });
              }}
              title={
                role === 'sources' ? `${node.relPath} (Sources Root)` :
                role === 'resources' ? `${node.relPath} (Resources Root)` :
                role === 'test-sources' ? `${node.relPath} (Test Sources Root)` :
                role === 'test-resources' ? `${node.relPath} (Test Resources Root)` :
                role === 'excluded' ? `${node.relPath} (Excluded)` :
                role === 'module' ? `${node.relPath}${modBadge ? ` (${modBadge} Module)` : ' (Module)'}` :
                role === 'package' ? `${label} (Package)` :
                repoHere ? `${node.relPath} (Git: ${repoHere.branch})` :
                node.relPath
              }
            >
              <span
                className="tree-chevron"
                style={{ width: 14, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, opacity: 0.72 }}
              >
                {node.isDir && hasAnyChildren ? (isOpen ? <ChevronDown size={12.5} /> : <ChevronRight size={12.5} />) : null}
              </span>
              {fileIcon(node)}
              <span
                style={{
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  color: isSelected ? 'var(--accent-text)' : (color || undefined),
                  fontWeight: isSelected || role === 'module' ? 600 : 400,
                }}
              >
                {label}
              </span>
              {scopeFileColors && !node.isDir && (() => {
                const fRole = detectFileRole(node.relPath, undefined, roleRules);
                if (!fRole) return null;
                return (
                  <span
                    data-tree-role-color={fRole.id}
                    title={`代码职能: ${fRole.name}`}
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: fRole.color,
                      boxShadow: `0 0 0 1px rgba(0,0,0,0.22)`,
                      flexShrink: 0,
                      marginRight: 2,
                    }}
                  />
                );
              })()}
              {modBadge === 'Spring Boot' && (
                <span className="pill pill-green" style={{ fontSize: 9, padding: '0 4px', height: 15, flexShrink: 0 }}>
                  Spring Boot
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
            {node.isDir && hasAnyChildren && isOpen && renderNodes(kids, depth + 1)}
          </React.Fragment>
        );
      });
  };

  const extLibs = projectModel?.externalLibraries || [];
  const subCls = ctxMenu
    ? `ctx-submenu${ctxMenu.flipLeft ? ' flip-left' : ''}${ctxMenu.flipUp ? ' flip-up' : ''}`
    : 'ctx-submenu';

  const ctxNode = ctxMenu?.node || null;
  const ctxRole = ctxNode ? effectiveRole(ctxNode) : '';
  const ctxIsMaven = Boolean(
    ctxNode && (ctxNode.name === 'pom.xml' || (ctxNode.isDir && (ctxRole === 'module' || projectModel?.modules?.some((m) => m.relPath === ctxNode.relPath && m.kind === 'maven'))))
  );
  const ctxIsNode = Boolean(
    ctxNode && (ctxNode.name === 'package.json' || (ctxNode.isDir && projectModel?.modules?.some((m) => m.relPath === ctxNode.relPath && m.kind === 'node')))
  );
  const ctxPreviewable = Boolean(
    ctxNode && !ctxNode.isDir && onOpenLivePreview &&
    ['md', 'mdx', 'markdown', 'html', 'htm', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'csv', 'tsv', 'json', 'yaml', 'yml', 'css', 'jsx', 'tsx', 'vue'].includes(
      (ctxNode.extension || '').toLowerCase()
    )
  );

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
            title={compactPackages ? '已开启合并空中间包 (com.jd.intl.core.track.infra) · 点击展开原始文件夹' : '开启 IntelliJ 合并空中间包 (Compact Middle Packages)'}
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
          <button className="btn btn-ghost btn-sm" data-testid="project-refresh-btn" title="Refresh" onClick={() => loadRoot(true)}><RefreshCw size={13} /></button>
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

      <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)' }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: 27,
          padding: '0 8px',
          borderRadius: 7,
          background: 'var(--bg-input)',
          border: '1px solid var(--border)',
        }}>
          <Search size={12} color="var(--text-muted)" style={{ flexShrink: 0 }} />
          <input
            data-testid="project-tree-filter-input"
            style={{
              flex: 1,
              minWidth: 0,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              boxShadow: 'none',
              color: 'var(--text-primary)',
              fontSize: 11.5,
              fontFamily: 'inherit',
            }}
            placeholder="过滤文件或目录..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setFilter('');
                return;
              }
              if (!filter.trim() || deepMatches.length === 0) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setDeepSelIdx((i) => Math.min(i + 1, deepMatches.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setDeepSelIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const hit = deepMatches[deepSelIdx] || deepMatches[0];
                if (!hit) return;
                if (hit.isDir || hit.kind === 'dir') {
                  setFilter('');
                  revealPathInTree(hit.path, true);
                } else {
                  onOpenFile(hit.path, hit.line);
                }
              }
            }}
          />
          {filter && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ width: 16, height: 16, padding: 0, color: 'var(--text-muted)' }}
              onClick={() => setFilter('')}
              title="清空过滤"
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>

      <div
        className="panel-body"
        data-testid="project-tree-body"
        tabIndex={0}
        style={{ padding: '4px 0', outline: 'none' }}
        onKeyDown={(e) => {
          if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
          const flattenVisible = (arr: FileNode[]): FileNode[] => {
            const q = filter.trim().toLowerCase();
            const out: FileNode[] = [];
            for (const n of arr) {
              if (q && !nodeMatchesFilter(n, q)) continue;
              out.push(n);
              const kids = childrenMap[n.path] || n.children || [];
              const isOpen = !!expanded[n.path] || (Boolean(q) && kids.length > 0);
              if (n.isDir && isOpen && kids.length > 0) {
                out.push(...flattenVisible(kids));
              }
            }
            return out;
          };
          if (['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter', 'F2', 'Delete'].includes(e.key)) {
            const flat = flattenVisible(nodes);
            if (!flat.length) return;
            const curPath = selected?.path || activePath || '';
            const idx = flat.findIndex((n) => n.path === curPath);
            const curNode = idx >= 0 ? flat[idx] : flat[0];
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              const next = flat[Math.min(flat.length - 1, idx + 1)] || flat[0];
              setSelected(next);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              const prev = flat[Math.max(0, idx <= 0 ? 0 : idx - 1)];
              setSelected(prev);
            } else if (e.key === 'ArrowRight' && curNode) {
              e.preventDefault();
              if (curNode.isDir && !expanded[curNode.path]) toggleDir(curNode);
              else if (!curNode.isDir) onOpenFile(curNode.path);
            } else if (e.key === 'ArrowLeft' && curNode) {
              e.preventDefault();
              if (curNode.isDir && expanded[curNode.path]) {
                setExpanded((p) => ({ ...p, [curNode.path]: false }));
              } else {
                const pDir = parentDirOf(curNode.path);
                const parentNode = flat.find((n) => n.path === pDir);
                if (parentNode) setSelected(parentNode);
              }
            } else if (e.key === 'Enter' && curNode) {
              e.preventDefault();
              if (curNode.isDir) toggleDir(curNode);
              else onOpenFile(curNode.path);
            } else if (e.key === 'F2' && curNode) {
              e.preventDefault();
              handleRename(curNode);
            } else if (e.key === 'Delete' && curNode) {
              e.preventDefault();
              handleDelete(curNode);
            }
          }
        }}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement)?.closest?.('.tree-row')) return;
          if (!workspaceRoot) return;
          e.preventDefault();
          e.stopPropagation();
          setCtxMenu(null);
          setLibCtxMenu(null);
          const mw = 230;
          const mh = 290;
          setEmptyCtxMenu({
            x: Math.max(8, Math.min(e.clientX, window.innerWidth - mw - 8)),
            y: Math.max(8, Math.min(e.clientY, window.innerHeight - mh - 8)),
          });
        }}
      >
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
        ) : filter.trim() ? (() => {
          const visibleDeep = deepMatchesQuery === filter.trim() ? deepMatches : [];
          return (
          <div data-testid="project-tree-search-results" data-results-query={deepMatchesQuery} style={{ padding: '2px 4px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '3px 8px 5px', fontSize: 10.5, color: 'var(--text-muted)' }}>
              <span>{deepSearching || deepMatchesQuery !== filter.trim() ? '正在全工程检索…' : `全工程匹配 · ${visibleDeep.length} 项`}</span>
              <span style={{ opacity: 0.78 }}>↵ 打开 · Esc 清空</span>
            </div>
            {visibleDeep.map((item, idx) => {
              const isDirItem = Boolean(item.isDir || item.kind === 'dir');
              const isSymItem = String(item.kind || '').startsWith('symbol:');
              const ext = !isDirItem ? (String(item.name || '').split('.').pop()?.toLowerCase() || '') : '';
              const badge = !isDirItem && !isSymItem ? FILE_BADGE_MAP[ext] : null;
              const color = !isDirItem ? statusColor(item.relPath || '') : undefined;
              const parentHint = item.relPath || item.detail || '';
              return (
                <div
                  key={`${item.kind}-${item.path}-${item.line || 0}-${idx}`}
                  data-testid="project-tree-search-item"
                  data-tree-path={item.path}
                  className={`tree-row ${idx === deepSelIdx ? 'selected' : ''}`}
                  style={{ height: 'auto', minHeight: 34, padding: '4px 8px', alignItems: 'flex-start', gap: 7, borderRadius: 6 }}
                  title={`${item.name}${item.line ? `:${item.line}` : ''} — ${parentHint}`}
                  onMouseEnter={() => setDeepSelIdx(idx)}
                  onClick={() => {
                    if (isDirItem) {
                      setFilter('');
                      revealPathInTree(item.path, true);
                    } else {
                      onOpenFile(item.path, item.line);
                    }
                  }}
                >
                  <span style={{ marginTop: 2, display: 'inline-flex', flexShrink: 0 }}>
                    {isDirItem ? (
                      <JBPlainFolderIcon color={projectModel?.moduleBadges?.[item.relPath] ? '#3574f0' : '#9aa4b2'} />
                    ) : isSymItem ? (
                      <Hash size={13} color="var(--orange)" />
                    ) : badge ? (
                      <span className="file-ext-badge" style={{ background: badge.bg, color: badge.fg }}>{badge.label}</span>
                    ) : (
                      <File size={13} color="var(--text-secondary)" />
                    )}
                  </span>
                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: color || 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.name}
                        {item.line ? `:${item.line}` : ''}
                      </span>
                      {isSymItem && (
                        <span className="pill" style={{ fontSize: 9, flexShrink: 0 }}>{String(item.kind).replace('symbol:', '')}</span>
                      )}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.container ? `${item.package ? `${item.package}.` : ''}${item.container} · ${parentHint}` : parentHint}
                    </div>
                  </div>
                </div>
              );
            })}
            {!deepSearching && deepMatchesQuery === filter.trim() && visibleDeep.length === 0 && (
              <div style={{ padding: '20px 10px', textAlign: 'center', fontSize: 11.5, color: 'var(--text-muted)' }}>
                未在工程中找到匹配项
              </div>
            )}
          </div>
          );
        })() : (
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
                  <span style={{ width: 14, display: 'inline-flex', flexShrink: 0, opacity: 0.72 }}>
                    {libsExpanded ? <ChevronDown size={12.5} /> : <ChevronRight size={12.5} />}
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
                      data-testid="project-extlib-row"
                      style={{ paddingLeft: 26, height: 22, fontSize: 11, color: 'var(--text-secondary)' }}
                      title={`${lib.name}${lib.version ? `:${lib.version}` : ''}${lib.scope ? ` (${lib.scope})` : ''}`}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setCtxMenu(null);
                        setEmptyCtxMenu(null);
                        setLibCtxMenu({
                          x: Math.max(8, Math.min(e.clientX, window.innerWidth - 245)),
                          y: Math.max(8, Math.min(e.clientY, window.innerHeight - 180)),
                          lib,
                        });
                      }}
                    >
                      <span className="file-ext-badge" style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)', fontSize: 8.5 }}>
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

      {/* Complete JetBrains (IntelliJ IDEA + PyCharm + WebStorm) Right-Click Context Menu */}
      {ctxMenu && ctxNode && (
        <div
          className="context-menu"
          data-testid="project-context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 1. New ▸ (IntelliJ + PyCharm + WebStorm) */}
          <div className="ctx-submenu-wrap" data-testid="ctx-submenu-new" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
            <div className="ctx-item">
              <span style={{ fontWeight: 600 }}>New</span>
              <span style={{ opacity: 0.65 }}>▸</span>
            </div>
            <div className={subCls}>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('java-class', n); }}>
                <span>Java Class...</span><span className="mono" style={{ fontSize: 10, color: '#6ea1ff' }}>C</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('java-interface', n); }}>
                <span>Java Interface...</span><span className="mono" style={{ fontSize: 10, color: '#4ade80' }}>I</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('java-enum', n); }}>
                <span>Java Enum...</span><span className="mono" style={{ fontSize: 10, color: '#e5ba5c' }}>E</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('java-record', n); }}>
                <span>Java Record...</span><span className="mono" style={{ fontSize: 10, color: '#a78bfa' }}>R</span>
              </div>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('py-file', n); }}>
                <span>Python File (.py)...</span><span className="mono" style={{ fontSize: 10, color: '#5ec7d6' }}>Py</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('py-pkg', n); }}>
                <span>Python Package...</span><span className="mono" style={{ fontSize: 10, color: '#5ec7d6' }}>Pkg</span>
              </div>
              <div className="ctx-item" data-testid="ctx-new-ipynb" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('ipynb', n); }}>
                <span>Jupyter Notebook (.ipynb)...</span><span className="mono" style={{ fontSize: 10, color: '#fb923c' }}>NB</span>
              </div>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('ts-file', n); }}>
                <span>TypeScript File (.ts)...</span><span className="mono" style={{ fontSize: 10, color: '#6ea1ff' }}>TS</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('tsx-comp', n); }}>
                <span>React TSX Component...</span><span className="mono" style={{ fontSize: 10, color: '#38bdf8' }}>TSX</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('vue-sfc', n); }}>
                <span>Vue Component (.vue)...</span><span className="mono" style={{ fontSize: 10, color: '#4ade80' }}>Vue</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('html', n); }}>
                <span>HTML File (.html)...</span><span className="mono" style={{ fontSize: 10, color: '#fb923c' }}>&lt;&gt;</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('css', n); }}>
                <span>Stylesheet (.css / .scss)...</span><span className="mono" style={{ fontSize: 10, color: '#a78bfa' }}>CSS</span>
              </div>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleCreate(false, n); }}>
                <span>File...</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('package', n); }}>
                <span>Package / Directory...</span>
              </div>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('http', n); }}>
                <span>HTTP Request (.http)...</span>
              </div>
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleQuickNewTemplate('sql', n); }}>
                <span>SQL File (.sql)...</span>
              </div>
              {onCreateScratch && (
                <div className="ctx-item" onClick={() => { setCtxMenu(null); onCreateScratch('sql'); }}>
                  <span>Scratch File</span>
                </div>
              )}
            </div>
          </div>

          {/* 2. Open / Split / Preview / Run / Build Module */}
          {!ctxNode.isDir && (
            <>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { onOpenFile(ctxNode.path); setCtxMenu(null); }}>
                <span>Open</span>
              </div>
              {onOpenSplitFile && (
                <div className="ctx-item" onClick={() => { onOpenSplitFile(ctxNode.path); setCtxMenu(null); }}>
                  <span>Open in Split Right</span>
                </div>
              )}
              {ctxPreviewable && onOpenLivePreview && (
                <div className="ctx-item" onClick={() => { onOpenLivePreview(ctxNode.path); setCtxMenu(null); }}>
                  <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>⚡ Live Preview (WebStorm / MD)</span>
                </div>
              )}
              {(() => {
                const rt = runTargetByPath.get(ctxNode.path) || runTargetByPath.get(ctxNode.relPath);
                if (rt && onRunTarget) {
                  return (
                    <div className="ctx-item" onClick={() => { onRunTarget(rt); setCtxMenu(null); }}>
                      <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ Run '{rt.name}'</span>
                    </div>
                  );
                }
                if ((ctxNode.extension === 'py' || ctxNode.extension === 'sh' || ctxNode.extension === 'go' || ctxNode.name === 'pom.xml') && onRunFile) {
                  return (
                    <div className="ctx-item" onClick={() => { onRunFile(ctxNode); setCtxMenu(null); }}>
                      <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ Run '{ctxNode.name}'</span>
                    </div>
                  );
                }
                return null;
              })()}
            </>
          )}

          {ctxNode.isDir && ctxRole === 'module' && onCompileProject && (
            <>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { onCompileProject(ctxNode.relPath); setCtxMenu(null); }}>
                <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>🔨 Build Module '{ctxNode.name}'</span>
              </div>
            </>
          )}

          <div className="ctx-sep" />

          {/* 3. Cut / Copy / Paste / Duplicate / Copy Path & Reference ▸ */}
          <div className="ctx-item" data-testid="ctx-cut" onClick={() => { setClipboardNode({ mode: 'cut', node: ctxNode }); setCtxMenu(null); notify(`已剪切: ${ctxNode.name}`); }}>
            <span>Cut</span><span className="kbd">{fmtShortcut('⌘X')}</span>
          </div>
          <div className="ctx-item" data-testid="ctx-copy" onClick={() => { setClipboardNode({ mode: 'copy', node: ctxNode }); setCtxMenu(null); notify(`已复制: ${ctxNode.name}`); }}>
            <span>Copy</span><span className="kbd">{fmtShortcut('⌘C')}</span>
          </div>
          <div
            className={`ctx-item ${clipboardNode ? '' : 'disabled'}`}
            data-testid="ctx-paste"
            onClick={() => { const n = ctxNode; setCtxMenu(null); handlePasteInto(n); }}
          >
            <span>Paste{clipboardNode ? ` (${clipboardNode.node.name})` : ''}</span><span className="kbd">{fmtShortcut('⌘V')}</span>
          </div>
          <div className="ctx-item" data-testid="ctx-duplicate" onClick={() => { const n = ctxNode; setCtxMenu(null); handleDuplicate(n); }}>
            <span>Duplicate...</span><span className="kbd">{fmtShortcut('⌘D')}</span>
          </div>

          <div className="ctx-submenu-wrap" data-testid="ctx-submenu-copy-path" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
            <div className="ctx-item">
              <span>Copy Path / Reference</span>
              <span style={{ opacity: 0.65 }}>▸</span>
            </div>
            <div className={subCls}>
              <div className="ctx-item" onClick={() => { navigator.clipboard.writeText(ctxNode.path); setCtxMenu(null); notify('已复制绝对路径'); }}>
                <span>Absolute Path</span>
              </div>
              <div className="ctx-item" onClick={() => { navigator.clipboard.writeText(ctxNode.relPath); setCtxMenu(null); notify('已复制相对路径'); }}>
                <span>Path From Content Root</span>
              </div>
              <div className="ctx-item" onClick={() => { navigator.clipboard.writeText(ctxNode.name); setCtxMenu(null); notify('已复制文件名'); }}>
                <span>File / Folder Name</span>
              </div>
              <div className="ctx-item" onClick={() => { const ref = inferQualifiedReference(ctxNode); navigator.clipboard.writeText(ref); setCtxMenu(null); notify(`已复制引用: ${ref}`); }}>
                <span>Qualified Reference (FQCN)</span>
              </div>
            </div>
          </div>

          <div className="ctx-sep" />

          {/* 4. Find / Replace in Files + Reformat Code */}
          {onFindInDir && (
            <>
              <div
                className="ctx-item"
                data-testid="ctx-find-in-files"
                onClick={() => {
                  const dirRel = ctxNode.isDir ? ctxNode.relPath : ctxNode.relPath.replace(/\/[^/]+$/, '');
                  setCtxMenu(null);
                  onFindInDir(dirRel, false);
                }}
              >
                <span>Find in Files...</span><span className="kbd">{fmtShortcut('⌘⇧F')}</span>
              </div>
              <div
                className="ctx-item"
                onClick={() => {
                  const dirRel = ctxNode.isDir ? ctxNode.relPath : ctxNode.relPath.replace(/\/[^/]+$/, '');
                  setCtxMenu(null);
                  onFindInDir(dirRel, true);
                }}
              >
                <span>Replace in Files...</span><span className="kbd">{fmtShortcut('⌘⇧R')}</span>
              </div>
            </>
          )}
          {!ctxNode.isDir && onReformatFile && (
            <div className="ctx-item" onClick={() => { const p = ctxNode.path; setCtxMenu(null); onReformatFile(p); }}>
              <span>Reformat Code</span><span className="kbd">{fmtShortcut('⌘⌥L')}</span>
            </div>
          )}

          <div className="ctx-sep" />

          {/* 5. Git ▸ (Full IntelliJ IDEA Suite) */}
          {(() => {
            const gInfo = resolveNodeGitRepo(ctxNode);
            const runGitAct = (act: string) => {
              const n = ctxNode;
              setCtxMenu(null);
              if (onGitAction) {
                onGitAction(act, { node: n, repoRoot: gInfo.repoRoot, repoRelPath: gInfo.repoRelPath });
                return;
              }
              if (act === 'commit') onGitCommit?.();
              else if (act === 'add') handleGitStagePath(n, gInfo);
              else if (act === 'rollback') handleGitRollbackPath(n, gInfo);
              else if (act === 'diff' && !n.isDir) onGitDiffFile?.(gInfo.repoRelPath);
              else if (act === 'history') onGitHistoryFile?.(gInfo.repoRelPath);
              else if (act === 'blame' && !n.isDir) onGitBlameFile?.(n.path);
              else if (act === 'init') onInitGitInDir?.(n.path);
              else if (act === 'clone') onOpenGitClone?.();
              else if (act === 'switch-repo' && gInfo.repoRoot) onSelectGitRepo?.(gInfo.repoRoot);
            };
            const showSwitchRepo = Boolean(
              ctxNode.isDir &&
              gInfo.isExactRepoRoot &&
              gInfo.repoSummary &&
              gitRepos.length > 1 &&
              gInfo.repoRoot !== activeGitRepo &&
              onSelectGitRepo,
            );
            const showIgnore = !gInfo.isExactRepoRoot && ctxNode.name !== '.gitignore';

            return (
              <div
                className="ctx-submenu-wrap"
                data-testid="ctx-submenu-git"
                onMouseEnter={clampSubmenuOnEnter}
                onMouseLeave={resetSubmenuOnLeave}
              >
                <div className="ctx-item">
                  <span>Git</span>
                  <span style={{ opacity: 0.65 }}>▸</span>
                </div>
                <div className={subCls}>
                  {gInfo.isInsideGitRepo ? (
                    <>
                      <div className="ctx-item" data-testid="ctx-git-commit" onClick={() => runGitAct('commit')}>
                        <span>Commit {ctxNode.isDir ? 'Directory...' : 'File...'}</span>
                        <span className="kbd">{fmtShortcut('⌘K')}</span>
                      </div>
                      <div className="ctx-item" data-testid="ctx-git-add" onClick={() => runGitAct('add')}>
                        <span>Add (Stage)</span>
                      </div>
                      <div className="ctx-item" data-testid="ctx-git-unstage" onClick={() => runGitAct('unstage')}>
                        <span>Unstage</span>
                      </div>
                      <div className="ctx-item danger" data-testid="ctx-git-rollback" onClick={() => runGitAct('rollback')}>
                        <span>Rollback Changes...</span>
                      </div>
                      <div className="ctx-sep" />
                      <div className="ctx-item" data-testid="ctx-git-diff" onClick={() => runGitAct('diff')}>
                        <span>Show Diff</span>
                      </div>
                      <div className="ctx-item" data-testid="ctx-git-history" onClick={() => runGitAct('history')}>
                        <span>Show History</span>
                      </div>
                      {!ctxNode.isDir && (
                        <div className="ctx-item" data-testid="ctx-git-blame" onClick={() => runGitAct('blame')}>
                          <span>Annotate with Git Blame</span>
                        </div>
                      )}
                      <div className="ctx-item" data-testid="ctx-git-compare-rev" onClick={() => runGitAct('compare-rev')}>
                        <span>Compare with Revision...</span>
                      </div>
                      <div className="ctx-item" data-testid="ctx-git-compare-branch" onClick={() => runGitAct('compare-branch')}>
                        <span>Compare with Branch...</span>
                      </div>
                      <div className="ctx-sep" />
                      {/* 2nd level: Branches & Merge ▸ */}
                      <div
                        className="ctx-submenu-wrap"
                        data-testid="ctx-git-submenu-branches"
                        onMouseEnter={clampSubmenuOnEnter}
                        onMouseLeave={resetSubmenuOnLeave}
                      >
                        <div className="ctx-item">
                          <span>Branches &amp; Merge</span>
                          <span style={{ opacity: 0.65 }}>▸</span>
                        </div>
                        <div className={subCls}>
                          <div className="ctx-item" data-testid="ctx-git-new-branch" onClick={() => runGitAct('new-branch')}>
                            <span>New Branch...</span>
                          </div>
                          <div className="ctx-item" data-testid="ctx-git-branches" onClick={() => runGitAct('branches')}>
                            <span>Branches &amp; Log...</span>
                          </div>
                          <div className="ctx-sep" />
                          <div className="ctx-item" data-testid="ctx-git-merge" onClick={() => runGitAct('merge')}>
                            <span>Merge...</span>
                          </div>
                          <div className="ctx-item" data-testid="ctx-git-rebase" onClick={() => runGitAct('rebase')}>
                            <span>Rebase...</span>
                          </div>
                          <div className="ctx-item" data-testid="ctx-git-conflicts" onClick={() => runGitAct('conflicts')}>
                            <span>{gitConflictCount > 0 ? `Resolve Conflicts (${gitConflictCount})...` : 'Resolve Conflicts...'}</span>
                          </div>
                          <div className="ctx-sep" />
                          <div className="ctx-item" data-testid="ctx-git-reset-head" onClick={() => runGitAct('reset-head')}>
                            <span>Reset HEAD...</span>
                          </div>
                          <div className="ctx-item" data-testid="ctx-git-new-tag" onClick={() => runGitAct('new-tag')}>
                            <span>New Tag...</span>
                          </div>
                        </div>
                      </div>
                      {/* 2nd level: Stash & Patch ▸ */}
                      <div
                        className="ctx-submenu-wrap"
                        data-testid="ctx-git-submenu-stash"
                        onMouseEnter={clampSubmenuOnEnter}
                        onMouseLeave={resetSubmenuOnLeave}
                      >
                        <div className="ctx-item">
                          <span>Stash &amp; Patch</span>
                          <span style={{ opacity: 0.65 }}>▸</span>
                        </div>
                        <div className={subCls}>
                          <div className="ctx-item" data-testid="ctx-git-stash-save" onClick={() => runGitAct('stash-save')}>
                            <span>Stash Changes...</span>
                          </div>
                          <div className="ctx-item" data-testid="ctx-git-stash-pop" onClick={() => runGitAct('stash-pop')}>
                            <span>Unstash / Manage Stash...</span>
                          </div>
                          <div className="ctx-sep" />
                          <div className="ctx-item" data-testid="ctx-git-create-patch" onClick={() => runGitAct('create-patch')}>
                            <span>Create Patch...</span>
                          </div>
                          <div className="ctx-item" data-testid="ctx-git-apply-patch" onClick={() => runGitAct('apply-patch')}>
                            <span>Apply Patch...</span>
                          </div>
                          {showIgnore && (
                            <>
                              <div className="ctx-sep" />
                              <div className="ctx-item" data-testid="ctx-git-ignore" onClick={() => runGitAct('ignore')}>
                                <span>Add to .gitignore</span>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="ctx-sep" />
                      <div className="ctx-item" data-testid="ctx-git-fetch" onClick={() => runGitAct('fetch')}>
                        <span>Fetch</span>
                      </div>
                      <div className="ctx-item" data-testid="ctx-git-pull" onClick={() => runGitAct('pull')}>
                        <span>Pull...</span>
                        <span className="kbd">{fmtShortcut('⌘T')}</span>
                      </div>
                      <div className="ctx-item" data-testid="ctx-git-push" onClick={() => runGitAct('push')}>
                        <span>Push...</span>
                        <span className="kbd">{fmtShortcut('⌘⇧K')}</span>
                      </div>
                      <div className="ctx-item" data-testid="ctx-git-remotes" onClick={() => runGitAct('remotes')}>
                        <span>Manage Remotes...</span>
                      </div>
                      {showSwitchRepo && (
                        <>
                          <div className="ctx-sep" />
                          <div className="ctx-item" data-testid="ctx-git-switch-repo" onClick={() => runGitAct('switch-repo')}>
                            <span style={{ color: 'var(--green-bright)' }}>
                              Switch Active Repo ({gInfo.repoSummary?.branch})
                            </span>
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      {onInitGitInDir && (
                        <div className="ctx-item" data-testid="ctx-git-init" onClick={() => runGitAct('init')}>
                          <span>Initialize Git Repository Here</span>
                        </div>
                      )}
                      {onOpenGitClone && (
                        <div className="ctx-item" data-testid="ctx-git-clone" onClick={() => runGitAct('clone')}>
                          <span>Clone Repository...</span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {/* 6. Local History + Compare With */}
          {!ctxNode.isDir && onLocalHistoryFile && (
            <div className="ctx-item" onClick={() => { const p = ctxNode.path; setCtxMenu(null); onLocalHistoryFile(p); }}>
              <span>Local History · Show History...</span>
            </div>
          )}
          <div className="ctx-item" onClick={() => { onComparePath(ctxNode.path, ctxNode.isDir); setCtxMenu(null); }}>
            <span>Compare With... (Beyond Compare)</span>
          </div>
          {!ctxNode.isDir && onCompareWithClipboard && (
            <div className="ctx-item" onClick={() => { const p = ctxNode.path; setCtxMenu(null); onCompareWithClipboard(p); }}>
              <span>Compare With Clipboard</span>
            </div>
          )}

          {/* 7. Open In ▸ (Embedded Terminal / Finder·Explorer) */}
          <div className="ctx-submenu-wrap" data-testid="ctx-submenu-open-in" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
            <div className="ctx-item">
              <span>Open In</span>
              <span style={{ opacity: 0.65 }}>▸</span>
            </div>
            <div className={subCls}>
              {onOpenTerminalInDir && (
                <div className="ctx-item" onClick={() => { const d = targetDirOf(ctxNode); setCtxMenu(null); onOpenTerminalInDir(d, ctxNode.isDir ? ctxNode.name : 'Terminal'); }}>
                  <span>Embedded Terminal Here</span>
                </div>
              )}
              <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleRevealInOS(n); }}>
                <span>Finder / Explorer (Reveal on Disk)</span>
              </div>
            </div>
          </div>

          {/* 8. Mark Directory as ▸ (IntelliJ + PyCharm + WebStorm) */}
          {ctxNode.isDir && (
            <div className="ctx-submenu-wrap" data-testid="ctx-submenu-mark-dir" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
              <div className="ctx-item">
                <span>Mark Directory as</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleMarkDirectory(n, 'sources'); }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><JBSourcesIcon /> Sources Root</span>
                </div>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleMarkDirectory(n, 'test-sources'); }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><JBSourcesIcon isTest /> Test Sources Root</span>
                </div>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleMarkDirectory(n, 'resources'); }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><JBResourcesIcon /> Resources Root</span>
                </div>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleMarkDirectory(n, 'test-resources'); }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><JBResourcesIcon isTest /> Test Resources Root</span>
                </div>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleMarkDirectory(n, 'templates'); }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><JBPlainFolderIcon color="#a78bfa" fill="rgba(167,139,250,0.18)" /> Template Folder (PyCharm)</span>
                </div>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleMarkDirectory(n, 'excluded'); }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><JBPlainFolderIcon color="#c27834" fill="rgba(194,120,52,0.16)" /> Excluded</span>
                </div>
                <div className="ctx-sep" />
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleMarkDirectory(n, 'unmarked'); }}>
                  <span>Unmark Directory</span>
                </div>
              </div>
            </div>
          )}

          {/* 9. Maven / Python / npm ▸ (Contextual Build & Runtime Actions) */}
          {(ctxNode.extension === 'py' || ctxNode.name === 'pyproject.toml' || ctxNode.name === 'requirements.txt') && onRunCommand && (() => {
            const pyBin = activePython || 'python3';
            return (
              <div className="ctx-submenu-wrap" data-testid="ctx-submenu-python" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
                <div className="ctx-item">
                  <span>Python (PyCharm)</span>
                  <span style={{ opacity: 0.65 }}>▸</span>
                </div>
                <div className={subCls}>
                  {ctxNode.extension === 'py' && (
                    <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); onRunCommand(`Python · ${n.name}`, pyBin, [n.path], parentDirOf(n.path)); }}>
                      <span>▶ Run '{ctxNode.name}'</span>
                    </div>
                  )}
                  <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); onRunCommand(`Pytest · ${n.name}`, pyBin, ['-m', 'pytest', '-vv', n.path], workspaceRoot); }}>
                    <span>▶ Run Pytest on Target</span>
                  </div>
                  {ctxNode.name === 'requirements.txt' && (
                    <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); onRunCommand('pip install -r requirements.txt', pyBin, ['-m', 'pip', 'install', '-r', n.path], workspaceRoot); }}>
                      <span>Install requirements.txt</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
          {ctxIsMaven && onRunCommand && (
            <div className="ctx-submenu-wrap" data-testid="ctx-submenu-maven" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
              <div className="ctx-item">
                <span>Maven</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                {(['compile', 'test', 'package', 'clean install'] as const).map((goal) => (
                  <div
                    key={goal}
                    className="ctx-item"
                    onClick={() => {
                      const pom = ctxNode.name === 'pom.xml' ? ctxNode.path : joinPath(ctxNode.path, 'pom.xml');
                      const args = ['-f', pom, ...goal.split(' '), ...(goal !== 'test' ? ['-DskipTests'] : [])];
                      setCtxMenu(null);
                      onRunCommand(`Maven · ${goal} (${ctxNode.name})`, 'mvn', args, ctxNode.isDir ? ctxNode.path : parentDirOf(ctxNode.path));
                    }}
                  >
                    <span>mvn {goal}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {ctxIsNode && onRunCommand && (
            <div className="ctx-submenu-wrap" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
              <div className="ctx-item">
                <span>npm / WebStorm</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                {[
                  ['npm install', ['install']],
                  ['npm run dev', ['run', 'dev']],
                  ['npm run build', ['run', 'build']],
                  ['npm test', ['test']],
                ].map(([label, args]) => (
                  <div
                    key={label as string}
                    className="ctx-item"
                    onClick={() => {
                      const cwd = ctxNode.isDir ? ctxNode.path : parentDirOf(ctxNode.path);
                      setCtxMenu(null);
                      onRunCommand(label as string, 'npm', args as string[], cwd);
                    }}
                  >
                    <span>{label as string}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {(ctxNode.name === '.idea' || ctxNode.extension === 'iml' || (ctxNode.relPath || '').startsWith('.idea/')) && onReloadIdea && (
            <div className="ctx-item" data-testid="ctx-reload-idea" onClick={() => { setCtxMenu(null); onReloadIdea(); }}>
              <span style={{ color: 'var(--cyan)', fontWeight: 600 }}>↻ Reload .idea Project Configuration</span>
            </div>
          )}

          {/* 10. AI Assistant ▸ */}
          {onAiActionOnPath && (
            <div className="ctx-submenu-wrap" data-testid="ctx-submenu-ai" onMouseEnter={clampSubmenuOnEnter} onMouseLeave={resetSubmenuOnLeave}>
              <div className="ctx-item">
                <span style={{ color: 'var(--cyan)' }}>✦ AI Assistant</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); onAiActionOnPath('explain', n); }}>
                  <span>AI Explain Code / Structure</span>
                </div>
                <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); onAiActionOnPath('review', n); }}>
                  <span>AI Code Review</span>
                </div>
                {!ctxNode.isDir && (
                  <>
                    <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); onAiActionOnPath('tests', n); }}>
                      <span>AI Generate Unit Tests</span>
                    </div>
                    <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); onAiActionOnPath('refactor', n); }}>
                      <span>AI Refactor &amp; Optimize</span>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="ctx-sep" />

          {/* 11. Rename / Delete / Reload from Disk */}
          <div className="ctx-item" onClick={() => { const n = ctxNode; setCtxMenu(null); handleRename(n); }}>
            <span>Refactor · Rename...</span><span className="kbd">{fmtShortcut('⇧F6')}</span>
          </div>
          <div className="ctx-item danger" onClick={() => { const n = ctxNode; setCtxMenu(null); handleDelete(n); }}>
            <span>Delete...</span><span className="kbd">⌫</span>
          </div>
          <div className="ctx-item" onClick={() => { setCtxMenu(null); loadRoot(true); onRefreshGit(); }}>
            <span>Reload from Disk</span>
          </div>
        </div>
      )}

      {/* JetBrains External Libraries Right-Click Menu */}
      {libCtxMenu && (
        <div
          className="context-menu"
          data-testid="project-extlib-context-menu"
          style={{ left: libCtxMenu.x, top: libCtxMenu.y, minWidth: 228 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            onClick={() => {
              const coord = `${libCtxMenu.lib.name}${libCtxMenu.lib.version ? `:${libCtxMenu.lib.version}` : ''}`;
              navigator.clipboard?.writeText(coord).catch(() => {});
              setLibCtxMenu(null);
              notify(`已复制依赖坐标: ${coord}`);
            }}
          >
            <span>Copy Coordinates</span>
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              navigator.clipboard?.writeText(libCtxMenu.lib.name).catch(() => {});
              setLibCtxMenu(null);
              notify(`已复制依赖名: ${libCtxMenu.lib.name}`);
            }}
          >
            <span>Copy Library Name</span>
          </div>
          {(() => {
            const manifestNames = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'package.json', 'pyproject.toml', 'requirements.txt', 'go.mod'];
            const buildNode = nodes.find((n) => !n.isDir && manifestNames.includes(n.name));
            return buildNode ? (
              <div
                className="ctx-item"
                onClick={() => {
                  setLibCtxMenu(null);
                  onOpenFile(buildNode.path);
                }}
              >
                <span>Open Build Config ({buildNode.name})</span>
              </div>
            ) : null;
          })()}
          {onOpenSettings && (
            <>
              <div className="ctx-sep" />
              <div
                className="ctx-item"
                onClick={() => {
                  const kind = libCtxMenu.lib.kind;
                  setLibCtxMenu(null);
                  onOpenSettings(kind === 'python' ? 'python' : 'maven');
                }}
              >
                <span>Configure SDK / Maven...</span>
              </div>
            </>
          )}
        </div>
      )}

      {/* JetBrains Empty Project Tree Right-Click Menu */}
      {emptyCtxMenu && (
        <div
          className="context-menu"
          data-testid="project-empty-context-menu"
          style={{ left: emptyCtxMenu.x, top: emptyCtxMenu.y, minWidth: 220 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); handleCreate(false, null); }}>
            <span>New File...</span>
          </div>
          <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); handleCreate(true, null); }}>
            <span>New Directory...</span>
          </div>
          <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); handleQuickNewTemplate('py-file', null); }}>
            <span>New Python File (.py)...</span>
          </div>
          <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); handleQuickNewTemplate('ipynb', null); }}>
            <span>New Jupyter Notebook (.ipynb)...</span>
          </div>
          <div className="ctx-sep" />
          {onFindInDir && (
            <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); onFindInDir('', false); }}>
              <span>Find in Files...</span><span className="kbd">{fmtShortcut('⌘⇧F')}</span>
            </div>
          )}
          {onOpenTerminalInDir && workspaceRoot && (
            <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); onOpenTerminalInDir(workspaceRoot, 'Terminal'); }}>
              <span>Open Embedded Terminal Here</span>
            </div>
          )}
          <div className="ctx-sep" />
          {onReloadIdea && (
            <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); onReloadIdea(); }}>
              <span>Reload .idea Project Configuration</span>
            </div>
          )}
          <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); setExpanded({}); }}>
            <span>Collapse All</span>
          </div>
          <div className="ctx-item" onClick={() => { setEmptyCtxMenu(null); loadRoot(true); onRefreshGit(); }}>
            <span>Reload from Disk</span>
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
            onCreateScratch={onCreateScratch ? () => onCreateScratch('sql') : undefined}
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
});
