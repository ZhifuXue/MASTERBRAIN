import React, { useEffect, useState } from 'react';
import {
  Code2, DownloadCloud, FilePlus, FolderOpen, FolderPlus, GitBranch,
  GitMerge, Layers, Palette, Play, Rocket, Settings, Sparkles, Terminal, Wrench, Zap,
} from 'lucide-react';
import { fmtShortcut } from '../utils/platform';
import { BrandLogo } from './BrandLogo';

export interface MenuBarProps {
  workspaceName: string;
  workspaceRoot: string;
  recentWorkspaces: string[];
  theme: string;
  updateAvailable?: boolean;
  onAction: (actionId: string) => void;
  onOpenRecent: (folderPath: string) => void;
}

interface MenuEntry {
  type?: 'item' | 'sep';
  id?: string;
  label?: string;
  shortcut?: string;
  accent?: boolean;
  badge?: string;
  icon?: React.ReactNode;
  onClick?: () => void;
}

export const MenuBar: React.FC<MenuBarProps> = ({
  workspaceName,
  workspaceRoot,
  recentWorkspaces,
  theme,
  updateAvailable = false,
  onAction,
  onOpenRecent,
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [focusIdx, setFocusIdx] = useState<number>(-1);
  const menusRef = React.useRef<{ key: string; label: string; items: MenuEntry[] }[]>([]);
  const isWinOverlay = window.jetlite?.platform === 'win32';
  const isMacDesktop = window.jetlite?.platform === 'darwin';

  useEffect(() => {
    const onGlobalClose = (ev: Event) => {
      const src = (ev as CustomEvent)?.detail?.source;
      if (src !== 'menubar') setOpenMenu(null);
    };
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => window.removeEventListener('mb:close-menus', onGlobalClose);
  }, []);

  useEffect(() => {
    setFocusIdx(-1);
    if (!openMenu) return;
    window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'menubar' } }));
    const onDocClick = () => setOpenMenu(null);
    const onKey = (e: KeyboardEvent) => {
      const list = menusRef.current;
      const mIdx = list.findIndex((x) => x.key === openMenu);
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpenMenu(null);
        return;
      }
      if (e.key === 'ArrowRight' && mIdx >= 0) {
        e.preventDefault();
        setOpenMenu(list[(mIdx + 1) % list.length].key);
        return;
      }
      if (e.key === 'ArrowLeft' && mIdx >= 0) {
        e.preventDefault();
        setOpenMenu(list[(mIdx - 1 + list.length) % list.length].key);
        return;
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && mIdx >= 0) {
        e.preventDefault();
        const items = list[mIdx].items;
        const actionable = items.map((it, i) => (it.type === 'sep' ? -1 : i)).filter((i) => i >= 0);
        if (actionable.length === 0) return;
        setFocusIdx((cur) => {
          const pos = actionable.indexOf(cur);
          if (e.key === 'ArrowDown') return actionable[(pos + 1) % actionable.length];
          return actionable[(pos - 1 + actionable.length) % actionable.length];
        });
        return;
      }
      if (e.key === 'Enter' && mIdx >= 0) {
        setFocusIdx((cur) => {
          const item = cur >= 0 ? list[mIdx].items[cur] : null;
          if (item && item.type !== 'sep') {
            e.preventDefault();
            if (item.onClick) item.onClick();
            else if (item.id) {
              setOpenMenu(null);
              onAction(item.id);
            }
          }
          return cur;
        });
      }
    };
    window.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const fire = (actionId: string) => {
    setOpenMenu(null);
    onAction(actionId);
  };

  // Authentic JetBrains (IntelliJ IDEA / PyCharm / WebStorm) Canonical Top-Left Menu Bar Order
  const menus: { key: string; label: string; items: MenuEntry[] }[] = [
    {
      key: 'file',
      label: 'File',
      items: [
        { id: 'new-project', label: 'New Project... (新建项目)', accent: true, icon: <Rocket size={13} color="var(--accent-text)" /> },
        { id: 'new-file', label: 'New File... (新建文件)', shortcut: fmtShortcut('⌘⌥N'), icon: <FilePlus size={13} color="var(--green-bright)" /> },
        { id: 'new-folder', label: 'New Directory... (新建目录/包)', icon: <FolderPlus size={13} color="var(--yellow)" /> },
        { type: 'sep' },
        { id: 'open-folder', label: 'Open... (打开本地工程)', shortcut: fmtShortcut('⌘O'), icon: <FolderOpen size={13} color="var(--yellow)" /> },
        { id: 'git-clone', label: 'Get from Version Control... (Git 克隆)', accent: true, icon: <DownloadCloud size={13} color="var(--accent-text)" /> },
        ...(recentWorkspaces.length > 0
          ? [
              { type: 'sep' as const },
              ...recentWorkspaces.slice(0, 3).map((w) => {
                const base = w.split(/[\\/]/).pop() || w;
                return {
                  label: `Recent: ${base}`,
                  shortcut: w === workspaceRoot ? '当前' : '',
                  onClick: () => {
                    setOpenMenu(null);
                    onOpenRecent(w);
                  },
                };
              }),
            ]
          : []),
        { type: 'sep' },
        { id: 'open-settings', label: 'Settings... (偏好设置)', shortcut: fmtShortcut('Ctrl+Alt+S'), accent: true, icon: <Settings size={13} color="var(--accent-text)" /> },
        { id: 'open-project-structure', label: 'Project Structure... (项目结构)', shortcut: fmtShortcut('⌘;'), icon: <FolderOpen size={13} color="var(--yellow)" /> },
        { id: 'open-migrate', label: 'Manage IDE Settings · 导入配置与插件...', icon: <Layers size={13} color="var(--cyan)" /> },
        { type: 'sep' },
        { id: 'new-scratch-sql', label: 'New Scratch File · SQL' },
        { id: 'new-scratch-http', label: 'New Scratch File · HTTP (.http)' },
        { type: 'sep' },
        { id: 'save-file', label: 'Save All / Save File', shortcut: fmtShortcut('⌘S') },
        { id: 'close-tab', label: 'Close Tab', shortcut: fmtShortcut('⌘W') },
        ...(workspaceRoot ? [{ id: 'close-project', label: 'Close Project (关闭工程)' }] : []),
        { type: 'sep' },
        {
          id: 'check-updates',
          label: updateAvailable ? '发现新版本 · 立即无感更新!' : 'Check for Updates... (检查更新)',
          accent: true,
          badge: updateAvailable ? 'NEW' : undefined,
          icon: <Rocket size={13} color="var(--green-bright)" />,
        },
      ],
    },
    {
      key: 'edit',
      label: 'Edit',
      items: [
        { label: 'Undo (撤销)', shortcut: fmtShortcut('⌘Z'), onClick: () => { setOpenMenu(null); document.execCommand('undo'); } },
        { label: 'Redo (重做)', shortcut: fmtShortcut('⌘⇧Z'), onClick: () => { setOpenMenu(null); document.execCommand('redo'); } },
        { type: 'sep' },
        { label: 'Cut (剪切)', shortcut: fmtShortcut('⌘X'), onClick: () => { setOpenMenu(null); document.execCommand('cut'); } },
        { label: 'Copy (复制)', shortcut: fmtShortcut('⌘C'), onClick: () => { setOpenMenu(null); document.execCommand('copy'); } },
        { label: 'Paste (粘贴)', shortcut: fmtShortcut('⌘V'), onClick: () => { setOpenMenu(null); document.execCommand('paste'); } },
        { label: 'Select All (全选)', shortcut: fmtShortcut('⌘A'), onClick: () => { setOpenMenu(null); document.execCommand('selectAll'); } },
        { type: 'sep' },
        { id: 'global-search', label: 'Find in Files... (全局搜索与替换)', shortcut: fmtShortcut('⌘⇧F') },
        { id: 'format-file', label: 'Reformat Code (格式化代码)', shortcut: fmtShortcut('⌘⌥L') },
        { id: 'optimize-imports', label: 'Optimize Imports (优化导入)', shortcut: fmtShortcut('⌃⌥O') },
        { id: 'compare-clipboard', label: 'Compare with Clipboard (与剪贴板对比)' },
      ],
    },
    {
      key: 'view',
      label: 'View',
      items: [
        { id: 'toggle-project', label: 'Tool Windows · Project (项目树)', shortcut: 'Alt+1' },
        { id: 'toggle-git', label: 'Tool Windows · Commit (Git)', shortcut: fmtShortcut('⌘K') },
        { id: 'toggle-db', label: 'Tool Windows · Database (数据库)' },
        { id: 'toggle-terminal', label: 'Tool Windows · Terminal (终端)', shortcut: fmtShortcut('⌘`') },
        { id: 'toggle-pyconsole', label: 'Tool Windows · Python Console' },
        { id: 'toggle-tests', label: 'Tool Windows · Visual Tests' },
        { type: 'sep' },
        { id: 'open-highlight-settings', label: '代码语义与职能分层着色 (Code Highlighting)...', accent: true, icon: <Palette size={13} color="var(--cyan)" /> },
        {
          id: 'cycle-theme',
          label: `Appearance · Theme (${theme === 'intellij-light' ? 'Light' : theme === 'islands-dark' ? 'Obsidian' : 'Darcula'})`,
        },
        { id: 'toggle-file-preview', label: 'Editor Preview (Code / Split / Preview)', accent: true },
        { id: 'toggle-web-preview', label: 'WebStorm Built-in Browser Preview' },
        { id: 'toggle-split', label: 'Split Editor Right (左右分屏)', shortcut: fmtShortcut('⌘\\') },
        { type: 'sep' },
        { id: 'font-increase', label: 'Increase Font Size (放大字号)' },
        { id: 'font-decrease', label: 'Decrease Font Size (缩小字号)' },
        { id: 'font-reset', label: 'Reset Font Size (恢复 13px)' },
      ],
    },
    {
      key: 'navigate',
      label: 'Navigate',
      items: [
        { id: 'search-everywhere', label: 'Search Everywhere (随处搜索)', shortcut: fmtShortcut('⇧⇧') },
        { id: 'goto-class', label: 'Class... (跳转到类)', shortcut: fmtShortcut('⌘O') },
        { id: 'quick-open-file', label: 'File... (跳转到文件)', shortcut: fmtShortcut('⌘⇧O') },
        { id: 'goto-symbol', label: 'Symbol... (跳转到符号)', shortcut: fmtShortcut('⌘⌥O') },
        { id: 'command-palette', label: 'Find Action... (命令面板)', shortcut: fmtShortcut('⌘⇧A') },
        { id: 'goto-line', label: 'Line / Column... (跳转到行)', shortcut: fmtShortcut('⌘L') },
        { type: 'sep' },
        { id: 'file-structure', label: 'File Structure (文件结构大纲)', shortcut: fmtShortcut('⌘F12') },
        { id: 'recent-files', label: 'Recent Files (最近打开的文件)', shortcut: fmtShortcut('⌘E') },
        { id: 'last-edit-location', label: 'Last Edit Location (上次编辑位置)', shortcut: fmtShortcut('⌘⇧⌫') },
        { id: 'locate-in-tree', label: 'Select in Project View (定位文件)', shortcut: 'Alt+F1' },
      ],
    },
    {
      key: 'code',
      label: 'Code',
      items: [
        { id: 'format-file', label: 'Reformat Code (格式化代码)', shortcut: fmtShortcut('⌘⌥L'), icon: <Code2 size={13} color="var(--accent-text)" /> },
        { id: 'optimize-imports', label: 'Optimize Imports (优化导入)', shortcut: fmtShortcut('⌃⌥O') },
        { type: 'sep' },
        { id: 'open-highlight-settings', label: '代码职能着色与语义高亮配置...', accent: true, icon: <Palette size={13} color="var(--cyan)" /> },
        { id: 'inline-ai-edit', label: 'AI Generate / Edit at Cursor...', shortcut: fmtShortcut('⌘I'), icon: <Sparkles size={13} color="var(--accent-text)" /> },
        { id: 'compare-clipboard', label: 'Compare with Clipboard' },
      ],
    },
    {
      key: 'refactor',
      label: 'Refactor',
      items: [
        { id: 'rename-symbol', label: 'Rename... (跨文件安全重命名)', shortcut: 'Shift+F6' },
        { id: 'optimize-imports', label: 'Optimize Imports (清理未用导入)', shortcut: fmtShortcut('⌃⌥O') },
        { id: 'format-file', label: 'Reformat Code', shortcut: fmtShortcut('⌘⌥L') },
      ],
    },
    {
      key: 'build',
      label: 'Build',
      items: [
        { id: 'build-project', label: 'Build Project (编译当前工程)', shortcut: fmtShortcut('⌘F9'), accent: true, icon: <Zap size={13} color="var(--cyan)" /> },
        { id: 'open-maven-settings', label: 'Maven Home & settings.xml...', icon: <Wrench size={13} color="var(--orange)" /> },
        { id: 'toggle-maven', label: 'Maven / Gradle / Python / npm Panel' },
      ],
    },
    {
      key: 'run',
      label: 'Run',
      items: [
        { id: 'run-selected', label: 'Run Selected Configuration', shortcut: fmtShortcut('⌃R'), accent: true, icon: <Play size={13} color="var(--green-bright)" /> },
        { id: 'edit-run-configs', label: 'Edit Configurations... (运行配置管理)' },
        { id: 'add-run-config', label: 'Add New Configuration...' },
        { type: 'sep' },
        { id: 'toggle-tests', label: 'Run Tests (Pytest / Go / Vitest)' },
        { id: 'toggle-pyconsole', label: 'Python Console & SciView' },
        { id: 'show-ports', label: 'Local Listening Ports (端口诊断)' },
      ],
    },
    {
      key: 'tools',
      label: 'Tools',
      items: [
        { id: 'build-project', label: 'Build Project (编译工程)', shortcut: fmtShortcut('⌘F9'), icon: <Zap size={13} color="var(--cyan)" /> },
        { id: 'edit-run-configs', label: 'Edit Run/Debug Configurations...', icon: <Play size={13} color="var(--green-bright)" /> },
        { id: 'open-maven-settings', label: 'Maven 路径与 settings.xml...', icon: <Settings size={13} color="var(--orange)" /> },
        { type: 'sep' },
        { id: 'open-feature-hub', label: 'All Features & Tools Hub...', accent: true, icon: <Sparkles size={13} color="var(--accent-text)" /> },
        { id: 'open-migrate', label: '一键迁移 IntelliJ / VS Code / Eclipse...' },
        { id: 'open-marketplace', label: 'Plugin Marketplace...' },
        { type: 'sep' },
        { id: 'toggle-pyconsole', label: 'PyCharm Python Console & SciView', accent: true },
        { id: 'toggle-tests', label: 'Visual Test Runner (Pytest / Go / Vitest)' },
        { id: 'toggle-web-preview', label: 'WebStorm Live Browser Preview' },
        { id: 'toggle-compare', label: 'Beyond Compare Suite (目录/文本/Hex)' },
        { id: 'toggle-db', label: 'Database Client & SQL Pro' },
        { id: 'open-http-client', label: 'HTTP Client (.http)' },
        { id: 'open-doctor', label: 'Environment Doctor (环境体检)' },
        { id: 'toggle-terminal', label: 'Embedded Terminal', shortcut: fmtShortcut('⌘`'), icon: <Terminal size={13} /> },
        { id: 'trim-memory', label: 'Trim Memory & GC (<100MB)', icon: <Zap size={13} color="var(--green-bright)" /> },
      ],
    },
    {
      key: 'git',
      label: 'Git',
      items: [
        { id: 'git-clone', label: 'Clone / Pull Project...', accent: true, icon: <DownloadCloud size={13} color="var(--accent-text)" /> },
        { id: 'git-fetch', label: 'Fetch' },
        { id: 'git-pull', label: 'Update Project (Pull)', shortcut: fmtShortcut('⌘T'), icon: <GitBranch size={13} color="var(--cyan)" /> },
        { id: 'toggle-git', label: 'Commit...', shortcut: fmtShortcut('⌘K') },
        { id: 'git-push', label: 'Push...', shortcut: fmtShortcut('⌘⇧K') },
        { type: 'sep' },
        { id: 'vcs-popup', label: 'VCS Operations Popup...', shortcut: 'Alt+`' },
        { id: 'git-new-branch', label: 'New Branch...' },
        { id: 'git-compare-branch', label: 'Compare with Branch...' },
        { id: 'git-merge', label: 'Merge...' },
        { id: 'git-rebase', label: 'Rebase...' },
        { id: 'resolve-conflicts', label: 'Resolve Conflicts...', icon: <GitMerge size={13} color="var(--orange)" /> },
        { type: 'sep' },
        { id: 'git-stash-save', label: 'Stash Changes...' },
        { id: 'toggle-git-stash', label: 'Unstash / Manage Stashes' },
        { id: 'git-patch', label: 'Create / Apply Patch...' },
        { type: 'sep' },
        { id: 'git-current-diff', label: 'Show Diff' },
        { id: 'git-current-history', label: 'Show History' },
        { id: 'git-compare-rev', label: 'Compare with Revision...' },
        { id: 'toggle-git-log', label: 'Git Log & Branches', shortcut: 'Alt+9' },
        { id: 'toggle-blame', label: 'Annotate with Git Blame' },
        { id: 'local-history', label: 'Local History...' },
        { type: 'sep' },
        { id: 'git-remotes', label: 'Manage Remotes...' },
      ],
    },
    {
      key: 'ai',
      label: 'AI',
      items: [
        { id: 'inline-ai-edit', label: 'Inline AI Edit / Generate Code', shortcut: fmtShortcut('⌘I'), accent: true, icon: <Sparkles size={13} color="var(--accent-text)" /> },
        { id: 'toggle-ai', label: 'Toggle AI Hub (Claude / Codex / DeepSeek / 豆包)', shortcut: fmtShortcut('⌘⇧I') },
        { id: 'activate-joycode', label: 'JoyCode Plugin Tool Window (Agent / Plan / Ask)', accent: true },
      ],
    },
    {
      key: 'help',
      label: 'Help',
      items: [
        {
          id: 'check-updates',
          label: updateAvailable ? '⬆ 发现新版本 · 立即一键无感更新!' : 'Check for Updates... (检查更新与无感升级)',
          accent: true,
          badge: updateAvailable ? 'NEW' : undefined,
          icon: <Rocket size={13} color="var(--green-bright)" />,
        },
        { id: 'open-download-portal', label: '官方安装包下载门户 (evergreen-8b.vercel.app/masterbrain)', icon: <DownloadCloud size={13} color="var(--accent-text)" /> },
        { type: 'sep' },
        { id: 'open-keymap-settings', label: 'Keymap Reference (快捷键速查)' },
        { id: 'open-feature-hub', label: 'All Features Matrix Hub', icon: <Sparkles size={13} color="var(--accent-text)" /> },
        { id: 'open-doctor', label: 'Environment Doctor (环境诊断)' },
      ],
    },
  ];

  menusRef.current = menus;

  return (
    <div
      className="ide-menubar"
      data-testid="ide-menubar"
      style={{
        paddingLeft: isMacDesktop ? 76 : 8,
        paddingRight: isWinOverlay ? 142 : 10,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Ultra-HD MASTERBRAIN Brand Mark */}
      <div className="menubar-brand" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 4, flexShrink: 0 }}>
        <BrandLogo size={16} />
        <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '0.1em', color: 'var(--text-primary)' }}>
          MASTERBRAIN
        </span>
      </div>

      {/* Authentic JetBrains Canonical Menu Bar (File..Help) */}
      <div className="menubar-items" role="menubar">
        {menus.map((m) => {
          const isOpen = openMenu === m.key;
          return (
            <div key={m.key} className="menubar-group">
              <button
                type="button"
                role="menuitem"
                data-testid={`menubar-${m.key}`}
                className={`menubar-btn ${isOpen ? 'open' : ''}`}
                style={{ padding: '0 6.5px', fontSize: 11.5 }}
                onClick={() => setOpenMenu(isOpen ? null : m.key)}
                onMouseEnter={() => {
                  if (openMenu && openMenu !== m.key) setOpenMenu(m.key);
                }}
              >
                {m.label}
              </button>

              {isOpen && (
                <div className="menubar-dropdown" role="menu">
                  {m.items.map((item, idx) =>
                    item.type === 'sep' ? (
                      <div key={`sep-${idx}`} className="ctx-sep" />
                    ) : (
                      <button
                        key={item.id || item.label || idx}
                        type="button"
                        role="menuitem"
                        data-testid={item.id ? `menu-action-${item.id}` : undefined}
                        className={`menubar-dropdown-item ${item.accent ? 'accent' : ''} ${focusIdx === idx ? 'kb-focus' : ''}`}
                        onMouseEnter={() => setFocusIdx(idx)}
                        onClick={() => {
                          if (item.onClick) item.onClick();
                          else if (item.id) fire(item.id);
                        }}
                      >
                        <span className="menubar-item-icon">{item.icon || null}</span>
                        <span className="menubar-item-label">{item.label}</span>
                        {item.badge && <span className="pill pill-green" style={{ fontSize: 9, padding: '0 5px', marginLeft: 4 }}>{item.badge}</span>}
                        {item.shortcut && <span className="kbd">{item.shortcut}</span>}
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Draggable Window Titlebar Region */}
      <div className="menubar-drag-region">
        <span className="menubar-window-title">
          {workspaceRoot ? `${workspaceName} — MASTERBRAIN` : 'MASTERBRAIN'}
        </span>
      </div>
    </div>
  );
};
