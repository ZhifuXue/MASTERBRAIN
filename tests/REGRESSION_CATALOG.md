# MASTERBRAIN Living Automated Regression Test Suite Catalog

> **Mandatory Continuous Maintenance Rule**:
> Every feature addition, UI refactor, or bugfix in **MASTERBRAIN** MUST:
> 1. Add or update the corresponding test case(s) in this catalog (`TC-XXX`),
> 2. Add automated assertions in `backend/internal/server/regression_suite_test.go` and/or `tests/e2e_electron_runner.js`, and
> 3. Pass `bash scripts/run-regression-suite.sh` (`0` failures across Static Gates, 4-OS Cross-Compile, Go `-race` API Tests, and Headless Electron Desktop E2E) before packaging or pushing.

---

## Layer 1 — Static & Architecture Gates (`scripts/run-regression-suite.sh`)
- **TC-001**: Zero `window.prompt`, `window.confirm`, `window.alert`, or bare `prompt/confirm/alert` calls anywhere in `frontend/src/` (prevents silent Electron dialog failures).
- **TC-002**: TypeScript strict compilation (`tsc --noEmit` & Vite build) passes with zero type errors.
- **TC-003**: Lazy code-splitting gate — cold-boot entry JS bundle (`index-*.js`) MUST stay `< 450 KB` while `vendor-monaco` (~3.8 MB) and `vendor-xterm` (~320 KB) are split into separate on-demand chunks.
- **TC-004**: 4-OS Cross-Platform Compilation Gate — `CGO_ENABLED=0 go vet` and `go build` succeed cleanly for `windows/amd64` (Win32 ConPTY), `darwin/arm64`, `darwin/amd64`, and `linux/amd64`.

---

