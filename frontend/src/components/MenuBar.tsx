import React, { useEffect, useState } from 'react';
import {
  DownloadCloud, FilePlus, FolderOpen, FolderPlus, GitBranch,
  GitMerge, Layers, Play, Rocket, Settings, Sparkles, Terminal, Zap,
} from 'lucide-react';
import { fmtShortcut } from '../utils/platform';
import { BrandLogo } from './BrandLogo';

export interface MenuBarProps {
  workspaceName: string;
  workspaceRoot: string;
  recentWorkspaces: string[];
  theme: string;
  onAction: (actionId: string) => void;
  onOpenRecent: (folderPath: string) => void;
}

interface MenuEntry {
  type?: 'item' | 'sep';
  id?: string;
  label?: string;
  shortcut?: string;
  accent?: boolean;
  icon?: React.ReactNode;
  onClick?: () => void;
}

export const MenuBar: React.FC<MenuBarProps> = ({
  workspaceName,
  workspaceRoot,
  recentWorkspaces,
  theme,
  onAction,
  onOpenRecent,
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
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
    if (!openMenu) return;
    window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'menubar' } }));
    const onDocClick = () => setOpenMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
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

  const menus: { key: string; label: string; items: MenuEntry[] }[] = [
    {
      key: 'file',
      label: 'File',
      items: [
        {
          id: 'new-project',
          label: '新建项目 (New Project...)',
          accent: true,
          icon: <Rocket size={13} color="var(--accent-text)" />,
        },
        {
          id: 'new-file',
          label: '新建文件 (New File...)',
          shortcut: fmtShortcut('⌘⌥N'),
          icon: <FilePlus size={13} color="var(--green-bright)" />,
        },
        {
          id: 'new-folder',
          label: '新建目录 / 包 (New Directory...)',
          icon: <FolderPlus size={13} color="var(--yellow)" />,
        },
        { type: 'sep' },
        {
          id: 'open-folder',
          label: '打开本地工程 (Open Project Folder...)',
          shortcut: fmtShortcut('⌘O'),
          icon: <FolderOpen size={13} color="var(--yellow)" />,
        },
        {
          id: 'git-clone',
          label: '从 Git 克隆 / 拉取工程 (Get from Version Control...)',
          accent: true,
          icon: <DownloadCloud size={13} color="var(--accent-text)" />,
        },
        ...(recentWorkspaces.length > 0
          ? [
              { type: 'sep' as const },
              ...recentWorkspaces.slice(0, 3).map((w) => {
                const base = w.split(/[\\/]/).pop() || w;
                return {
                  label: `最近工程: ${base}`,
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
        {
          id: 'open-settings',
          label: 'Settings... (偏好设置)',
          shortcut: fmtShortcut('Ctrl+Alt+S'),
          accent: true,
          icon: <Settings size={13} color="var(--accent-text)" />,
        },
        {
          id: 'open-project-structure',
          label: 'Project Structure... (项目结构与 SDK)',
          shortcut: fmtShortcut('⌘;'),
          icon: <FolderOpen size={13} color="var(--yellow)" />,
        },
        {
          id: 'open-migrate',
          label: 'Manage IDE Settings · 导入配置与插件...',
          icon: <Layers size={13} color="var(--cyan)" />,
        },
        { type: 'sep' },
        { id: 'new-scratch-sql', label: '新建临时草稿 (New Scratch File · SQL)' },
        { id: 'new-scratch-http', label: '新建 HTTP 接口请求草稿 (.http)' },
        { type: 'sep' },
        { id: 'save-file', label: '保存当前文件 (Save File)', shortcut: fmtShortcut('⌘S') },
        { id: 'close-tab', label: '关闭当前标签页 (Close Tab)', shortcut: fmtShortcut('⌘W') },
        ...(workspaceRoot
          ? [{ id: 'close-project', label: '关闭当前工程 (Close Project · 返回欢迎页)' }]
          : []),
        { type: 'sep' },
        {
          id: 'check-updates',
          label: '检查更新与无感升级 (Check for Updates...)',
          accent: true,
          icon: <Rocket size={13} color="var(--green-bright)" />,
        },
      ],
    },
    {
      key: 'edit',
      label: 'Edit',
      items: [
        {
          label: '撤销 (Undo)',
          shortcut: fmtShortcut('⌘Z'),
          onClick: () => { setOpenMenu(null); document.execCommand('undo'); },
        },
        {
          label: '重做 (Redo)',
          shortcut: fmtShortcut('⌘⇧Z'),
          onClick: () => { setOpenMenu(null); document.execCommand('redo'); },
        },
        { type: 'sep' },
        { id: 'global-search', label: '全局搜索与替换 (Find & Replace in Files...)', shortcut: fmtShortcut('⌘⇧F') },
        { id: 'format-file', label: '格式化代码 (Reformat Code)', shortcut: fmtShortcut('⌘⌥L') },
        { id: 'optimize-imports', label: '优化导入 (Optimize Imports)', shortcut: fmtShortcut('⌃⌥O') },
        { id: 'compare-clipboard', label: '与剪贴板对比 (Compare with Clipboard)' },
      ],
    },
    {
      key: 'navigate',
      label: 'Navigate',
      items: [
        { id: 'search-everywhere', label: '随处搜索 (Search Everywhere)', shortcut: fmtShortcut('⇧⇧') },
        { id: 'goto-class', label: '跳转到类 (Go to Class...)', shortcut: fmtShortcut('⌘O') },
        { id: 'quick-open-file', label: '跳转到文件 (Go to File...)', shortcut: fmtShortcut('⌘⇧O') },
        { id: 'goto-symbol', label: '跳转到符号 (Go to Symbol...)', shortcut: fmtShortcut('⌘⌥O') },
        { id: 'command-palette', label: '查找操作 / 命令面板 (Find Action...)', shortcut: fmtShortcut('⌘⇧A') },
        { id: 'goto-line', label: '跳转到指定行 (Go to Line...)', shortcut: fmtShortcut('⌘L') },
        { type: 'sep' },
        { id: 'file-structure', label: '文件结构大纲 (File Structure Popup)', shortcut: fmtShortcut('⌘F12') },
        { id: 'recent-files', label: '最近打开的文件 (Recent Files)', shortcut: fmtShortcut('⌘E') },
        { id: 'last-edit-location', label: '上次编辑位置 (Last Edit Location)', shortcut: fmtShortcut('⌘⇧⌫') },
        { id: 'locate-in-tree', label: '在目录树定位当前文件 (Select in Tree)', shortcut: 'Alt+F1' },
      ],
    },
    {
      key: 'git',
      label: 'Git',
      items: [
        {
          id: 'git-clone',
          label: '从 Git 克隆 / 拉取工程 (Clone / Pull Project...)',
          accent: true,
          icon: <DownloadCloud size={13} color="var(--accent-text)" />,
        },
        { id: 'git-fetch', label: '获取远端变更 (Fetch)' },
        {
          id: 'git-pull',
          label: '拉取远程更新 (Update Project / Git Pull)',
          shortcut: fmtShortcut('⌘T'),
          icon: <GitBranch size={13} color="var(--cyan)" />,
        },
        { id: 'toggle-git', label: '提交本地改动 (Commit...)', shortcut: fmtShortcut('⌘K') },
        { id: 'git-push', label: '推送到远端 (Push...)', shortcut: fmtShortcut('⌘⇧K') },
        { type: 'sep' },
        { id: 'vcs-popup', label: 'VCS 快捷操作面板 (VCS Operations Popup...)', shortcut: 'Alt+`' },
        { id: 'git-new-branch', label: '新建分支 (New Branch...)' },
        { id: 'git-compare-branch', label: '分支对比 (Compare with Branch...)' },
        { id: 'git-merge', label: '合并分支 (Merge...)' },
        { id: 'git-rebase', label: '变基分支 (Rebase...)' },
        {
          id: 'resolve-conflicts',
          label: '三路合并冲突解决器 (Resolve Conflicts...)',
          icon: <GitMerge size={13} color="var(--orange)" />,
        },
        { type: 'sep' },
        { id: 'git-stash-save', label: '暂存当前改动 (Stash Changes...)' },
        { id: 'toggle-git-stash', label: 'Git Stash 暂存区管理' },
        { id: 'git-patch', label: '创建 / 应用补丁 (Create / Apply Patch...)' },
        { type: 'sep' },
        { id: 'git-current-diff', label: '当前文件差异 (Show Diff)' },
        { id: 'git-current-history', label: '当前文件历史 (Show History)' },
        { id: 'git-compare-rev', label: '与历史版本对比 (Compare with Revision...)' },
        { id: 'toggle-git-log', label: 'Git 提交图谱与分支管理 (Log & Branches)', shortcut: 'Alt+9' },
        { id: 'toggle-blame', label: '切换全文件 Git Blame 行注解 (Annotate)' },
        { id: 'local-history', label: '本地历史快照 (Local History...)' },
        { type: 'sep' },
        { id: 'git-remotes', label: '管理远端仓库 (Manage Remotes...)' },
      ],
    },
    {
      key: 'tools',
      label: 'Tools',
      items: [
        {
          id: 'build-project',
          label: '编译 / 识别当前工程 (Build Project)',
          shortcut: fmtShortcut('⌘F9'),
          accent: true,
          icon: <Zap size={13} color="var(--cyan)" />,
        },
        {
          id: 'edit-run-configs',
          label: '运行与调试配置管理 (Edit Run/Debug Configurations...)',
          accent: true,
          icon: <Play size={13} color="var(--green-bright)" />,
        },
        {
          id: 'open-maven-settings',
          label: 'Maven 路径与 settings.xml 配置...',
          icon: <Settings size={13} color="var(--orange)" />,
        },
        { type: 'sep' },
        {
          id: 'open-feature-hub',
          label: '全景功能矩阵 (All Features & Tools Hub...)',
          accent: true,
          icon: <Sparkles size={13} color="var(--accent-text)" />,
        },
        { id: 'open-migrate', label: '一键迁移 IntelliJ / VS Code / Eclipse 配置与插件...' },
        { id: 'open-marketplace', label: '插件市场 (JetBrains & Open VSX Marketplace)...' },
        { type: 'sep' },
        { id: 'toggle-pyconsole', label: 'PyCharm Python Console & SciView 变量探索器', accent: true },
        { id: 'toggle-tests', label: '可视化单元测试运行器 (Pytest / Go / Vitest / JUnit)' },
        { id: 'toggle-web-preview', label: 'WebStorm 内置浏览器与实时网页预览 (Live Browser Preview)' },
        { id: 'toggle-file-preview', label: '切换当前文件分屏 / 纯预览 (Markdown / HTML / SVG / CSV)' },
        { id: 'toggle-compare', label: 'Beyond Compare 目录 / 文本 / 十六进制对比' },
        { id: 'toggle-db', label: 'Database 数据库客户端与 SQL 控制台 (MySQL / PG / SQLite)' },
        { id: 'toggle-maven', label: 'Maven / Gradle / Python / npm 工具面板' },
        { id: 'show-ports', label: '本机监听端口诊断与释放 (Local Listening Ports)' },
        { id: 'open-doctor', label: '环境体检与多 IDE 生态兼容中心 (Doctor)' },
        {
          id: 'toggle-terminal',
          label: '内置终端 (Embedded Terminal)',
          shortcut: fmtShortcut('⌘`'),
          icon: <Terminal size={13} />,
        },
        {
          id: 'trim-memory',
          label: '立即释放空闲内存与缓存 (Trim Memory & GC)',
          icon: <Zap size={13} color="var(--green-bright)" />,
        },
      ],
    },
    {
      key: 'ai',
      label: 'AI',
      items: [
        {
          id: 'inline-ai-edit',
          label: '编辑器内联可视化改写 / 生成代码 (Inline AI Edit)',
          shortcut: fmtShortcut('⌘I'),
          accent: true,
          icon: <Sparkles size={13} color="var(--accent-text)" />,
        },
        {
          id: 'toggle-ai',
          label: '打开 / 收起右侧 AI Hub (DeepSeek / 豆包 / MiniMax / Claude / Codex)',
          shortcut: fmtShortcut('⌘⇧I'),
        },
        {
          id: 'activate-joycode',
          label: '打开 JoyCode 独立插件工作台 (Agent / Plan / Ask · JCEF)',
          accent: true,
        },
      ],
    },
    {
      key: 'view',
      label: 'View',
      items: [
        {
          id: 'open-feature-hub',
          label: '打开全景功能矩阵 (Command & Feature Hub)',
          accent: true,
        },
        {
          id: 'toggle-file-preview',
          label: '切换 Markdown / WebStorm 实时预览视图 (Code / Split / Preview)',
          accent: true,
        },
        {
          id: 'toggle-web-preview',
          label: '打开 WebStorm 内置浏览器预览台 (Built-in Browser)',
        },
        {
          id: 'cycle-theme',
          label: `切换外观主题 (当前: ${theme === 'intellij-light' ? '极昼实验室 Polar Light' : theme === 'islands-dark' ? '战术黑曜石 Onyx' : '赛博极简碳黑 Cyber Carbon'})`,
        },
        { id: 'toggle-split', label: '左右分屏编辑器 (Split Editor Right)', shortcut: fmtShortcut('⌘\\') },
        { id: 'toggle-project', label: '显示 / 隐藏左侧项目树 (Project)', shortcut: 'Alt+1' },
        { type: 'sep' },
        { id: 'font-increase', label: '放大编辑器字号 (Increase Font Size)' },
        { id: 'font-decrease', label: '缩小编辑器字号 (Decrease Font Size)' },
        { id: 'font-reset', label: '恢复默认字号 (Reset Font Size · 13px)' },
      ],
    },
    {
      key: 'help',
      label: 'Help',
      items: [
        {
          id: 'check-updates',
          label: '检查更新与一键无感升级 (版本 + 构建时间戳双校验)...',
          accent: true,
          icon: <Rocket size={13} color="var(--green-bright)" />,
        },
        {
          id: 'open-download-portal',
          label: '官方安装包下载门户 (evergreen-8b.vercel.app/masterbrain)',
          icon: <DownloadCloud size={13} color="var(--accent-text)" />,
        },
        { type: 'sep' },
        {
          id: 'open-feature-hub',
          label: 'MASTERBRAIN 全景功能矩阵 (All 30+ Modules)',
          icon: <Sparkles size={13} color="var(--accent-text)" />,
        },
        {
          id: 'open-doctor',
          label: '开发环境体检与生态诊断 (Environment Doctor)',
        },
      ],
    },
  ];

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
      {/* Ultra-HD MASTERBRAIN Cyber-Minimalist Brand Mark */}
      <div className="menubar-brand" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 5 }}>
        <BrandLogo size={17} />
        <span style={{ fontSize: 10.8, fontWeight: 800, letterSpacing: '0.11em', color: 'var(--text-primary)' }}>
          MASTERBRAIN
        </span>
      </div>

      {/* Interactive Menu Triggers */}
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
                        className={`menubar-dropdown-item ${item.accent ? 'accent' : ''}`}
                        onClick={() => {
                          if (item.onClick) item.onClick();
                          else if (item.id) fire(item.id);
                        }}
                      >
                        <span className="menubar-item-icon">{item.icon || null}</span>
                        <span className="menubar-item-label">{item.label}</span>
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
