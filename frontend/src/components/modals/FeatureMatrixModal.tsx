import React, { useMemo, useState } from 'react';
import {
  Bookmark, Columns2, Cpu, Database, DownloadCloud, Eye, FileCode2, FilePlus,
  FolderOpen, FolderPlus, GitBranch, GitCommit, GitCompare, GitMerge, Hammer,
  History, Layers, ListChecks, ListTree, Play, Puzzle, Radio, Rocket, Search,
  Send, Settings, ShieldCheck, Sparkles, StickyNote, Terminal, Upload, Wand2, X, Zap,
} from 'lucide-react';
import { fmtShortcut } from '../../utils/platform';

interface FeatureMatrixModalProps {
  open: boolean;
  onClose: () => void;
  onAction: (actionId: string) => void;
}

interface FeatureEntry {
  id: string;
  title: string;
  subtitle: string;
  shortcut?: string;
  badge?: string;
  icon: React.ReactNode;
}

interface FeatureCategory {
  key: string;
  code: string;
  title: string;
  accentColor: string;
  items: FeatureEntry[];
}

export const FeatureMatrixModal: React.FC<FeatureMatrixModalProps> = ({
  open,
  onClose,
  onAction,
}) => {
  const [query, setQuery] = useState('');
  const [activeCat, setActiveCat] = useState<string>('all');

  const categories: FeatureCategory[] = useMemo(
    () => [
      {
        key: 'project',
        code: '01',
        title: '工程与生态迁移 · WORKSPACE',
        accentColor: 'var(--accent-text)',
        items: [
          { id: 'new-project', title: '新建项目向导 (New Project)', subtitle: 'Java Maven/Gradle · Spring Boot · Python · Go · Web · Rust · C++', badge: 'Wizard', icon: <Rocket size={15} color="var(--accent-text)" /> },
          { id: 'open-folder', title: '打开本地工程 (Open Folder)', subtitle: '自动兼容 .idea · .vscode · Eclipse .project · pom.xml', shortcut: fmtShortcut('⌘O'), icon: <FolderOpen size={15} color="var(--yellow)" /> },
          { id: 'git-clone', title: '从 Git 克隆 / 拉取工程', subtitle: '支持 HTTPS / SSH / Token 克隆与已有目录一键 git pull', badge: 'VCS', icon: <DownloadCloud size={15} color="var(--cyan)" /> },
          { id: 'open-migrate', title: '一键导入现有 IDE 配置与插件', subtitle: '自动扫描本机 IntelliJ / PyCharm / VS Code / Cursor / Eclipse', badge: '1-Click', icon: <Layers size={15} color="var(--green-bright)" /> },
          { id: 'new-file', title: '新建代码文件 (New File)', subtitle: '支持 Java 类/接口、Python 模块、SQL、HTTP 请求模板', shortcut: fmtShortcut('⌘⌥N'), icon: <FilePlus size={15} color="var(--green-bright)" /> },
          { id: 'new-folder', title: '新建目录 / Java 包', subtitle: '支持 a.b.c 或 a/b/c 多级目录一键递归创建', icon: <FolderPlus size={15} color="var(--yellow)" /> },
        ],
      },
      {
        key: 'code',
        code: '02',
        title: '代码导航与重构 · NAVIGATION',
        accentColor: 'var(--green-bright)',
        items: [
          { id: 'search-everywhere', title: '随处搜索 (Search Everywhere)', subtitle: '跨文件极速检索类名、文件名、函数符号与全部操作指令', shortcut: fmtShortcut('⇧⇧'), icon: <Search size={15} color="var(--accent-text)" /> },
          { id: 'global-search', title: '全局文件内容搜索与替换', subtitle: '多核并发正则搜索与跨文件批量预览替换', shortcut: fmtShortcut('⌘⇧F'), icon: <FileCode2 size={15} color="var(--cyan)" /> },
          { id: 'file-structure', title: '当前文件结构大纲 (Structure)', subtitle: '快速浏览与跳转当前源码中的类、结构体、方法与字段', shortcut: fmtShortcut('⌘F12'), icon: <ListTree size={15} color="var(--green-bright)" /> },
          { id: 'recent-files', title: '最近打开的文件与工具面板', subtitle: '键盘秒切最近编辑历史与工作区视图', shortcut: fmtShortcut('⌘E'), icon: <History size={15} color="var(--yellow)" /> },
          { id: 'toggle-split', title: '左右分屏对照编辑 (Split Editor)', subtitle: '双栏同步阅读与对照修改源码文件', shortcut: fmtShortcut('⌘\\'), icon: <Columns2 size={15} color="var(--accent-text)" /> },
          { id: 'new-scratch-sql', title: '新建临时草稿 (Scratch SQL/HTTP)', subtitle: '脱离 Git 仓库的随手 SQL 查询、接口脚本与 JSON 草稿', icon: <StickyNote size={15} color="var(--orange)" /> },
        ],
      },
      {
        key: 'git',
        code: '03',
        title: 'Git 与冲突合并 · VERSION CONTROL',
        accentColor: 'var(--orange)',
        items: [
          { id: 'toggle-git', title: 'Git 变更与提交工作台 (Commit)', subtitle: '文件级 Diff 审查、AI 自动生成提交说明与一键 Commit & Push', shortcut: fmtShortcut('⌘K'), icon: <GitCommit size={15} color="var(--green-bright)" /> },
          { id: 'toggle-git-log', title: 'Git 提交图谱、分支与 Stash', subtitle: '分支拓扑历史、Smart Checkout 无痛切分支与暂存堆栈管理', shortcut: 'Alt+9', icon: <GitBranch size={15} color="var(--accent-text)" /> },
          { id: 'resolve-conflicts', title: '三栏可视化合并冲突解决器', subtitle: 'Ours / 合并结果 / Theirs 三栏对照，支持 AI 智能消解冲突', badge: '3-Way AI', icon: <GitMerge size={15} color="var(--red)" /> },
          { id: 'toggle-blame', title: 'Git Blame 行级溯源注解', subtitle: '点击编辑器任意行号即看单行作者时间，或开启全文件逐行注解', icon: <Eye size={15} color="var(--cyan)" /> },
          { id: 'git-pull', title: '拉取远端更新 (Git Pull)', subtitle: '一键同步远端分支，遇冲突自动引导打开三栏合并器', shortcut: fmtShortcut('⌘T'), icon: <DownloadCloud size={15} color="var(--accent-text)" /> },
          { id: 'git-push', title: '推送本地提交 (Git Push)', subtitle: '安全推送当前分支至远端仓库', shortcut: fmtShortcut('⌘⇧K'), icon: <Upload size={15} color="var(--green-bright)" /> },
        ],
      },
      {
        key: 'build',
        code: '04',
        title: '设置、构建与终端 · BUILD & RUNTIME',
        accentColor: 'var(--yellow)',
        items: [
          { id: 'open-settings', title: '设置中心 (Maven / JDK / Python)', subtitle: '配置 Maven settings.xml、阿里云镜像、本地仓库、JAVA_HOME 与代理', shortcut: fmtShortcut('Ctrl+Alt+S'), badge: 'Settings', icon: <Settings size={15} color="var(--accent-text)" /> },
          { id: 'edit-run-configs', title: '运行与调试配置管理 (Run Configs)', subtitle: '可视化新建、复制与管理 Maven / Python / Go / Node / Shell 启动项', icon: <Play size={15} color="var(--green-bright)" /> },
          { id: 'toggle-maven', title: 'Maven / Gradle / Python 构建面板', subtitle: '生命周期一键执行、-DskipTests 切换与 .venv 解释器选择', icon: <Hammer size={15} color="var(--orange)" /> },
          { id: 'toggle-terminal', title: '内置多标签伪终端 (Terminal)', subtitle: '原生 Win32 ConPTY / Unix PTY 交互式命令行，支持多会话与一键关闭', shortcut: fmtShortcut('⌘`'), icon: <Terminal size={15} color="var(--green-bright)" /> },
          { id: 'show-ports', title: '本机监听端口管理 (Local Ports)', subtitle: '实时扫描占用端口的 PID 与进程名，一键释放被占开发端口', icon: <Radio size={15} color="var(--cyan)" /> },
          { id: 'trim-memory', title: '一键内存裁剪与 GC 回收', subtitle: '立即触发 Go 内核与渲染引擎双端垃圾回收，保持 <100MB 极致轻量', badge: '<100MB', icon: <Cpu size={15} color="var(--green-bright)" /> },
        ],
      },
      {
        key: 'data',
        code: '05',
        title: '实时预览、数据库与对比 · PREVIEW, DATA & COMPARE',
        accentColor: 'var(--cyan)',
        items: [
          { id: 'toggle-web-preview', title: 'WebStorm 内置网页与响应式预览', subtitle: '支持 HTML/CSS/JS/SVG/React 实时零保存热预览、移动端视口仿真与 DevServer 直连', badge: 'WebStorm', icon: <Eye size={15} color="var(--accent-text)" /> },
          { id: 'toggle-file-preview', title: 'Markdown / Mermaid / OpenAPI 预览', subtitle: '支持 GFM 表格、可点击任务清单、Mermaid 流程图、CSV 表格与 Swagger 接口预览', badge: 'MD + API', icon: <FileCode2 size={15} color="var(--green-bright)" /> },
          { id: 'toggle-db', title: '内置数据库客户端 (MySQL 首位)', subtitle: '纯 Go 直连 MySQL / PostgreSQL / SQLite，支持粘贴 JDBC/DSN 连接串', badge: 'DataGrip', icon: <Database size={15} color="var(--orange)" /> },
          { id: 'db-autodiscover', title: '自动扫描工程数据库配置', subtitle: '从 application.yml / .env / settings.py 自动提取数据源连接', icon: <Zap size={15} color="var(--yellow)" /> },
          { id: 'toggle-compare', title: 'Beyond Compare 全功能对比套件', subtitle: '文件夹递归同步对比、双栏文本逐块合并、二进制 Hex 十六进制对比', badge: 'BC Suite', icon: <GitCompare size={15} color="var(--cyan)" /> },
        ],
      },
      {
        key: 'ai',
        code: '06',
        title: 'AI 智脑与插件市场 · AI & PLUGINS',
        accentColor: 'var(--green-bright)',
        items: [
          { id: 'toggle-ai', title: 'AI 原生编程工作台 (AI Studio)', subtitle: '直连 Claude/Codex/Antigravity CLI + DeepSeek/豆包/MiniMax 实时拉取模型', shortcut: fmtShortcut('⌘⇧I'), badge: 'Live Pull', icon: <Sparkles size={15} color="var(--accent-text)" /> },
          { id: 'inline-ai-edit', title: '编辑器光标处 AI 内联改代码', subtitle: '在当前光标或选区流式生成红绿 Diff 预览，一键采纳或丢弃', shortcut: fmtShortcut('⌘I'), icon: <Wand2 size={15} color="var(--green-bright)" /> },
          { id: 'open-marketplace', title: '插件市场与离线包安装', subtitle: '在线搜索 Open VSX / JetBrains 插件，或导入 .vsix / .jar / .epf', icon: <Puzzle size={15} color="var(--accent-text)" /> },
          { id: 'open-http-client', title: '内置 .http / REST 接口调试器', subtitle: '兼容 IntelliJ .http 语法，直接在编辑器内发送请求查看响应', icon: <Send size={15} color="var(--cyan)" /> },
          { id: 'open-doctor', title: '开发环境全方位体检 (Doctor)', subtitle: '一键检测本机 JDK、Maven、Python、Git、Node、Go 与 AI CLI 状态', icon: <ShieldCheck size={15} color="var(--green-bright)" /> },
          { id: 'check-updates', title: '无感热更新中心 (Auto-Update)', subtitle: '每小时比对版本号+构建时间，覆盖升级 100% 保留配置与已打开工程状态', badge: 'Seamless', icon: <Rocket size={15} color="var(--green-bright)" /> },
          { id: 'open-download-portal', title: '官方安装包下载门户 (Portal)', subtitle: '打开 evergreen-8b.vercel.app/masterbrain 获取 macOS / Windows 安装包', icon: <DownloadCloud size={15} color="var(--accent-text)" /> },
        ],
      },
    ],
    []
  );

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const filteredCategories = categories
    .filter((c) => activeCat === 'all' || c.key === activeCat)
    .map((c) => ({
      ...c,
      items: c.items.filter(
        (it) =>
          !q ||
          it.title.toLowerCase().includes(q) ||
          it.subtitle.toLowerCase().includes(q) ||
          it.id.toLowerCase().includes(q)
      ),
    }))
    .filter((c) => c.items.length > 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box cyber-hud-frame"
        data-testid="feature-matrix-modal"
        style={{ width: 920, maxWidth: '94vw', maxHeight: '84vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '13px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            background: 'var(--bg-panel-alt)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="cyber-tag">HUB // 30+ MODULES</span>
            <span style={{ fontWeight: 700, fontSize: 13.5, letterSpacing: '0.02em' }}>
              MASTERBRAIN 全景功能矩阵 (Command &amp; Feature Hub)
            </span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose} title="Close (Esc)">
            <X size={14} />
          </button>
        </div>

        {/* Search + Category Filter Strip */}
        <div
          style={{
            padding: '10px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 9,
            background: 'var(--bg-panel)',
          }}
        >
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Search size={13.5} color="var(--accent-text)" style={{ position: 'absolute', left: 11 }} />
            <input
              autoFocus
              className="input"
              style={{ width: '100%', height: 33, paddingLeft: 32, fontSize: 12.5 }}
              placeholder="输入关键字快速定位功能（例如：Maven、Blame、MySQL、新建项目、Beyond Compare、豆包、端口...）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') onClose();
                if (e.key === 'Enter' && filteredCategories[0]?.items[0]) {
                  const first = filteredCategories[0].items[0];
                  onClose();
                  onAction(first.id);
                }
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {[
              { key: 'all', label: '全部模块 (All)' },
              { key: 'project', label: '01 工程与迁移' },
              { key: 'code', label: '02 导航与重构' },
              { key: 'git', label: '03 Git 与合并' },
              { key: 'build', label: '04 设置/构建/终端' },
              { key: 'data', label: '05 数据库/对比' },
              { key: 'ai', label: '06 AI 智脑/插件' },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={`cyber-filter-chip ${activeCat === tab.key ? 'active' : ''}`}
                onClick={() => setActiveCat(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Categorized Feature Grid */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 18 }}>
          {filteredCategories.map((cat) => (
            <div key={cat.key}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  marginBottom: 8,
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  color: 'var(--text-secondary)',
                  fontFamily: 'var(--font-mono)',
                }}
              >
                <span style={{ color: cat.accentColor }}>[{cat.code}]</span>
                <span>{cat.title}</span>
                <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(272px, 1fr))',
                  gap: 8,
                }}
              >
                {cat.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="cyber-feature-card"
                    onClick={() => {
                      onClose();
                      onAction(item.id);
                    }}
                  >
                    <div className="cyber-feature-icon">{item.icon}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'space-between' }}>
                        <span style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.title}
                        </span>
                        {item.shortcut ? (
                          <span className="kbd">{item.shortcut}</span>
                        ) : item.badge ? (
                          <span className="cyber-mini-badge">{item.badge}</span>
                        ) : null}
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--text-secondary)',
                          marginTop: 3,
                          lineHeight: 1.4,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {item.subtitle}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ))}

          {filteredCategories.length === 0 && (
            <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
              未找到匹配「{query}」的功能模块，请尝试其他关键字。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default FeatureMatrixModal;