## Layer 2 — Go Native Core & API Regression Suite (`backend/internal/server/regression_suite_test.go`)
- **TC-010**: `/api/health` reports `"MASTERBRAIN Core"` and `/api/metrics` + `/api/system/gc` maintain Go Core active memory `< 30 MB`.
- **TC-011..018**: `POST /api/workspace/create-project` scaffolds complete projects across `java-maven`, `java-gradle`, `spring-boot` (with MySQL/Web/Lombok starters), `python-fastapi`, `go-mod`, `react-ts`, `rust-cargo`, `cpp-cmake`, and `empty`, initializes Git (`git init`), and switches active workspace root.
- **TC-020..022**: `POST /api/git/clone` clones a repository into target directory AND supports `pullIfExists: true` idempotent `git pull` on an existing clone; `GET/POST /api/git/config` reads and updates `user.name` / `user.email`.
- **TC-023..025**: `GET /api/git/blame` returns rich line-by-line blame (`hash`, `fullHash`, `author`, `email`, `time`, `dateStr`, `summary`) for committed lines, marks uncommitted modified lines (`uncommitted: true`), and gracefully handles untracked files without 400 errors.
- **TC-030..034**: `GET /api/maven/settings` & `POST /api/maven/init-settings` generate valid `settings.xml` (including Aliyun mirror & `<localRepository>`), `POST /api/workspace/state` persists Maven/JDK/Python/Git/Proxy paths, and `POST /api/run/stream` automatically injects `-s <settings.xml>`, `-Dmaven.repo.local=<repo>`, `-o`, `JAVA_HOME`, and `MAVEN_OPTS` into `mvn` executions.
- **TC-040..045**: `POST /api/db/parse-url` accurately parses `jdbc:mysql://...`, `mysql://...`, Go MySQL DSN `user:pass@tcp(host:port)/db`, MySQL CLI `mysql -h ... -P ... -u ... -p... db`, `jdbc:postgresql://...`, and `sqlite:///...`; `POST /api/db/connections` defaults driver to `mysql`.
- **TC-050..053**: `GET/POST/DELETE /api/run/configs` persists user Run/Debug Configurations and `POST /api/run/stream` streams real command output.
- **TC-060..065**: `GET /api/ai/providers` exposes verified `https://` `consoleUrl` / `webChatUrl` across all cloud & CLI providers; `POST /api/ai/models` pulls live models from upstream `/v1/models` HTTP endpoint and caches them; `DELETE /api/ai/providers` resets/deletes providers; `POST /api/system/open-url` validates HTTP(S) URLs and rejects unsafe schemes (`javascript:`, `file:`).
- **TC-070**: `/ws/terminal` real PTY WebSocket echoes interactive shell output and processes Backspace (`\x7f`) line-editing properly.
- **TC-075..078**: `/preview/<token>/<workspace-rel-path>` serves workspace HTML/CSS/JS/SVG assets (including directory `index.html` fallback) identically to WebStorm's built-in preview server, enforces `sessionToken` (`401` on invalid token), blocks `..` path traversal outside workspace root (`403`), and `/api/preview/raw` streams relative/absolute Markdown & image tab assets cleanly.
- **TC-079**: Seamless Dual-Check Auto-Updater & Atomic Session Snapshot — `POST /api/update/check` detects updates via BOTH semantic version (`new_version`) AND newer `buildTimestamp` when version is unchanged (`newer_build_timestamp`); `POST /api/update/download` verifies SHA-256 checksums into `~/.jetlite/updates/`; `GET/POST /api/workspace/session` atomically persists and restores `activeWorkspace`, `openTabs`, `cursorLine`, and unsaved `draftContent` with `.bak` crash recovery across updates.
- **TC-079b**: Isolated Test Config (`MASTERBRAIN_CONFIG_DIR`) & Recent Workspaces Dead-Path Pruning — `workspace.Manager` honors `MASTERBRAIN_CONFIG_DIR` so automated tests never pollute `~/.jetlite`, automatically prunes deleted directories from `recentWorkspaces`, and `DELETE /api/workspace/recent?path=...` (or `?all=true`) cleanly removes individual or all recent project entries.
- **TC-079c**: Multi-Repo Git Discovery, Safe-Directory & Sub-Repo Resolution — opening a multi-repo IntelliJ workspace with NO root `.git` but `.idea/vcs.xml` and multiple nested Git repos discovers all repositories (`isRepo: true`, `len(repos) == 2`), aggregates workspace-relative `workspaceFiles`, supports `POST /api/git/select-repo`, and auto-resolves owning sub-repo for `/api/git/blame` & `/api/git/diff`.
- **TC-079d**: IntelliJ Project Model, Compact Middle Packages & Auto-Compile — `/api/fs/tree?compact=true` collapses single-child Java package chains (`com.jd.intl.core.track`) even with `.DS_Store` noise; `/api/project/model` detects multi-module Maven/Gradle/Go projects, semantic `sources`/`resources`/`excluded` roots, `externalLibraries`, and `@SpringBootApplication` / `main()` run targets; `/api/project/compile` executes real builds and parses structured compiler error diagnostics.
- **TC-079e**: Full IntelliJ Maven/Gradle/JDK Migration & AI Desktop App Auth Sync — `POST /api/migrate/run` extracts `$USER_HOME$`-expanded `mavenHome`, `mavenSettingsPath`, `mavenLocalRepo` (including `<localRepository>` inside `settings.xml`), `mavenVmOptions`, and `mavenOffline` from IntelliJ `options/project.default.xml`, `workspace/*.xml`, and `.idea/workspace.xml` (plus auto-inherit on `POST /api/workspace/open`); `/api/ai/desktop-apps` & `/api/ai/desktop-sync` discover local authenticated CLIs & desktop apps without leaking raw secrets.
- **TC-079f**: Full IntelliJ / DataGrip Database Configuration Migration & Workspace Auto-Import — parses paired `dataSources.xml` + `dataSources.local.xml` (`<user-name>`, `<read-only>`, `<schema-mapping>`, `<secret-storage>`, MySQL `loadbalance://`, PostgreSQL `sslmode`, SQLite macros) across global IDE options, recent IntelliJ projects' `.idea/`, and sibling DataGrip configs; auto-imports `<workspace>/.idea/dataSources.xml` on `POST /api/workspace/open` and supports 1-click `POST /api/db/import-jetbrains`.

---

