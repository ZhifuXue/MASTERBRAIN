<div align="center">

<img src="frontend/public/favicon.svg" width="108" height="108" alt="MASTERBRAIN Logo" />

# MASTERBRAIN

### 下一代超级轻量化（<100MB）· 100% 永久免费开源（MIT）· AI 原生全栈 IDE
**Next-Generation Ultra-Lightweight (<100MB), 100% Free & Open-Source (MIT) AI-Native Polyglot IDE**

[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](./LICENSE)
[![Memory: <100MB](https://img.shields.io/badge/Memory-<100MB%20Private%20RAM-22c55e.svg)](#ultra-lightweight-architecture)
[![Core: Pure Go](https://img.shields.io/badge/Native%20Core-Pure%20Go%20(CGO__ENABLED%3D0)-00ADD8.svg)](#architecture)
[![Ecosystem: IntelliJ · PyCharm · VS Code · Eclipse](https://img.shields.io/badge/Compatible-IntelliJ%20%7C%20PyCharm%20%7C%20VS%20Code%20%7C%20Eclipse-818cf8.svg)](#ecosystem-compatibility)
[![Platform: macOS · Windows · Linux](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-f59e0b.svg)](#quick-start--installation)

**告别动辄 3GB–8GB 内存占用的笨重传统 IDE，零订阅费、零云端绑定、毫秒级冷启动。**  
完整复刻并融合 **IntelliJ IDEA + PyCharm + DataGrip + Beyond Compare + AI 原生可视化编程** 核心生产力，一键无缝迁移你现有的全部插件、快捷键、主题与工程配置。

</div>

---

## ✨ 为什么选择 MASTERBRAIN？ (Why MASTERBRAIN?)

传统重型 IDE（如 JetBrains 全家桶）在开启大型微服务或多项目时动辄吞噬 **3GB ~ 8GB 内存**，索引卡顿、风扇狂转、商业订阅昂贵；而纯文本编辑器又缺乏企业级 **Git 三路冲突合并、Maven/Python 构建集成、DataGrip 级数据库客户端与 Beyond Compare 级文件/目录/十六进制对比**。

**MASTERBRAIN** 用 **Pure-Go 零 CGO 原生高并发内核（常驻仅 ~8–18 MB）+ 按需懒加载渲染引擎** 彻底重构了 AI 时代的本地编译器：

| 核心维度 | 传统重型商业 IDE | 普通轻量编辑器 | **MASTERBRAIN (v2.0)** |
| :--- | :--- | :--- | :--- |
| **开源协议与费用** | 商业付费订阅 / 闭源 | 部分开源 | **100% 永久免费 · MIT 开源协议（可自由商用/魔改）** |
| **冷启动速度** | 8 ~ 35 秒（漫长 Indexing） | 1 ~ 3 秒 | **< 0.5 秒瞬时启动（Go 多核并发符号引擎）** |
| **私有内存占用** | 2,500 MB ~ 8,000 MB | 350 MB ~ 900 MB | **桌面完整版 < 100 MB · UltraLite 模式 ~18 MB** |
| **AI 时代原生编程** | 需额外付费插件 | 单一厂商绑定 | **内置 AI Hub：直连 Claude / Codex / Antigravity CLI + DeepSeek / 豆包 / MiniMax / 通义千问 / Kimi / GLM / Ollama** |
| **数据库客户端 (DB)** | 需单独购买 DataGrip | 简陋插件 | **原生内置 MySQL / PostgreSQL / SQLite 驱动，粘贴 JDBC/DSN 连接串即连，支持表结构补全与一键生成实体类** |
| **Beyond Compare** | 需单独购买外部软件 | 仅单文件对比 | **内置文件夹同步对比、双栏文本逐块合并、二进制 Hex 十六进制字节级对比** |
| **多 IDE 生态兼容** | 仅兼容自身格式 | 仅兼容 `.vscode` | **原生兼容 `.idea` + `.vscode` + Eclipse `.project`，支持一键导入本地现有 IDE 全部配置与插件** |

---

## 🚀 核心功能全景 (Flagship Features)

### 1. 🧠 AI 原生可视化写代码与改代码 (Visual AI Coding Hub)
- **全球与国产大模型开箱即连**：
  - **本机已登录 AI CLI 直连**：零配置自动探测本机 `claude` (Claude Code)、`codex` (OpenAI Codex)、`agy` (Antigravity CLI) 会话。
  - **云端与国产旗舰模型全覆盖**：内置 **DeepSeek (V3 / R1)**、**字节豆包 (火山方舟 Ark)**、**MiniMax**、**阿里通义千问 (Qwen)**、**月之暗面 Kimi**、**智谱 GLM**、**硅基流动 SiliconFlow**、**OpenRouter** 以及本机离线 **Ollama**。
  - **远端模型库实时拉取 (`/models`)**：切换服务商或填入 API Key 后自动从服务端实时拉取全量最新可用模型列表，并支持手动输入任意 Endpoint ID。
- **双模式可视化代码审查与检查点回滚**：
  - **`⌘I` / `Ctrl+I` 编辑器光标处内联改写**：在代码任意行或选区呼出悬浮指令条，实时流式生成红绿 Diff 预览，一键采纳或丢弃。
  - **多文件变更计划卡片 (Visual Edit Plan)**：自动解析 AI 新建与修改的多个文件，支持逐块（Hunk-by-Hunk）红绿对比审查与 **一键 Checkpoint 秒级回滚**。

### 2. ☕ 完美契合 IntelliJ IDEA & PyCharm 肌肉记忆
- **新建项目向导 (`File → New Project...`)**：内置 **Java (Maven / Gradle / Native)**、**Spring Boot 3.4（可视化勾选 Web / MyBatis / JPA / MySQL / Lombok 等 Starter 依赖）**、**Python（Pure Python / FastAPI / Flask + 自动创建 `.venv` 虚拟环境）**、**Go (`go.mod`)**、**React 19 / Vue 3 / Node+TS**、**Rust (Cargo)**、**C/C++ (CMake)** 全套工程脚手架。
- **树形设置中心 (`File → Settings...` / `Ctrl+Alt+S`)**：1:1 还原 IntelliJ 可搜索左侧分类树，直接配置 **Maven 主目录、`settings.xml` 路径（支持一键生成默认或阿里云镜像配置并在编辑器打开）、本地 `.m2/repository` 仓库路径**、`JAVA_HOME`、Python 解释器、Git 路径与 HTTP 代理。
- **右上角运行配置管理器 (`Run/Debug Configurations`)**：自动识别 Maven 生命周期、Python 脚本、Pytest、`.vscode/launch.json` 与 Eclipse `.launch`，支持可视化新建、复制、编辑环境变量并流式输出带可点击堆栈跳转的控制台日志。
- **代码导航与重构**：`Double Shift` 随处搜索（类/文件/符号/命令）、`Cmd/Ctrl+Click` 跳转定义或查找引用、`Alt+F7` 全局引用分析、`Shift+F6` 跨文件安全重命名预览、实时语法诊断与本地无限历史快照（`Local History`）。

### 3. 🌿 企业级 Git 工作流与行号点击即现 Git Blame
- **`File → Get from Version Control...`**：输入 HTTPS / SSH / 本地地址（支持分支、浅克隆与 Token 认证）直接克隆或一键 `git pull` 打开工程。
- **点击任意行号即看 Git Blame**：无需开启满屏注解，鼠标左键点击编辑器左侧任意行号，即刻弹出该行 **修改人、邮箱、精确到秒的提交时间、Commit 说明**，并可一键打开该次提交的完整 Diff！
- **人性化分支与三路冲突解决器**：支持脏工作区 **Smart Checkout（自动 Stash → 切分支 → 自动恢复）**、跨分支提交与文件差异对比、可视化 Stash 管理，以及支持 **AI 智能合并** 的 **左/中/右三栏 Git Merge 冲突解决器**。

### 4. 🗄️ DataGrip 级内置数据库客户端（零外部依赖）
- **纯 Go 原生内置驱动**：开箱直连 **MySQL / MariaDB（默认首位）**、**PostgreSQL** 与 **SQLite 3**，无需下载任何 JDBC 驱动包！
- **粘贴连接串一键识别**：支持直接粘贴 `jdbc:mysql://...`、`mysql://...`、Go DSN `user:pass@tcp(host:port)/db` 或 `mysql -h ... -u ... -p...` 命令行自动填充全部连接字段。
- **代码与 DB 深度融合**：内置带实时表名/字段自动补全的 SQL 控制台、双击单元格直接修改数据、安全 SQL 拦截、`EXPLAIN` 执行计划、AI 自然语言生成 SQL，以及**从任意数据库表一键生成 Java JPA/Record、Python SQLAlchemy/Pydantic、Go Struct、TypeScript 代码**。

### 5. 🔍 Beyond Compare 级全功能对比套件
- **文件夹同步对比 (Folder Compare & Sync)**：递归对比左右两个目录的新增、缺失、体积与内容差异，支持一键左→右或右→左同步复制。
- **双栏文本对比与剪贴板对比**：支持忽略空白字符、行内字符级高亮与实时编辑合并。
- **二进制十六进制对比 (Binary / Hex Diff)**：字节级双栏偏移量与 ASCII 差异高亮，轻松排查编译产物与二进制协议文件。

### 6. 🔄 一键无缝迁移现有 IDE 全部生态
- 自动扫描本机已安装的 **IntelliJ IDEA、PyCharm、GoLand、WebStorm、DataGrip、VS Code、Cursor、Windsurf、Eclipse**，一键导入主题（`.icls` / `.theme.json`）、快捷键、字体字号、代码模板（Live Templates / Snippets）、数据库连接与已安装插件（支持直接安装 `.vsix` / `.jar` / `settings.zip` / `.epf` 及在线搜索 Open VSX 与 JetBrains Marketplace）。

---

## ⚡ 超轻量级架构揭秘 (<100MB Architecture)

```
┌─────────────────────────────────────────────────────────────────────────┐
│                     MASTERBRAIN Desktop / UltraLite                     │
│  • 深色原生无白边沉浸式顶栏 + 按需懒加载代码分包 (首屏 JS < 300 KB)      │
│  • Monaco / XTerm / Beyond Compare / Database 仅在打开对应标签页时加载   │
│  • 单渲染进程 + In-Process GPU + 状态栏一键 GC 内存裁剪                  │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ Local Loopback HTTP / WebSocket + Token
┌───────────────────────────────────▼─────────────────────────────────────┐
│               MASTERBRAIN Native Core (Pure Go, CGO_ENABLED=0)          │
│  • 常驻活跃内存仅 ~8–18 MB (48 MiB 软内存上限 + GC 50% 积极回收)         │
│  • 多核并发符号索引 / 全局正则搜索引擎                                   │
│  • Git 引擎 + 三路冲突解析 + Win32 原生 ConPTY / Unix PTY 终端           │
│  • 纯 Go MySQL / PostgreSQL / SQLite 数据库驱动 + AI SSE 流式网关       │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 📦 快速安装与源码构建 (Quick Start & Installation)

### 方式一：下载开箱即用安装包
- **Windows 10 / 11 (x64)**：
  - 安装版：运行 `MASTERBRAIN-Setup-2.0.0-win-x64.exe`（自动创建桌面与开始菜单快捷方式）。
  - 免安装便携版：解压 `MASTERBRAIN-2.0.0-win-x64.zip`，双击 `MASTERBRAIN.exe` 即可运行（或运行 `MASTERBRAIN-UltraLite.cmd` 开启 ~18MB 极致轻量模式）。
- **macOS (Apple Silicon M1/M2/M3/M4 & Intel)**：
  - 将 `Install-macOS.command` 与对应架构的 `MASTERBRAIN-2.0.0-mac-arm64.zip`（或 `mac-x64.zip`）放在同一目录，双击 `Install-macOS.command` 即可自动解压安装至 `/Applications/MASTERBRAIN.app` 并完成本地签名。

### 方式二：从源码本地运行与全平台打包
环境要求：**Go 1.22+** 与 **Node.js 20+**（零 CGO 依赖，无需 C/C++ 编译器）。

```bash
# 1. 克隆仓库
git clone https://github.com/ZhifuXue/MASTERBRAIN.git
cd MASTERBRAIN

# 2. 安装前端与桌面端依赖
cd frontend && npm install && cd ..
cd desktop && npm install && cd ..

# 3. 运行全链路 5 层自动化回归测试集（静态门禁 + 4端交叉编译 + Go -race + Electron E2E）
bash scripts/run-regression-suite.sh

# 4. 一键交叉编译并打包 macOS (arm64/x64) + Windows (Setup.exe / Portable.zip)
bash scripts/package-all.sh
```

---

## 🧪 持续演进的自动化回归测试体系 (Regression Test Suite)

本项目维护一套严格的四层自动化质量门禁（详见 [`tests/REGRESSION_CATALOG.md`](./tests/REGRESSION_CATALOG.md)）：
1. **静态与分包门禁**：杜绝任何 Electron 不兼容的原生阻塞弹窗（`window.prompt/confirm/alert`），严格校验首屏包体积与懒加载拆分。
2. **四端交叉编译门禁**：每次构建自动校验 `windows/amd64`（含 Win32 ConPTY 伪终端）、`darwin/arm64`、`darwin/amd64`、`linux/amd64` 零警告通过。
3. **Go `-race` 全接口并发回归测试**（[`regression_suite_test.go`](./backend/internal/server/regression_suite_test.go)）：覆盖全部项目模板生成、Git 克隆/拉取/行级 Blame、Maven `settings.xml` 注入、MySQL URL 解析、AI 实时 `/models` 拉取与终端 PTY 退格编辑。
4. **真实桌面端 Electron E2E 与 `<100MB` 内存测试**（[`tests/e2e_electron_runner.js`](./tests/e2e_electron_runner.js)）：真实启动桌面窗口模拟用户点击全流程并实测操作系统私有内存占用。

---

## 📜 开源协议 (License)

**MASTERBRAIN** 采用极其宽松的 **[MIT License](./LICENSE)** 开源发布。  
**永久免费（100% Free Forever）** —— 你可以自由地使用、复制、修改、合并、出版发行、散布、再授权及商用，不受任何商业订阅限制。欢迎提交 Issue 与 Pull Request，一起打造 AI 时代最快、最轻、最纯粹的开发者工具！
