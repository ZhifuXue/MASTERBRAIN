<div align="center">

<img src="frontend/public/favicon.svg" width="108" height="108" alt="MASTERBRAIN Logo" />

# MASTERBRAIN

### 下一代超级轻量化（<100MB）· 100% 永久免费开源（MIT）· AI 原生全栈 IDE
**Next-Generation Ultra-Lightweight (<100MB), 100% Free & Open-Source (MIT) AI-Native Polyglot IDE**

[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](./LICENSE)
[![Memory: <100MB](https://img.shields.io/badge/Memory-<100MB%20Private%20RAM-22c55e.svg)](#%E5%9B%9B%E8%B6%85%E8%BD%BB%E9%87%8F%E7%BA%A7%E6%9E%B6%E6%9E%84%E6%8F%AD%E7%A7%98-100mb-architecture)
[![Core: Pure Go](https://img.shields.io/badge/Native%20Core-Pure%20Go%20(CGO__ENABLED%3D0)-00ADD8.svg)](#%E4%BA%8C%E5%A6%82%E4%BD%95%E4%BB%8E%E6%BA%90%E7%A0%81%E7%BC%96%E8%AF%91%E6%9C%AC%E5%9C%B0%E8%BF%90%E8%A1%8C%E4%B8%8E%E6%89%93%E5%8C%85-build-from-source)
[![Ecosystem: IntelliJ · PyCharm · VS Code · Eclipse](https://img.shields.io/badge/Compatible-IntelliJ%20%7C%20PyCharm%20%7C%20VS%20Code%20%7C%20Eclipse-818cf8.svg)](#2-%E4%B8%80%E9%94%AE%E5%AF%BC%E5%85%A5%E7%8E%B0%E6%9C%89-intellij--pycharm--vs-code--eclipse-%E9%85%8D%E7%BD%AE%E4%B8%8E%E6%8F%92%E4%BB%B6)
[![Platform: macOS · Windows · Linux](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-f59e0b.svg)](#%E4%B8%80%E5%A6%82%E4%BD%95%E4%B8%8B%E8%BD%BD%E4%B8%8E%E5%AE%89%E8%A3%85-download--install)

**告别动辄 3GB–8GB 内存占用的笨重商业 IDE，零订阅费、零云端强制绑定、毫秒级冷启动。**  
完整复刻并融合 **IntelliJ IDEA + PyCharm + WebStorm + DataGrip + Beyond Compare + AI 原生可视化编程** 核心生产力，一键无缝继承你本机现有的全部插件、快捷键、主题与工程配置。

[**📥 下载与安装**](#%E4%B8%80%E5%A6%82%E4%BD%95%E4%B8%8B%E8%BD%BD%E4%B8%8E%E5%AE%89%E8%A3%85-download--install) ·
[**🛠️ 从源码编译**](#%E4%BA%8C%E5%A6%82%E4%BD%95%E4%BB%8E%E6%BA%90%E7%A0%81%E7%BC%96%E8%AF%91%E6%9C%AC%E5%9C%B0%E8%BF%90%E8%A1%8C%E4%B8%8E%E6%89%93%E5%8C%85-build-from-source) ·
[**📖 详细使用教程**](#%E4%B8%89%E6%A0%B8%E5%BF%83%E5%8A%9F%E8%83%BD%E4%BD%BF%E7%94%A8%E6%8C%87%E5%8D%97-usage-guide) ·
[**⌨️ 快捷键速查**](#11-%E5%B8%B8%E7%94%A8%E5%BF%AB%E6%8D%B7%E9%94%AE%E9%80%9F%E6%9F%A5%E8%A1%A8-intellij--pycharm--webstorm-%E5%85%BC%E5%AE%B9) ·
[**📜 MIT 开源协议**](./LICENSE)

</div>

---

## ✨ 为什么选择 MASTERBRAIN？ (Why MASTERBRAIN?)

传统重型 IDE（如 JetBrains 全家桶）在开启大型微服务或多项目时动辄吞噬 **3GB ~ 8GB 内存**，索引卡顿、风扇狂转、商业订阅昂贵；而普通轻量编辑器又缺乏企业级 **Git 三路冲突合并、Maven `settings.xml`/Python 构建集成、WebStorm 零保存实时预览、DataGrip 级数据库客户端与 Beyond Compare 级文件/目录/十六进制对比**。

**MASTERBRAIN** 采用 **Pure-Go 零 CGO 原生高并发内核（常驻仅 ~4–18 MB）+ 按需懒加载渲染引擎**，彻底重构了 AI 时代的本地全栈编译器：

| 核心维度 | 传统重型商业 IDE | 普通轻量编辑器 | **MASTERBRAIN (v2.0)** |
| :--- | :--- | :--- | :--- |
| **开源协议与费用** | 商业付费订阅 / 闭源 | 部分开源 | **100% 永久免费 · MIT 开源协议（可自由商用/魔改）** |
| **冷启动速度** | 8 ~ 35 秒（漫长 Indexing） | 1 ~ 3 秒 | **< 0.5 秒瞬时启动（Go 多核并发符号引擎）** |
| **私有内存占用** | 2,500 MB ~ 8,000 MB | 350 MB ~ 900 MB | **桌面完整版 < 100 MB · UltraLite 模式 ~18 MB** |
| **AI 时代原生编程** | 需额外付费插件 | 单一厂商绑定 | **内置 AI Hub：直连本机 Claude / Codex / Antigravity CLI + DeepSeek / 豆包 / MiniMax / 通义千问 / Kimi / GLM / Ollama** |
| **WebStorm & MD 预览** | 需单独安装 WebStorm | 仅基础文本预览 | **内置 `代码 \| 分屏 \| 预览` 三态工作台：HTML/CSS/JS/React/Vue 零保存热预览、响应式设备仿真、SVG/CSV/OpenAPI 预览、Markdown + Mermaid 离线矢量渲染** |
| **数据库客户端 (DB)** | 需单独购买 DataGrip | 简陋插件 | **原生内置 MySQL（首位默认）/ PostgreSQL / SQLite 驱动，粘贴 JDBC/DSN 连接串即连，支持表结构补全与一键生成实体类** |
| **Beyond Compare** | 需单独购买外部软件 | 仅单文件对比 | **内置文件夹递归同步对比、双栏文本逐块合并、二进制 Hex 十六进制字节级对比** |
| **多 IDE 生态兼容** | 仅兼容自身格式 | 仅兼容 `.vscode` | **原生兼容 `.idea` + `.vscode` + Eclipse `.project`，支持一键导入本地现有 IDE 全部配置与插件** |

---

## 一、如何下载、安装与无感热更新 (Download, Install & Seamless Auto-Update)

你可以直接访问 **[MASTERBRAIN 官方安装包门户 (`https://evergreen-8b.vercel.app/masterbrain`)](https://evergreen-8b.vercel.app/masterbrain)**（自动识别当前操作系统一键下载）、[**Releases 页面**](https://github.com/ZhifuXue/MASTERBRAIN/releases) 或同步云盘目录获取预编译好的开箱即用安装包，也可以按照下方第二节从源码 1 分钟编译。

> **🛡️ 无感热更新与 100% 配置/工程状态保护**：
> - **右上角独立「检查更新」按钮 + 每小时自动巡检**：顶部工具栏右上角常驻清晰的 **`检查更新`** 按钮（检测到新版本时高亮为 **`发现新版本 · 立即更新`**，底部状态栏与 `Help` / `File` 菜单同步带 `NEW` 徽标）；后台每 `60 分钟` 自动比对 **「语义版本号 + 构建时间戳 (`buildTimestamp`)」**，一键拉取并自动清理旧安装包无感重启升级。
> - **覆盖安装零数据丢失**：无论在程序内一键无感升级，还是下载新版 `.exe` / `.zip` 安装包直接覆盖安装，你的全部 IDE 设置、Maven `settings.xml`、AI 服务商密钥、数据库连接、已迁移插件，以及**当前打开的工程、编辑标签页、光标行号与未保存代码草稿**（独立持久化于 `~/.jetlite` 并带 `.bak` 原子防损备份）均 **100% 自动保留并原样恢复**。

### 1. Windows 10 / 11 (64-bit)
- **方式 A：向导安装版（推荐 · 支持静默无损覆盖升级）**
  1. 下载最新版 `MASTERBRAIN-Setup-<version>-win-x64.exe`（如 `MASTERBRAIN-Setup-2.1.0-win-x64.exe`）。
  2. 双击运行安装向导，可自由选择安装路径（无需管理员权限，默认安装至 `%LOCALAPPDATA%\Programs\MASTERBRAIN`；升级时直接运行新安装包即可自动平滑替换二进制并保留一切配置与打开的项目）。
  3. 安装完成后会自动创建桌面与开始菜单 `MASTERBRAIN` 快捷方式，双击即可启动。
- **方式 B：免安装绿色便携版 & ~18MB UltraLite 极速模式**
  1. 下载并解压 `MASTERBRAIN-<version>-win-x64.zip` 到任意目录。
  2. **标准桌面模式**：双击目录内的 `MASTERBRAIN.exe` 直接运行。
  3. **~18MB 极致轻量模式**：双击目录内的 `MASTERBRAIN-UltraLite.cmd`，将仅启动纯 Go 原生内核并复用系统内置 Edge/Chrome App 独立窗口渲染，常驻内存低至 **~18 MB**！

### 2. macOS (Apple Silicon M 系列 M1–M6+ 与 Intel)
- **方式 A（强烈推荐 · 一行命令免隔离直装 / 无损升级，与 Homebrew 同原理）**  
  无需浏览器手动下载 `.zip`，无 `com.apple.quarantine` 浏览器隔离拦截弹窗、无需输入 `sudo` 密码；自动识别 Apple Silicon M 系列（M1–M6+）与 Intel 芯片、校验 SHA-256、完成本机签名并 100% 保留 `~/.jetlite` 配置与工程状态：
  ```bash
  curl -fsSL https://evergreen-8b.vercel.app/masterbrain/install.sh | bash
  ```
- **方式 B：手动下载 `.zip` 压缩包安装**
  - Apple Silicon（全系 M 系列芯片 M1–M6+）：下载 `MASTERBRAIN-<version>-mac-arm64.zip`
  - Intel 芯片 Mac：下载 `MASTERBRAIN-<version>-mac-x64.zip`
  - 同时下载一键安装脚本 `Install-macOS.command`（源码 `scripts/Install-macOS.command` 中亦自带）。
  - *注：通过 Chrome/Safari 浏览器下载的未购买 Apple Developer ID（$99/年公证签名）的应用包会被 macOS Gatekeeper 自动打上隔离标记；如通过浏览器手动下载，可使用下方自动定位命令或双击 `Install-macOS.command` 一次放行。之后在程序内点击 **「检查更新 → 一键无感更新」** 即可自动完成升级，同样零弹窗。*
- **手动下载后的终端自动定位安装命令**
  无论你把安装包保存在 `Downloads`、桌面还是任意自定义文件夹（未解压、已解压或已拖入 `/Applications` 均可），打开 Mac **终端 (`Terminal`)** 整段粘贴回车并输入一次开机密码，脚本会先通过 Spotlight 与目录搜索自动定位安装包位置，装入「应用程序」并清除隔离标记与签名后直接打开：
  ```bash
  sudo bash -c '
  U="${SUDO_USER:-$USER}"; H="/Users/$U"; [ -d "$H" ] || H="$HOME"
  pick() {
    R=$(mdfind "kMDItemFSName == \"$1\"c" 2>/dev/null | grep -vE "^/Applications/MASTERBRAIN\.app$|/\.Trash/")
    [ -n "$R" ] || R=$(find "$PWD" "$H/Downloads" "$H/Desktop" "$H/Documents" "$H" -maxdepth 4 \
      \( -name Library -o -name .Trash -o -name ".[!.]*" -o -name node_modules \) -prune \
      -o -iname "$1" -print 2>/dev/null | grep -vE "^/Applications/MASTERBRAIN\.app$|/\.Trash/")
    printf "%s\n" "$R" | sort -u | while IFS= read -r f; do
      [ -n "$f" ] && [ -e "$f" ] && stat -f "%m %N" "$f"
    done | sort -rn | head -n 1 | cut -d" " -f2-
  }
  APP=$(pick "MASTERBRAIN*.app")
  ZIP=$(pick "MASTERBRAIN*mac*.zip")
  if [ -n "$APP" ] && { [ -z "$ZIP" ] || [ "$(dirname "$APP")" = "$(dirname "$ZIP")" ] || [ "$APP" -nt "$ZIP" ]; }; then
    echo "Found app: $APP"
    rm -rf /Applications/MASTERBRAIN.app && ditto "$APP" /Applications/MASTERBRAIN.app && rm -rf "$APP"
  elif [ -n "$ZIP" ]; then
    echo "Found package: $ZIP"
    rm -rf /Applications/MASTERBRAIN.app && ditto -x -k "$ZIP" /Applications
  elif [ ! -d /Applications/MASTERBRAIN.app ]; then
    ARCH=$([ "$(uname -m)" = "arm64" ] && echo mac-arm64 || echo mac-x64)
    ZIP="$H/Downloads/MASTERBRAIN-latest-$ARCH.zip"
    curl -fL "https://evergreen-8b.vercel.app/masterbrain/download/$ARCH" -o "$ZIP" && ditto -x -k "$ZIP" /Applications
  fi
  chown -R "$U":staff /Applications/MASTERBRAIN.app 2>/dev/null || true
  xattr -cr /Applications/MASTERBRAIN.app
  xattr -rd com.apple.quarantine /Applications/MASTERBRAIN.app 2>/dev/null || true
  chmod +x /Applications/MASTERBRAIN.app/Contents/Resources/bin/jetlite-core
  codesign --force --deep --sign - /Applications/MASTERBRAIN.app
  ' && open /Applications/MASTERBRAIN.app
  ```

### 3. Linux (Ubuntu / Debian / Fedora / Arch x64)
Linux 用户可按下方第二节直接执行 3 行命令在 30 秒内完成原生编译并启动桌面窗口或无壳 Web App 模式。

---

## 二、如何从源码编译、本地运行与打包 (Build from Source)

**MASTERBRAIN** 后端为 **100% Pure Go (`CGO_ENABLED=0`)**，包括 SQLite 驱动、MySQL/PostgreSQL 驱动以及 Windows ConPTY / Unix PTY 伪终端均无任何 C/C++ 代码依赖 —— **无需安装 GCC、Clang、Xcode 编译链或 Visual Studio C++ Build Tools**，在任何系统上都能干净秒编！

### 1. 环境前置要求 (Prerequisites)
| 工具 | 最低版本 | 说明 |
| :--- | :--- | :--- |
| **Go** | `1.22+` | 编译原生高并发内核（[https://go.dev/dl/](https://go.dev/dl/)） |
| **Node.js & npm** | `Node 20+` / `npm 10+` | 编译前端界面与 Electron 桌面壳（[https://nodejs.org/](https://nodejs.org/)） |
| **Git** | `2.30+` | 拉取源码与运行 IDE 内置 Git 功能 |
| **Python 3 + Pillow** | *可选*（`3.9+`） | 仅在修改并重新生成 `icon.png` / `icon.ico` / `icon.icns` 时需要（`pip install pillow`） |

---

### 2. 克隆代码并安装前端/桌面依赖

```bash
# 1. 克隆仓库
git clone https://github.com/ZhifuXue/MASTERBRAIN.git
cd MASTERBRAIN

# 2. 安装前端渲染层依赖
cd frontend
npm install
cd ..

# 3. 安装 Electron 桌面端依赖（若仅使用方式 B 无壳浏览器模式可跳过此步）
cd desktop
npm install
cd ..
```

---

### 3. 三种本地编译与启动方式（任选其一）

#### 🚀 方式 A：编译并直接启动完整桌面客户端（推荐）

- **在 macOS (Apple Silicon `arm64`) 上：**
  ```bash
  # 1) 编译前端懒加载生产包
  cd frontend && npm run build && cd ..

  # 2) 编译 Go 原生内核到 desktop/bin/mac-arm64/
  mkdir -p desktop/bin/mac-arm64
  cd backend && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ../desktop/bin/mac-arm64/jetlite-core . && cd ..

  # 3) 启动 MASTERBRAIN 桌面版
  cd desktop && npm start
  ```
  *(注：Intel 芯片 Mac 请将上面两处 `mac-arm64` 替换为 `mac-x64`)*

- **在 Linux (`x86_64`) 上：**
  ```bash
  cd frontend && npm run build && cd ..
  mkdir -p desktop/bin/linux-x64
  cd backend && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ../desktop/bin/linux-x64/jetlite-core . && cd ..
  cd desktop && npm start
  ```

- **在 Windows (`PowerShell` x64) 上：**
  ```powershell
  # 1) 编译前端生产包
  cd frontend; npm run build; cd ..

  # 2) 编译纯 Go 原生内核（内置 Win32 ConPTY，无需 CGO）
  New-Item -ItemType Directory -Force -Path desktop\bin\win-x64 | Out-Null
  cd backend
  $env:CGO_ENABLED="0"
  go build -trimpath -ldflags="-s -w" -o ..\desktop\bin\win-x64\jetlite-core.exe .
  cd ..

  # 3) 启动 MASTERBRAIN 桌面版
  cd desktop; npm start
  ```

---

#### ⚡ 方式 B：~18MB UltraLite 单二进制极速模式（无需安装 Electron！）

如果你追求极致的内存占用（**常驻仅 ~4–18 MB**），只需编译前端静态包和单个 Go 可执行文件，直接用系统浏览器或 Chrome/Edge `--app` 独立窗口模式运行：

```bash
# 1) 构建前端静态资源 (输出至 frontend/dist)
cd frontend && npm run build && cd ..

# 2) 编译并直接运行 Go 原生内核，托管前端界面于 http://127.0.0.1:47921
cd backend
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o masterbrain-core .
./masterbrain-core --host 127.0.0.1 --port 47921 --static ../frontend/dist
```
随后在浏览器打开 `http://127.0.0.1:47921`，或使用独立无地址栏 App 窗口启动：
- **Windows**：`start msedge --app=http://127.0.0.1:47921`
- **macOS**：`open -na "Google Chrome" --args --app=http://127.0.0.1:47921`
- **Linux**：`google-chrome --app=http://127.0.0.1:47921`

> **内核命令行参数说明**：
> - `--host 127.0.0.1`：监听网卡地址（默认仅本机回环，安全隔离）
> - `--port 47921`：监听端口（传 `0` 则自动分配随机空闲端口并在首行输出 JSON 就绪横幅）
> - `--static ../frontend/dist`：托管编译好的前端静态界面目录
> - `--workspace /path/to/your/project`：可选，启动时直接打开指定工程目录
> - `--token <secret>`：可选，启用请求头 `X-JetLite-Token` 鉴权

---

#### 🔧 方式 C：前后端热重载开发调试模式 (Hot-Reload Dev Mode)

适合二次开发或魔改 UI / Go 接口时使用，修改代码即时热更新：

```bash
# 终端 1：在固定端口 47921 启动 Go 原生内核
cd backend
go run . --host 127.0.0.1 --port 47921

# 终端 2：启动 Vite 前端热重载服务（端口 5173 会自动连接 127.0.0.1:47921 后端）
cd frontend
npm run dev
```
打开 `http://127.0.0.1:5173` 即可实时调试全部 IDE 功能！

---

### 4. 一键交叉编译并打包全平台安装包 (Cross-Platform Packaging)

项目内置全自动跨平台构建脚本 [`scripts/package-all.sh`](./scripts/package-all.sh)，一条命令即可交叉编译四大平台 Go 内核、生成超清多尺寸图标并打包 Windows 与 macOS 发行包：

```bash
# 一键生成全部发行产物（输出至 dist/release/ 目录）
bash scripts/package-all.sh
```

打包完成后，`dist/release/` 目录下将生成：
- `MASTERBRAIN-Setup-2.0.0-win-x64.exe`（Windows 安装包）
- `MASTERBRAIN-2.0.0-win-x64.zip`（Windows 免安装便携包，含 `MASTERBRAIN-UltraLite.cmd`）
- `MASTERBRAIN-2.0.0-mac-arm64.zip`（macOS Apple Silicon 安装包）
- `MASTERBRAIN-2.0.0-mac-x64.zip`（macOS Intel 安装包）
- `Install-macOS.command`（macOS 一键自动安装签名脚本）
- `MASTERBRAIN-2.0.0-source.tar.gz`（干净源码归档包）

你也可以在 `desktop/` 目录单独打包当前系统平台：
```bash
cd desktop
npm run dist:mac   # 仅打包 macOS (arm64 + x64)
npm run dist:win   # 仅打包 Windows (NSIS Setup.exe + Portable .zip)
```

---

### 5. 运行五层自动化回归测试集 (Automated Regression Suite)

每次修改代码后，运行以下命令即可执行完整五层质量门禁（静态扫描 → 前端分包构建 → 四端交叉编译检查 → Go `-race` 全接口并发回归 → 真实桌面端 Electron E2E 与 `<100MB` 内存实测）：

```bash
bash scripts/run-regression-suite.sh
# 或仅运行 Go 后端并发竞态回归测试：
cd backend && go test -race -v ./...
```

---

## 三、核心功能使用指南 (Usage Guide)

### 1. 新建项目 / 打开本地项目 / 从 Git 克隆工程
- **新建项目 (`File → New Project...`)**：
  1. 点击顶部菜单栏 `File → 新建项目 (New Project...)` 或欢迎页的 **New Project** 卡片。
  2. 左侧选择工程类型：**Java (Maven / Gradle / Native)**、**Spring Boot 3.4（可直接勾选 Spring Web / Lombok / MyBatis / JPA / MySQL / PostgreSQL 等 Starter 依赖）**、**Python（Pure Python / FastAPI / Flask，支持勾选自动创建 `.venv` 虚拟环境）**、**Go (`go.mod`)**、**React 19 / Vue 3 / Node+TS**、**Rust (Cargo)** 或 **C/C++ (CMake)**。
  3. 填写项目名与存放路径，点击 **Create Project** 即刻生成完整标准目录结构并自动打开入口源码文件。
- **打开本地工程 (`File → Open Project Folder...` / `Ctrl+O` / `⌘O`)**：直接选择任意现有代码目录，自动识别 `.idea`、`.vscode`、Eclipse `.project`、`pom.xml`、`pyproject.toml`、`go.mod`、`package.json`。
- **从 Git 直接克隆或拉取工程 (`File → Get from Version Control...`)**：
  输入 HTTPS / SSH / 本地仓库地址（支持指定分支、浅克隆 `--depth` 以及私有库 Personal Access Token 认证），若本地目标目录已存在同仓库还支持一键直接执行 `git pull` 并打开。

### 2. 一键导入现有 IntelliJ / PyCharm / VS Code / Eclipse 配置与插件
- 点击顶部菜单 `File → 导入现有 IDE 配置与插件 (Import Settings & Plugins...)`（或欢迎页 **Migrate IDE** 卡片）：
  1. IDE 会自动扫描你电脑上已安装的 **IntelliJ IDEA、PyCharm、GoLand、WebStorm、DataGrip、VS Code、Cursor、Windsurf、Eclipse**。
  2. 勾选即可一键迁移 **颜色主题（`.icls` / `.theme.json`）、快捷键方案、编辑器字体字号、代码模板（Live Templates / Snippets）、已保存的数据库连接以及插件生态**。
  3. 同时支持在左侧扩展面板（`Plugins & HTTP Client`）直接离线安装 `.vsix` / `.jar` / `settings.zip` / `.epf` 包，或在线搜索安装 Open VSX 与 JetBrains Marketplace 插件。

### 3. 设置中心与配置 Maven `settings.xml` / JDK / Python (`Ctrl+Alt+S` / `⌘,`)
- 点击 `File → Settings...`（快捷键 `Ctrl+Alt+S` 或 `⌘,`）打开 **IntelliJ 风格可搜索树形设置框**：
  - **配置 Maven**：在左侧树进入 `Build, Execution, Deployment → Build Tools → Maven`：
    - 可自定义 `Maven home path`（留空则自动探测系统 `mvn` 或项目 `./mvnw`）。
    - **配置 `User settings file (settings.xml)`**：可手动选择路径，也可点击 **「一键生成默认 settings.xml」** 或 **「一键写入阿里云镜像源」**，或点击 **「在编辑器中打开」** 直接可视化修改 `settings.xml`！
    - 配置 `Local repository`（本地 `.m2/repository` 路径）、`MAVEN_OPTS` 与 `Work offline` 后，所有 Maven 运行命令均会自动携带 `-s` 与 `-Dmaven.repo.local` 参数。
  - 同一设置框内还可配置 **Java `JAVA_HOME`、Python 解释器路径（自动扫描 `.venv` / Conda / Pyenv）、Gradle 目录、Git `user.name` / `user.email` 以及 HTTP 代理与内存裁剪**。

### 4. 右上角运行配置管理 (`Run/Debug Configurations`)
- 在窗口右上角工具栏点击 **`+ Add Configuration...`**（或运行配置下拉框中的 `Edit Configurations...`）：
  - 支持基于 **Maven、Gradle、Java/Spring、Python、Pytest、Go、npm/Node、Cargo、Shell** 模板新建任意数量的运行配置，自定义命令参数、工作目录与环境变量（`KEY=VALUE`）。
  - 选中配置后点击右侧绿色 **▶ Run** 按钮（`Shift+F10` / `⌃R`）即可在底部控制台实时流式查看输出，报错堆栈支持直接点击跳转到对应源码行。

### 5. AI Hub 大模型接入与可视化写代码 / 改代码
- **免配置直连本机 CLI**：如果你电脑上已登录 `claude` (Claude Code)、`codex` (OpenAI Codex) 或 `agy` (Antigravity CLI)，在右侧 **AI Hub** 顶部服务商下拉框直接选中即可零 API Key 开箱对话与改代码。
- **国内外主流云端与本地模型全接入**：内置 **DeepSeek**、**字节豆包 (火山方舟 Ark)**、**MiniMax**、**阿里通义千问 (Qwen)**、**月之暗面 Kimi**、**智谱 GLM**、**硅基流动 SiliconFlow**、**OpenRouter** 以及本机离线 **Ollama**：
  - 点击钥匙图标填入 API Key 保存后，点击模型下拉框旁边的 **刷新按钮**（或展开模型下拉框），即可从对应服务商远端 `/models` 接口**实时拉取全量最新模型列表**（亦支持直接搜索或手动输入自定义推理接入点 ID，如豆包 `ep-xxxx`）。
  - 点击服务商旁的 **「官网 / 控制台」** 按钮会自动调用系统默认浏览器打开对应平台获取 Key。
- **两种可视化改代码方式**：
  1. **编辑器内联改写（`Ctrl+I` / `⌘I`）**：在代码任意光标处或选中一段代码后按 `Ctrl+I`（macOS `⌘I`），输入修改需求，AI 会在代码行间直接渲染红绿 Diff 预览，点击 `Accept` 采纳或 `Discard` 撤销。
  2. **多文件工程级改写与一键回滚**：在右侧 AI Hub 开启修改模式发送需求，AI 生成跨文件变更方案后可打开 **Visual Diff Review** 逐块（Hunk-by-Hunk）勾选或拒绝修改；每次应用前自动创建快照，随时一键 **Rollback** 无损回滚。

### 6. Git 工作流、全量目录/文件右键菜单、京东 DevHelper / JoyCode AI Commit 兼容、行号 Git Blame 与三路冲突合并
- **完整 IntelliJ 级 Git 目录与文件右键菜单 & 顶部 Git 菜单**：在工程目录树任意子模块或文件上右键 `Git ▸`（及顶部 `Git` 菜单、`VCS Operations Popup`），开箱支持 **Commit 目录/文件、Add / Unstage / Rollback、目录与文件 Show Diff、Show History、Annotate with Git Blame、Compare with Revision（提交历史双栏并排对比）、Compare with Branch（内联目标分支选择与目录范围过滤）、Branches & Merge（New Branch / Merge / Rebase / Resolve Conflicts / Reset HEAD / New Tag）、Stash & Patch（Stash / Unstash / Create & Apply Patch / Add to `.gitignore`）、Fetch / Pull / Push 以及 Manage Remotes（远端管理）**；智能识别父级 Git 仓库，不再于已有仓库子目录误显 `Initialize Git Repository Here`。
- **京东 DevHelper & JoyCode AI Commit 原生兼容**：内置插件桥接引擎自动扫描本机 IntelliJ / PyCharm 插件目录与配置（`options/*devhelper*.xml`、`*joycode*.xml`、`~/.devhelper`、`~/.joycode` 等），将探测到的 OpenAI 兼容网关配置自动同步至 AI Hub 的 `jd-devhelper` 提供商。在 Git 面板点击 Commit 样式按钮可切换 **`京东 DevHelper 中文规范`**、**`JoyCode 变更详述`**、**`极简中文单行`**、**`Conventional Commits (EN)`**，支持 8 类快捷提交类型标签、分支需求号 `[TICKET]` 自动提取、自定义团队规范与零配置离线草稿兜底；同时支持基于 `git commit --only -- <paths...>` 的精准部分文件提交。
- **点击行号即看 Git Blame**：在打开的任意 Git 仓库文件中，**鼠标左键直接点击编辑器左侧任意行号**，立即弹出该行的 **修改作者、邮箱、精确提交时间、Commit 说明**，并支持一键打开该次 Commit 的完整文件对比（Diff）！
- **人性化分支切换与对比**：底部状态栏点击当前分支名即可呼出 **VCS Popup**，支持脏工作区 **Smart Checkout（自动暂存未提交修改 → 切换分支 → 自动恢复修改）**、跨分支差异对比以及可视化 Stash 管理。
- **三栏可视化冲突解决器 (`Git → Resolve Merge Conflicts...`)**：遇到 Merge / Pull 冲突时打开左（Ours）/ 中（合并结果）/ 右（Theirs）三栏视图，支持逐块一键采纳左/右/双方或调用 **AI 智能合并冲突**。

### 7. 内置超越 DBeaver 的数据库工作台（MySQL 置顶 · SSH/SSL · 结构对比 · CSV/JSON 导入 · 全库查数 · 列统计）
- 点击右侧栏 **数据** 图标 → `+ 新建连接`（三标签弹窗：**`常规` | `SSH / SSL` | `高级参数`**）：
  - **MySQL / MariaDB 位于第 1 位默认选中**（同时内置纯 Go PostgreSQL、SQLite、**Redis / Elasticsearch**，**零外部驱动下载**）。
  - **双向 JDBC URL 实时同步与多格式粘贴**：粘贴 `jdbc:mysql://...`、`mysql://...`、Go DSN、`p6spy:` / `replication://` / `loadbalance://` / 多行 YAML / XML / properties 片段即刻填充表单；反向修改主机/端口/库名/时区/字符集也会实时同步回 URL 栏，支持含 `@`/`:`/`?`/`#`/`!` 复杂密码与 JDBC 参数自动过滤翻译。
  - **免保存库探测与企业级连接安全**：内置 **`刷新库` (`SHOW DATABASES`)** 免保存探测、`测试连接` 实时返回版本号与延迟 `ms`、**SSH 跳板机端口转发隧道**、**TLS/SSL（CA/客户端证书）**、IANA 时区 / 字符集设置以及 **`Dev/Test/Stage/Prod` 环境标签与生产写操作保护弹窗**。
  - **工程多格式配置自动扫描**：打开工程自动触发两阶段扫描（也可点击 **「工程配置雷达」** 手动重扫），覆盖 `application*.yml`/`.properties`、Druid/Hikari/ShardingSphere 多数据源、XML、`pom.xml`、`.env*`、`docker-compose.yml` 与 Django 配置。
  - **全套 DataGrip / Navicat 级开发与运维视图**：支持**可拖拽调节左侧导航树与 SQL 控制台/结果表比例（一键收起/展开 SQL 编辑器全屏浏览结果）**、**表别名智能点号补全 (`SELECT u. FROM users u`)**、**完整库表生命周期管理**（新建库、重命名表、复制表结构/含数据、清空表、删表、结构页内联**新建/删除索引**）、**CSV / JSON 数据导入向导（含 Dry-Run 预检）**、**跨表/跨库 Schema 结构对比并自动生成 Migration SQL**、**全库跨表关键词查数**、**单列快速数据分布统计（空值/去重/Min/Max/Top-8 柱状分布）**、**多行勾选浮动批处理条（批量删除 / 复制 `IN (...)` / `INSERT` / `JSON` / `CSV`）**、**自定义分页条数 (`50~1000`) / 列显隐控制 / 宽表转置视图**、**可检索 SQL 执行历史抽屉**、**单行 Pretty-JSON 检视**、**可视化表设计器**、**可视化 `EXPLAIN` 执行计划**、**交互式 SVG ER 图**、**服务监控**、**SQL Dump 与 4 格式直接下载导出**及 **8 种 ORM/实体类代码生成**。

### 7.5 语义语法增强高亮、不同职能代码分层着色 & JetBrains 标准 12 项顶部菜单栏
- **语义语法高亮 + 变量 6 色区分**：编辑器内置多语言语义分析引擎，自动区分**接口、类/结构体、枚举、注解/装饰器、方法声明与调用、成员变量、参数、常量与泛型类型参数**，并支持一键开启 JetBrains 风格 **6 色局部变量独立着色**。
- **不同职能代码显示不同颜色（Functional Role Coloring）**：开箱内置 6 大架构职能配色（**接口/路由 `#38bdf8`**、**业务逻辑 Service `#34d399`**、**数据/DAO/SQL `#f59e0b`**、**配置/安全/工具 `#a78bfa`**、**测试/断言 `#f472b6`**、**UI/视图组件 `#2dd4bf`**），即使**同一个文件内混写 Controller/Service/DAO/Test**，也能通过左侧 3px 职能色条与柔和背景微晕清晰区分，并同步在**项目目录树与编辑器标签页**显示职能色点；点击编辑器面包屑栏 **`职能着色`** 或 `Settings → Editor → Color Scheme` 即可实时调整颜色、切换样式或新增自定义职能（如消息队列 `MQ` / 定时任务 `Job`）。
- **macOS 与 Windows 1:1 对齐 JetBrains 标准左上角下拉菜单栏**：系统原生菜单栏（macOS）与窗口内顶部菜单栏（Windows / macOS / Linux）统一采用 JetBrains 官方 12 项标准顺序 **`File | Edit | View | Navigate | Code | Refactor | Build | Run | Tools | Git | AI | Help`**，开箱零学习成本。

### 8. 内置 Beyond Compare 全功能对比套件
- 点击左侧栏 **Beyond Compare Suite** 图标（或菜单 `Tools → Beyond Compare Suite`）：
  - **Folder Sync（文件夹递归对比与同步）**：对比左右两个目录的新增、缺失与内容差异文件，支持一键左→右或右→左同步覆盖。
  - **Text Compare（双栏文本与剪贴板对比）**：支持忽略空白符差异与实时编辑合并。
  - **Hex Compare（二进制十六进制对比）**：字节级双栏 Hex 偏移量与 ASCII 差异高亮。

### 9. WebStorm 实时热预览与 Markdown / Mermaid 分屏预览
- **JetBrains 经典三态切换栏 (`代码 | 分屏 | 预览`)**：
  - 打开任意 `.md`、`.html`、`.svg`、`.css`、`.jsx`/`.tsx`、`.vue`、`.csv` 或 OpenAPI `.json`/`.yaml` 文件时，编辑器面包屑右侧自动展示 **`代码 | 分屏 | 预览`** 三态切换器（其中 `.md`、`.html`、`.svg` 默认开启左右**分屏实时预览**，图片资源默认进入高清预览画布）。
  - 也可随时点击右侧栏 **`预览` (Web Preview)** 图标、菜单 `View → WebStorm 实时浏览器预览`，或在左侧文件树右键文件选择 `⚡ Open Live Preview (WebStorm / MD)`。
- **WebStorm 全栈前端实时预览工作台**：
  - **140ms 零保存热预览 (`实时缓冲`) + 内置静态资源服务 (`/preview/<token>/...`)**：敲击键盘修改 HTML / CSS / JS / React JSX / Vue SFC 时无需按保存即可实时刷新画面，同时原生解析工程内相对路径 `<link href="./style.css">`、`<script type="module" src="./app.js">` 与本地图片。
  - **本地 Dev Server 自动探测 (`URL / DevServer`)**：一键探测并连接本机正在运行的 Vite (`:5173`)、Next/React (`:3000`)、Spring/Go (`:8080`) 等服务端口，或输入任意本地/远端 URL 实时联调，支持一键调用系统外部浏览器打开。
  - **响应式设备视口仿真 & 内置 JS 控制台**：顶部一键切换 `自适应 Full` / `Desktop 1280×800` / `Tablet 768×1024` / `Mobile 390×844` 视口尺寸，底部内置 **Live JS Console** 实时捕获 `console.log / warn / error` 与未捕获异常；CSS 编辑器内原生支持 WebStorm 风格行内色块取色器（Color Swatches）。
  - **多格式开发者预览矩阵**：内置 **SVG 矢量实时画布 & 二进制图片检视器**（棋盘格透明底 / 25%–400% 缩放 / 像素尺寸测量）、**CSV / TSV 表格排序筛选视图**，以及 **JSON 树形折叠 & OpenAPI / Swagger 接口预览器**（支持一键生成 `.http` 调试请求）。
- **JetBrains 级 Markdown + Mermaid 离线矢量预览**：
  - 完整支持 **GFM 表格**、**GitHub Alerts**（`[!NOTE]` / `[!TIP]` / `[!IMPORTANT]` / `[!WARNING]` / `[!CAUTION]`）、`$LaTeX$` 公式、本地相对路径图片流式加载、**可折叠 `TOC 大纲` 导航**以及 **赛博深色 / 纸张浅色** 双阅读主题。
  - **双向交互联动**：编辑器与预览区支持同步滚动（`Sync`）、双击预览段落精准定位源码行、在预览区直接点击 `- [ ]` 任务复选框反向勾选修改 Markdown 源码，代码块内置一键复制与 `sql` / `bash` / `http` 一键运行按钮。
  - **零依赖离线 Mermaid 矢量图引擎**：原生离线将 ` ```mermaid ` 代码块（`flowchart TD/LR`、`graph`、`sequenceDiagram`）实时渲染为高清矢量 SVG 架构图。

### 10. JetBrains JCEF 原生插件宿主、1:1 JoyCode 工具窗口、PyCharm Pro & 全域右键菜单对齐
- **JetBrains JCEF 插件前端原貌还原 + 1:1 JoyCode 工具窗口**：导入或安装 `.jar` / `.zip` JetBrains 插件时自动解析 `META-INF/plugin.xml`（`<toolWindow>`、`<actions>`、`pluginIcon.svg`）并提取插件内置 JCEF/WebView 前端包，在右侧活动栏动态挂载原版图标，以受令牌保护的本地沙箱（`/plugin-webview/<token>/<pluginId>/`）原汁原味渲染插件自身 UI 并注入 `window.cefQuery` / `window.jbCefBridge` / `window.acquireVsCodeApi` 双向桥接。内置 **1:1 复刻京东 JoyCode 工具窗口**（`AI → 打开 JoyCode 工具窗口`），完整支持 `Agent / Plan / Ask` 三模式、多会话并行任务标签、`@` 精准上下文引用、`/` 斜杠命令、Plan 审批与可视化 Diff 卡片。
- **PyCharm Pro + WebStorm 全栈深度融合**：
  - **Python Console & SciView 变量检视器**：底部持久化交互式 Python REPL + 右侧 SciView 变量表、DataFrame/字典列表二维表格弹窗与 Matplotlib 图像内联捕获；支持在编辑器选中代码右键 `Execute Selection in Python Console`。
  - **原生 Jupyter Notebook (`.ipynb`) 编辑器**：打开 `.ipynb` 自动进入单元格可视化编辑与实时执行视图（支持 Code/Markdown 单元格增删重排、逐格运行与 Run All）。
  - **可视化测试运行器 (`Tests`) & 行号绿色 `▶` 一键运行**：支持 Pytest / Unittest / Go Test / Vitest / Jest 自动发现、通过/失败树状过滤与失败堆栈定位；编辑器装订区对 `main()`、`@Test`、`def test_*`、`it()` 显示可点击绿色 `▶` 图标。
  - **状态栏 PyCharm 解释器快切 + Conda/Poetry/Pyenv/venv 管理 + WebStorm `npm` 面板**：底部状态栏点击 Python 解释器即时弹出切换器（支持一键创建 `.venv` 与 `pip` 包管理）；右侧构建工具新增 WebStorm `npm` 标签页（一键执行 `package.json` 脚本、自动识别 React/Vue/Next/Vite/NestJS 框架与依赖）。
- **全域 JetBrains 右键菜单与 1:1 统一 Settings 设置菜单对齐**：
  - **Settings 设置中心（`⌘,` / `Ctrl+Alt+S`）+ 顶部 `⚙` JetBrains New UI 设置快捷菜单 + `Project Structure...`（`⌘;`）**：完整对齐 IntelliJ IDEA / PyCharm / WebStorm / DataGrip 的 **9 大类 / 26 个子页面**可折叠可搜索设置树（`Appearance & Behavior`、`Keymap`、`Editor`（General/Font 实时连字预览/Color Scheme/Code Style/File Encodings/File Types 与排除规则/Live Templates 增删/Inspections）、`Plugins`（含 JCEF UI 与一键启用 JoyCode）、`Project: <name>`（Project Structure & PyCharm Python Interpreter + `pip` 包管理）、`Version Control`（Git & Commit 规范）、`Build, Execution, Deployment`（Maven/Gradle/JDK/Python Console/Test Runner）、`Languages & Frameworks`（Node.js & npm/TypeScript/SQL Dialects/Jupyter & Markdown）与 `Tools`（Terminal/Actions on Save 自动格式化与优化导入/AI & JoyCode/Web Preview）），支持导出设置与一键恢复默认值。
  - **全域右键菜单**：完整覆盖 **代码编辑区**（`Show Context Actions` / `Go To ▸` / `Refactor ▸` / `Generate...` / `Optimize Imports` / `Git ▸` / `AI / JoyCode ▸` / `Execute in Python Console`）、**编辑器行号区**（`Annotate with Git Blame` / 断点）、**标签页栏**（`Pin/Unpin Tab` / `Close Left/Right` / `Reopen Closed` / `Git` / `Local History`）、**面包屑栏**、**工程树及空白区**（含 `Jupyter Notebook`、`Python ▸`）、**内置终端**、**运行控制台**、**问题面板**与 **Git Log 提交行**。

### 11. 常用快捷键速查表 (IntelliJ / PyCharm / WebStorm 兼容)

| 功能操作 | Windows / Linux 快捷键 | macOS 快捷键 |
| :--- | :--- | :--- |
| **随处搜索 (Search Everywhere：类/文件/符号/操作)** | `Double Shift`（连按两次 Shift） | `Double Shift` |
| **打开设置中心 (Settings)** | `Ctrl + Alt + S` 或 `Ctrl + ,` | `⌘ + ,` 或 `⌘ + ⌥ + S` |
| **项目结构与 SDK (Project Structure)** | `Ctrl + Alt + Shift + S` | `⌘ + ;` |
| **快速修复 / 上下文智能动作 (Show Context Actions)** | `Alt + Enter` | `⌥ + Enter` |
| **编辑器内联 AI 改写 / 生成代码** | `Ctrl + I` | `⌘ + I` |
| **切换右侧 AI Studio 面板** | `Ctrl + Shift + I` | `⌘ + ⇧ + I` |
| **按文件名快速跳转 (Go to File)** | `Ctrl + Shift + N` 或 `Ctrl + P` | `⌘ + ⇧ + O` 或 `⌘ + P` |
| **跳转到类 / 跳转到符号** | `Ctrl + N` / `Ctrl + Alt + Shift + N` | `⌘ + O` / `⌘ + ⌥ + O` |
| **命令面板 (Find Action)** | `Ctrl + Shift + P` / `Ctrl + Shift + A` | `⌘ + ⇧ + P` / `⌘ + ⇧ + A` |
| **当前文件结构大纲 (File Structure)** | `Ctrl + F12` | `⌘ + F12` |
| **最近打开的文件与工具窗口** | `Ctrl + E` | `⌘ + E` |
| **跳转到定义 / 跳转到实现 / 查找引用** | `Ctrl + Click` / `Ctrl + Alt + B` / `Alt + F7` | `⌘ + Click` / `⌘ + ⌥ + B` / `⌥ + F7` |
| **跨文件安全重命名重构 (Rename Symbol)** | `Shift + F6` | `⇧ + F6` |
| **全局文件内容搜索与替换** | `Ctrl + Shift + F` | `⌘ + ⇧ + F` |
| **返回上次编辑位置** | `Ctrl + Shift + Backspace` | `⌘ + ⇧ + Delete` |
| **Git 拉取更新 / 提交面板 / 推送** | `Ctrl + T` / `Ctrl + K` / `Ctrl + Shift + K` | `⌘ + T` / `⌘ + K` / `⌘ + ⇧ + K` |
| **新建文件 / 保存当前文件** | `Ctrl + Alt + N` / `Ctrl + S` | `⌘ + ⌥ + N` / `⌘ + S` |
| **打开 / 收起内置终端 (Terminal)** | `` Ctrl + ` `` 或 `Alt + F12` | `` ⌘ + ` `` 或 `⌥ + F12` |
| **运行当前选中配置 (Run)** | `Shift + F10` | `⌃ + R` |
| **左右分屏编辑器** | `Ctrl + \` | `⌘ + \` |

---

## 四、超轻量级架构揭秘 (<100MB Architecture)

```
┌─────────────────────────────────────────────────────────────────────────┐
│                     MASTERBRAIN Desktop / UltraLite                     │
│  • 深色原生无白边沉浸式顶栏 + 按需懒加载代码分包 (首屏入口 JS 仅 ~215 KB) │
│  • Monaco / XTerm / Jupyter / JCEF Host / Settings 按需异步加载          │
│  • 单渲染进程 + 网络/存储服务进程内合并 + 状态栏一键 V8 GC 内存裁剪       │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ Local Loopback HTTP / WebSocket + Token
┌───────────────────────────────────▼─────────────────────────────────────┐
│               MASTERBRAIN Native Core (Pure Go, CGO_ENABLED=0)          │
│  • 实测常驻活跃内存仅 ~3.8–18 MB (48 MiB 软上限 + GC 50% 积极回收)       │
│  • 多核并发符号索引 / 全局正则搜索 / 跨文件重命名 / 智能代码动作引擎     │
│  • JCEF 插件运行时宿主 + Python Console/SciView/Jupyter + 测试发现运行器 │
│  • Git 引擎 + 行级 Blame + 三路冲突解析 + Win32 ConPTY / Unix PTY 终端   │
│  • 纯 Go MySQL / PostgreSQL / SQLite / Redis / ES 驱动 + AI SSE 网关     │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 五、持续演进的自动化回归测试体系 (175+ Micro-Feature Regression Matrix)

本项目维护一套覆盖 **175+ 细粒度功能点与易用性断言** 的五层自动化质量门禁（详见 [`tests/REGRESSION_CATALOG.md`](./tests/REGRESSION_CATALOG.md)）：
1. **静态与卫生门禁 (`TC-001`、`TC-005`、`TC-006`)**：杜绝原生阻塞弹窗（`window.prompt / confirm / alert`）、拦截冗余噪声文案回潮、拦截硬编码密钥。
2. **TypeScript 与懒加载分包门禁 (`TC-002`、`TC-003`)**：严格校验首屏入口 JS 体积（`< 480 KB`，当前仅 `~215 KB`）与 Monaco/XTerm/Jupyter/JCEF/Settings 按需异步拆分。
3. **四端交叉编译门禁 (`TC-004`)**：每次构建自动校验 `windows/amd64`（含 Win32 ConPTY）、`darwin/arm64`、`darwin/amd64`、`linux/amd64` 零警告通过。
4. **Go `-race` 全接口与真实 TCP MySQL v10 协议回归测试（含 `45/45` 微功能矩阵）**（[`regression_suite_test.go`](./backend/internal/server/regression_suite_test.go) + [`micro_feature_matrix_test.go`](./backend/internal/server/micro_feature_matrix_test.go)）：内置纯 Go MySQL Protocol v10 模拟服务端，覆盖 JetBrains 统一 Settings 持久化/Live Templates CRUD/默认重置、JCEF 插件运行时宿主与 JoyCode 激活、PyCharm Pro Python Console/SciView/Jupyter/Visual Test Runner/venv、WebStorm `npm` 探测、多语言 Code Actions & `▶` Gutter Run、特殊字符密码 DSN、SSH 隧道、表设计器、可视化 `EXPLAIN`、ER 图、服务监控/`KILL`、Git 目录操作/Remotes/Tags/`.gitignore`/Revision 对比/Patch/三路冲突合并、Beyond Compare 与 AI 多文件回滚。
5. **真实桌面端 Electron E2E 与 `<100MB` 内存实测（`94/94` 全量场景）**（[`tests/e2e_electron_runner.js`](./tests/e2e_electron_runner.js) + [`tests/e2e_micro_feature_suite.js`](./tests/e2e_micro_feature_suite.js)）：内置 Node TCP MySQL v10 协议服务端，真实启动桌面窗口模拟点击校验 JetBrains New UI `⚙` 设置快捷菜单与 9 大类可折叠 Settings 树、JCEF iframe 与 `window.cefQuery` 桥接、1:1 JoyCode 面板、PyCharm Python Console/SciView/Jupyter/Test Runner/解释器快切、WebStorm `npm` 面板、全域 JetBrains 右键菜单、完整 Git 工作流、MySQL/DataGrip 进阶工作流与 `<100MB` 私有内存占用。

---

## 📜 开源协议 (License)

**MASTERBRAIN** 采用极其宽松的 **[MIT License](./LICENSE)** 开源发布。  
**永久免费（100% Free Forever）** —— 你可以自由地使用、复制、修改、合并、出版发行、散布、再授权及商用，不受任何商业订阅限制。欢迎提交 Issue 与 Pull Request，一起打造 AI 时代最快、最轻、最纯粹的开发者工具！