## Layer 3 — Real Desktop Electron DOM & Memory E2E Suite (`tests/e2e_electron_runner.js`)
- **TC-080**: Electron window boots `MASTERBRAIN` with zero `console.error` / uncaught `pageerror` exceptions and crisp `BrandLogo` SVG in MenuBar & Welcome Screen.
- **TC-081**: Dark Mode MenuBar & Chrome Gate — `.ide-menubar` computed background is dark (`rgb` channels `< 45`) in `darcula`, switches cleanly to light in `intellij-light`, and restores dark mode without any bright-white menu strip.
- **TC-082**: `File → New Project...` opens `NewProjectModal`, scaffolds a `Java Maven` project, opens `Main.java` in Monaco, and populates Maven Run Configurations.
- **TC-083**: `File → New File...` opens `NewItemModal` (never blocked `window.prompt`), creates a new source file, and opens it in a tab.
- **TC-084**: Clicking a Monaco gutter line number opens `[data-testid="git-line-blame-popover"]` showing author, timestamp, and commit summary.
- **TC-085**: `File → Settings...` opens `IntelliJSettingsModal` with searchable left tree and `Build Tools → Maven` (`Maven home`, `settings.xml`, `Local repository`).
- **TC-086**: Top-right Run Configuration widget opens `RunConfigModal`, creates and saves a custom Run Configuration, and selects it in the topbar.
- **TC-087**: `File → Get from Version Control...` opens `GitCloneModal`.
- **TC-088**: `Database → New Connection` lists `MySQL / MariaDB` (`mysql`) as `#1` first option & default selected driver, and pasting a `jdbc:mysql://...` URL auto-fills Host, Port, Database, Username, and Password.
- **TC-089**: `AI Hub` live model dropdown (`ai-model-dropdown-trigger`) opens searchable live/preset models list, and clicking `官网` (`ai-open-console-btn`) routes external `https://` URL to OS default browser handler (`shell:openExternal`).
- **TC-090**: `Terminal` opens XTerm cleanly, and clicking `×` on the last terminal tab closes the bottom terminal panel (`onClosePanel`) instead of respawning an undeletable tab.
- **TC-091**: Memory Footprint Gate — Total Private Working Set (`Go Core activeMB + Electron Private Working Set MB`) after GC trim stays `< 100 MB` on cold boot and zero console errors occur across all workflows.
- **TC-092**: Cyber-Minimalist Labeled Activity Docks & Categorized Feature Hub — left & right docks render explicit Chinese micro-labels (`.rail-label`), and clicking `[data-testid="topbar-feature-hub-btn"]` opens `[data-testid="feature-matrix-modal"]` with 25+ searchable, categorized IDE capabilities.
- **TC-093**: WebStorm & Markdown Live Preview Studio — opening `.md` renders JetBrains 3-mode switcher (`代码 | 分屏 | 预览`, `[data-testid="editor-preview-switcher"]`), split live Markdown preview (`[data-testid="markdown-live-preview"]`), collapsible `TOC` outline (`[data-testid="md-toc-sidebar"]`), and offline Mermaid SVG flowchart (`[data-testid="md-mermaid-diagram"]`); opening `.html` / clicking right-dock `预览` (`[data-testid="right-rail-webpreview-btn"]`) renders `[data-testid="webstorm-live-preview"]` with responsive viewport switcher (`[data-testid="preview-viewport-bar"]`) and sandboxed preview iframe (`[data-testid="webstorm-preview-iframe"]`).
- **TC-094**: Seamless Auto-Update Center, Modal Flexbox Alignment & Universal `Escape` Dismissal — StatusBar `[data-testid="status-update-btn"]` opens `[data-testid="update-center-modal"]` with single-row aligned `.modal-header`, displays dual `Version + BuildTimestamp` comparison & zero-data-loss guarantee, routes official download portal (`https://evergreen-8b.vercel.app/masterbrain`), verifies open tabs & active project are persisted to `/api/workspace/session`, and closes cleanly via `Escape`.
- **TC-095**: 3-Theme Ergonomics & Polar Light Selected-Row Contrast Gate — cycling through `darcula` → `islands-dark` → `intellij-light` applies `data-theme="intellij-light"` cleanly and ensures selected project/nav rows retain high-contrast readable text (`rgb` average `< 160`, never invisible white-on-light).
- **TC-096**: IntelliJ Compact Middle Packages, Project Model Banner, Build Project Action & AI Desktop Auth Sync Drawer — verifies nested Java packages compact cleanly despite `.DS_Store`, `@SpringBootApplication` run target auto-discovery, Project Model banner / Build button / Topbar Git branch widget rendering, and right-side AI Desktop Sync Drawer (`[data-testid="ai-desktop-sync-drawer"]`) + `免Key登录` mode toggle (`[data-testid="ai-mode-desktop-web"]`).
- **TC-097**: Database Panel 1-Click IntelliJ / DataGrip Import & Edit Connection UI — verifies clicking `[data-testid="db-import-jetbrains-btn"]` imports paired `.idea/dataSources.xml` + `.idea/dataSources.local.xml` into the connection dropdown and exposes `[data-testid="db-edit-conn-btn"]` for completing Keychain-backed passwords.





