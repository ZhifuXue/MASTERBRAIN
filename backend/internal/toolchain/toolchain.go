package toolchain

import (
	"bufio"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// ==================== MAVEN ====================

type MavenDependency struct {
	GroupID    string `json:"groupId"`
	ArtifactID string `json:"artifactId"`
	Version    string `json:"version"`
	Scope      string `json:"scope,omitempty"`
}

type MavenProject struct {
	PomPath      string            `json:"pomPath"`
	RelPath      string            `json:"relPath"`
	GroupID      string            `json:"groupId"`
	ArtifactID   string            `json:"artifactId"`
	Version      string            `json:"version"`
	Packaging    string            `json:"packaging"`
	Name         string            `json:"name"`
	Modules      []string          `json:"modules"`
	Properties   map[string]string `json:"properties"`
	Dependencies []MavenDependency `json:"dependencies"`
	Plugins      []string          `json:"plugins"`
	HasWrapper   bool              `json:"hasWrapper"`
	MavenBin     string            `json:"mavenBin"`
}

type pomXML struct {
	GroupID    string `xml:"groupId"`
	ArtifactID string `xml:"artifactId"`
	Version    string `xml:"version"`
	Packaging  string `xml:"packaging"`
	Name       string `xml:"name"`
	Parent     struct {
		GroupID    string `xml:"groupId"`
		ArtifactID string `xml:"artifactId"`
		Version    string `xml:"version"`
	} `xml:"parent"`
	Modules struct {
		Module []string `xml:"module"`
	} `xml:"modules"`
	Properties struct {
		Entries []struct {
			XMLName xml.Name
			Value   string `xml:",chardata"`
		} `xml:",any"`
	} `xml:"properties"`
	Dependencies struct {
		Dependency []struct {
			GroupID    string `xml:"groupId"`
			ArtifactID string `xml:"artifactId"`
			Version    string `xml:"version"`
			Scope      string `xml:"scope"`
		} `xml:"dependency"`
	} `xml:"dependencies"`
	Build struct {
		Plugins struct {
			Plugin []struct {
				GroupID    string `xml:"groupId"`
				ArtifactID string `xml:"artifactId"`
			} `xml:"plugin"`
		} `xml:"plugins"`
	} `xml:"build"`
}

func resolvePomProps(val string, props map[string]string) string {
	re := regexp.MustCompile(`\$\{([^}]+)\}`)
	return re.ReplaceAllStringFunc(val, func(m string) string {
		key := m[2 : len(m)-1]
		if v, ok := props[key]; ok {
			return v
		}
		return m
	})
}

func DetectMavenBin(root string) (string, bool) {
	wrapper := "mvnw"
	if runtime.GOOS == "windows" {
		wrapper = "mvnw.cmd"
	}
	if _, err := os.Stat(filepath.Join(root, wrapper)); err == nil {
		return filepath.Join(root, wrapper), true
	}
	if p, err := exec.LookPath("mvn"); err == nil {
		return p, false
	}
	return "mvn", false
}

func InspectMaven(root string) ([]MavenProject, error) {
	if root == "" {
		return []MavenProject{}, nil
	}
	mvnBin, hasWrapper := DetectMavenBin(root)
	var projects []MavenProject
	var parseOne func(pomPath string)
	seen := map[string]bool{}

	parseOne = func(pomPath string) {
		abs, err := filepath.Abs(pomPath)
		if err != nil || seen[abs] {
			return
		}
		data, err := os.ReadFile(abs)
		if err != nil {
			return
		}
		seen[abs] = true
		var p pomXML
		if err := xml.Unmarshal(data, &p); err != nil {
			return
		}
		gid := p.GroupID
		if gid == "" {
			gid = p.Parent.GroupID
		}
		ver := p.Version
		if ver == "" {
			ver = p.Parent.Version
		}
		pkg := p.Packaging
		if pkg == "" {
			pkg = "jar"
		}
		props := map[string]string{
			"project.version":    ver,
			"project.groupId":    gid,
			"project.artifactId": p.ArtifactID,
		}
		for _, e := range p.Properties.Entries {
			props[e.XMLName.Local] = strings.TrimSpace(e.Value)
		}
		var deps []MavenDependency
		for _, d := range p.Dependencies.Dependency {
			deps = append(deps, MavenDependency{
				GroupID:    resolvePomProps(d.GroupID, props),
				ArtifactID: resolvePomProps(d.ArtifactID, props),
				Version:    resolvePomProps(d.Version, props),
				Scope:      d.Scope,
			})
		}
		var plugins []string
		for _, pl := range p.Build.Plugins.Plugin {
			if pl.ArtifactID != "" {
				plugins = append(plugins, pl.ArtifactID)
			}
		}
		rel, _ := filepath.Rel(root, abs)
		name := p.Name
		if name == "" {
			name = p.ArtifactID
		}
		projects = append(projects, MavenProject{
			PomPath:      abs,
			RelPath:      filepath.ToSlash(rel),
			GroupID:      gid,
			ArtifactID:   p.ArtifactID,
			Version:      ver,
			Packaging:    pkg,
			Name:         name,
			Modules:      p.Modules.Module,
			Properties:   props,
			Dependencies: deps,
			Plugins:      plugins,
			HasWrapper:   hasWrapper,
			MavenBin:     mvnBin,
		})
		for _, mod := range p.Modules.Module {
			parseOne(filepath.Join(filepath.Dir(abs), mod, "pom.xml"))
		}
	}

	rootPom := filepath.Join(root, "pom.xml")
	if _, err := os.Stat(rootPom); err == nil {
		parseOne(rootPom)
	}
	// Always scan up to depth 2 for sibling/nested Maven modules (multi-repo IntelliJ workspaces!)
	if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") || e.Name() == "node_modules" || e.Name() == "target" || e.Name() == "build" {
				continue
			}
			subDir := filepath.Join(root, e.Name())
			cand := filepath.Join(subDir, "pom.xml")
			if _, err := os.Stat(cand); err == nil {
				parseOne(cand)
			} else if subEntries, err2 := os.ReadDir(subDir); err2 == nil {
				for _, se := range subEntries {
					if !se.IsDir() || strings.HasPrefix(se.Name(), ".") || se.Name() == "node_modules" || se.Name() == "target" || se.Name() == "build" {
						continue
					}
					cand2 := filepath.Join(subDir, se.Name(), "pom.xml")
					if _, err := os.Stat(cand2); err == nil {
						parseOne(cand2)
					}
				}
			}
		}
	}
	return projects, nil
}

// ==================== GRADLE ====================

type GradleProject struct {
	BuildFile    string   `json:"buildFile"`
	RelPath      string   `json:"relPath"`
	Name         string   `json:"name"`
	KotlinDSL    bool     `json:"kotlinDsl"`
	HasWrapper   bool     `json:"hasWrapper"`
	GradleBin    string   `json:"gradleBin"`
	Subprojects  []string `json:"subprojects"`
	Dependencies []string `json:"dependencies"`
	Tasks        []string `json:"tasks"`
}

func InspectGradle(root string) ([]GradleProject, error) {
	if root == "" {
		return []GradleProject{}, nil
	}
	gradleBin := "gradle"
	hasWrapper := false
	wrapper := "gradlew"
	if runtime.GOOS == "windows" {
		wrapper = "gradlew.bat"
	}
	if _, err := os.Stat(filepath.Join(root, wrapper)); err == nil {
		gradleBin = filepath.Join(root, wrapper)
		hasWrapper = true
	} else if p, err := exec.LookPath("gradle"); err == nil {
		gradleBin = p
	}

	var projects []GradleProject
	for _, fname := range []string{"build.gradle.kts", "build.gradle"} {
		cand := filepath.Join(root, fname)
		data, err := os.ReadFile(cand)
		if err != nil {
			continue
		}
		text := string(data)
		var deps []string
		reDep := regexp.MustCompile(`(?:implementation|api|testImplementation|runtimeOnly|compileOnly)\s*\(?\s*["']([^"']+)["']`)
		for _, m := range reDep.FindAllStringSubmatch(text, -1) {
			deps = append(deps, m[1])
		}
		var subs []string
		for _, sf := range []string{"settings.gradle.kts", "settings.gradle"} {
			if sb, err := os.ReadFile(filepath.Join(root, sf)); err == nil {
				reInc := regexp.MustCompile(`include\s*\(?\s*["']([^"']+)["']`)
				for _, m := range reInc.FindAllStringSubmatch(string(sb), -1) {
					subs = append(subs, m[1])
				}
			}
		}
		projects = append(projects, GradleProject{
			BuildFile:    cand,
			RelPath:      fname,
			Name:         filepath.Base(root),
			KotlinDSL:    strings.HasSuffix(fname, ".kts"),
			HasWrapper:   hasWrapper,
			GradleBin:    gradleBin,
			Subprojects:  subs,
			Dependencies: deps,
			Tasks:        []string{"clean", "build", "test", "assemble", "check", "dependencies"},
		})
		break
	}
	return projects, nil
}

// ==================== PYTHON ====================

type PythonEnv struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Version string `json:"version"`
	Kind    string `json:"kind"` // venv, conda, uv, system
	Active  bool   `json:"active"`
}

type PythonPackage struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type PythonProjectInfo struct {
	Environments   []PythonEnv     `json:"environments"`
	ActivePython   string          `json:"activePython"`
	HasPyproject   bool            `json:"hasPyproject"`
	HasReqTxt      bool            `json:"hasRequirements"`
	HasPytest      bool            `json:"hasPytest"`
	HasRuff        bool            `json:"hasRuff"`
	HasUv          bool            `json:"hasUv"`
	HasPoetry      bool            `json:"hasPoetry"`
	HasDjango      bool            `json:"hasDjango"`
	HasFastAPI     bool            `json:"hasFastapi"`
	HasFlask       bool            `json:"hasFlask"`
	HasJupyter     bool            `json:"hasJupyter"`
	DjangoManagePy string          `json:"djangoManagePy,omitempty"`
	DeclaredDeps   []string        `json:"declaredDeps"`
	InstalledPkgs  []PythonPackage `json:"installedPackages"`
}

func pythonVersion(bin string) string {
	if IsWindowsStoreStub(bin) {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "--version")
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func InspectPython(root string, preferredBin string) *PythonProjectInfo {
	info := &PythonProjectInfo{
		Environments:  []PythonEnv{},
		DeclaredDeps:  []string{},
		InstalledPkgs: []PythonPackage{},
	}
	seen := map[string]bool{}
	addEnv := func(name, path, kind string) {
		if path == "" || IsWindowsStoreStub(path) {
			return
		}
		abs, err := filepath.Abs(path)
		if err != nil || seen[abs] || IsWindowsStoreStub(abs) {
			return
		}
		if _, err := os.Stat(abs); err != nil {
			return
		}
		ver := pythonVersion(abs)
		if ver == "" {
			return
		}
		seen[abs] = true
		info.Environments = append(info.Environments, PythonEnv{
			Name: name, Path: abs, Version: ver, Kind: kind,
		})
	}

	// Check project virtualenvs
	venvDirs := []string{".venv", "venv", "env", ".env"}
	binSub := "bin/python"
	condaBinSub := filepath.Join("bin", "python")
	if runtime.GOOS == "windows" {
		binSub = `Scripts\python.exe`
		condaBinSub = "python.exe"
	}
	if root != "" {
		for _, vd := range venvDirs {
			addEnv("Project "+vd, filepath.Join(root, vd, binSub), "venv")
		}
		if _, err := os.Stat(filepath.Join(root, "manage.py")); err == nil {
			info.HasDjango = true
			info.DjangoManagePy = filepath.Join(root, "manage.py")
		}
	}
	if condaPrefix := os.Getenv("CONDA_PREFIX"); condaPrefix != "" {
		addEnv("Conda ("+filepath.Base(condaPrefix)+")", filepath.Join(condaPrefix, condaBinSub), "conda")
	}
	// Scan Conda, Poetry, and Pyenv environments (PyCharm Pro parity)
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		for _, cBase := range []string{
			filepath.Join(home, "miniconda3", "envs"),
			filepath.Join(home, "anaconda3", "envs"),
			filepath.Join(home, "miniforge3", "envs"),
			filepath.Join(home, "mambaforge", "envs"),
			filepath.Join(home, "opt", "anaconda3", "envs"),
		} {
			if entries, e := os.ReadDir(cBase); e == nil {
				for idx, en := range entries {
					if idx >= 12 || !en.IsDir() {
						continue
					}
					addEnv("Conda ("+en.Name()+")", filepath.Join(cBase, en.Name(), condaBinSub), "conda")
				}
			}
		}
		for _, pBase := range []string{
			filepath.Join(home, ".cache", "pypoetry", "virtualenvs"),
			filepath.Join(home, "Library", "Caches", "pypoetry", "virtualenvs"),
		} {
			if entries, e := os.ReadDir(pBase); e == nil {
				for idx, en := range entries {
					if idx >= 10 || !en.IsDir() {
						continue
					}
					addEnv("Poetry ("+en.Name()+")", filepath.Join(pBase, en.Name(), binSub), "poetry")
				}
			}
		}
		pyenvDir := filepath.Join(home, ".pyenv", "versions")
		if entries, e := os.ReadDir(pyenvDir); e == nil {
			for idx, en := range entries {
				if idx >= 10 || !en.IsDir() {
					continue
				}
				addEnv("Pyenv "+en.Name(), filepath.Join(pyenvDir, en.Name(), binSub), "pyenv")
			}
		}
	}
	for _, cand := range []string{"python3", "python"} {
		if p, err := exec.LookPath(cand); err == nil && !IsWindowsStoreStub(p) {
			addEnv("System "+cand, p, "system")
		}
	}

	if preferredBin != "" {
		info.ActivePython = preferredBin
	} else if len(info.Environments) > 0 {
		info.ActivePython = info.Environments[0].Path
	}
	for i := range info.Environments {
		if info.Environments[i].Path == info.ActivePython {
			info.Environments[i].Active = true
		}
	}

	markFramework := func(dep string) {
		low := strings.ToLower(strings.TrimSpace(dep))
		switch {
		case strings.HasPrefix(low, "django"):
			info.HasDjango = true
		case strings.HasPrefix(low, "fastapi"):
			info.HasFastAPI = true
		case strings.HasPrefix(low, "flask"):
			info.HasFlask = true
		case strings.HasPrefix(low, "pytest"):
			info.HasPytest = true
		case strings.HasPrefix(low, "jupyter"), strings.HasPrefix(low, "notebook"), strings.HasPrefix(low, "ipykernel"):
			info.HasJupyter = true
		}
	}

	if root != "" {
		if _, err := os.Stat(filepath.Join(root, "poetry.lock")); err == nil {
			info.HasPoetry = true
		}
		reqPath := filepath.Join(root, "requirements.txt")
		if b, err := os.ReadFile(reqPath); err == nil {
			info.HasReqTxt = true
			for _, line := range strings.Split(string(b), "\n") {
				line = strings.TrimSpace(line)
				if line != "" && !strings.HasPrefix(line, "#") && !strings.HasPrefix(line, "-") {
					info.DeclaredDeps = append(info.DeclaredDeps, line)
					markFramework(line)
				}
			}
		}
		pyprojPath := filepath.Join(root, "pyproject.toml")
		if b, err := os.ReadFile(pyprojPath); err == nil {
			info.HasPyproject = true
			re := regexp.MustCompile(`"([A-Za-z0-9_.\-]+(?:[<>=!~][^"]*)?)"`)
			text := string(b)
			if strings.Contains(text, "[tool.poetry]") {
				info.HasPoetry = true
			}
			if idx := strings.Index(text, "dependencies"); idx >= 0 {
				snippet := text[idx:]
				if end := strings.Index(snippet, "]"); end > 0 {
					for _, m := range re.FindAllStringSubmatch(snippet[:end], -1) {
						info.DeclaredDeps = append(info.DeclaredDeps, m[1])
						markFramework(m[1])
					}
				}
			}
		}
		// Check for any .ipynb notebook files in top 2 levels
		if entries, e := os.ReadDir(root); e == nil {
			for _, en := range entries {
				if !en.IsDir() && strings.HasSuffix(strings.ToLower(en.Name()), ".ipynb") {
					info.HasJupyter = true
					break
				}
			}
		}
	}

	if _, err := exec.LookPath("uv"); err == nil {
		info.HasUv = true
	}
	if _, err := exec.LookPath("poetry"); err == nil {
		info.HasPoetry = true
	}
	if _, err := exec.LookPath("ruff"); err == nil {
		info.HasRuff = true
	}
	if info.ActivePython != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, info.ActivePython, "-m", "pip", "list", "--format=json").Output()
		if err == nil {
			var pkgs []PythonPackage
			if json.Unmarshal(out, &pkgs) == nil {
				info.InstalledPkgs = pkgs
				for _, pk := range pkgs {
					markFramework(pk.Name)
					if strings.EqualFold(pk.Name, "ruff") {
						info.HasRuff = true
					}
				}
			}
		}
	}
	return info
}

// ==================== WEBSTORM / NODE.JS / NPM INSPECTOR ====================

type NodeProjectInfo struct {
	PackageJSONPath string            `json:"packageJsonPath"`
	RelPath         string            `json:"relPath"`
	Name            string            `json:"name"`
	Version         string            `json:"version"`
	PackageManager  string            `json:"packageManager"` // npm, pnpm, yarn, bun
	Framework       string            `json:"framework,omitempty"`
	Scripts         map[string]string `json:"scripts"`
	Dependencies    map[string]string `json:"dependencies"`
	DevDependencies map[string]string `json:"devDependencies"`
	HasTypeScript   bool              `json:"hasTypeScript"`
	HasVitest       bool              `json:"hasVitest"`
	HasJest         bool              `json:"hasJest"`
	HasESLint       bool              `json:"hasEslint"`
	HasPrettier     bool              `json:"hasPrettier"`
}

func InspectNode(root string) []NodeProjectInfo {
	if root == "" {
		return []NodeProjectInfo{}
	}
	var out []NodeProjectInfo
	seen := map[string]bool{}
	inspectOne := func(pkgPath string) {
		abs, err := filepath.Abs(pkgPath)
		if err != nil || seen[abs] {
			return
		}
		b, err := os.ReadFile(abs)
		if err != nil {
			return
		}
		var raw struct {
			Name            string            `json:"name"`
			Version         string            `json:"version"`
			Scripts         map[string]string `json:"scripts"`
			Dependencies    map[string]string `json:"dependencies"`
			DevDependencies map[string]string `json:"devDependencies"`
		}
		if json.Unmarshal(b, &raw) != nil {
			return
		}
		seen[abs] = true
		dir := filepath.Dir(abs)
		pm := "npm"
		if _, err := os.Stat(filepath.Join(dir, "pnpm-lock.yaml")); err == nil {
			pm = "pnpm"
		} else if _, err := os.Stat(filepath.Join(dir, "yarn.lock")); err == nil {
			pm = "yarn"
		} else if _, err := os.Stat(filepath.Join(dir, "bun.lockb")); err == nil {
			pm = "bun"
		} else if _, err := os.Stat(filepath.Join(dir, "bun.lock")); err == nil {
			pm = "bun"
		}
		if raw.Scripts == nil {
			raw.Scripts = map[string]string{}
		}
		if raw.Dependencies == nil {
			raw.Dependencies = map[string]string{}
		}
		if raw.DevDependencies == nil {
			raw.DevDependencies = map[string]string{}
		}
		hasDep := func(k string) bool {
			if _, ok := raw.Dependencies[k]; ok {
				return true
			}
			_, ok := raw.DevDependencies[k]
			return ok
		}
		fw := ""
		switch {
		case hasDep("next"):
			fw = "Next.js"
		case hasDep("nuxt"):
			fw = "Nuxt"
		case hasDep("@angular/core"):
			fw = "Angular"
		case hasDep("vue"):
			fw = "Vue"
		case hasDep("svelte"):
			fw = "Svelte"
		case hasDep("react"):
			fw = "React"
		case hasDep("@nestjs/core"):
			fw = "NestJS"
		case hasDep("express"):
			fw = "Express"
		case hasDep("vite"):
			fw = "Vite"
		}
		_, hasTSConfig := os.Stat(filepath.Join(dir, "tsconfig.json"))
		rel, _ := filepath.Rel(root, abs)
		name := raw.Name
		if name == "" {
			name = filepath.Base(dir)
		}
		out = append(out, NodeProjectInfo{
			PackageJSONPath: abs,
			RelPath:         filepath.ToSlash(rel),
			Name:            name,
			Version:         raw.Version,
			PackageManager:  pm,
			Framework:       fw,
			Scripts:         raw.Scripts,
			Dependencies:    raw.Dependencies,
			DevDependencies: raw.DevDependencies,
			HasTypeScript:   hasTSConfig == nil || hasDep("typescript"),
			HasVitest:       hasDep("vitest"),
			HasJest:         hasDep("jest"),
			HasESLint:       hasDep("eslint"),
			HasPrettier:     hasDep("prettier"),
		})
	}

	if _, err := os.Stat(filepath.Join(root, "package.json")); err == nil {
		inspectOne(filepath.Join(root, "package.json"))
	}
	if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") || e.Name() == "node_modules" || e.Name() == "dist" || e.Name() == "build" || e.Name() == "target" {
				continue
			}
			cand := filepath.Join(root, e.Name(), "package.json")
			if _, err := os.Stat(cand); err == nil {
				inspectOne(cand)
			}
		}
	}
	return out
}

// ==================== RUN CONFIGS & STREAMING TASK RUNNER ====================

type RunConfig struct {
	ID      string            `json:"id"`
	Name    string            `json:"name"`
	Type    string            `json:"type"` // "shell", "maven", "python", "pytest", "java"
	Command string            `json:"command"`
	Args    []string          `json:"args"`
	Cwd     string            `json:"cwd,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	Source  string            `json:"source,omitempty"` // "user", "idea"
}

type RunnerManager struct {
	mu         sync.Mutex
	configPath string
	running    map[string]context.CancelFunc
}

func NewRunnerManager(configDir string) *RunnerManager {
	return &RunnerManager{
		configPath: filepath.Join(configDir, "runconfigs.json"),
		running:    make(map[string]context.CancelFunc),
	}
}

func (rm *RunnerManager) ListConfigs(workspaceRoot string) []RunConfig {
	var all []RunConfig
	if b, err := os.ReadFile(rm.configPath); err == nil {
		_ = json.Unmarshal(b, &all)
	}
	// Also import .idea/runConfigurations/*.xml & .run/*.run.xml
	if workspaceRoot != "" {
		dirs := []string{
			filepath.Join(workspaceRoot, ".idea", "runConfigurations"),
			filepath.Join(workspaceRoot, ".run"),
		}
		for _, d := range dirs {
			entries, err := os.ReadDir(d)
			if err != nil {
				continue
			}
			for _, e := range entries {
				if !strings.HasSuffix(e.Name(), ".xml") {
					continue
				}
				b, err := os.ReadFile(filepath.Join(d, e.Name()))
				if err != nil {
					continue
				}
				if rc := parseIdeaRunConfig(string(b), workspaceRoot); rc != nil {
					all = append(all, *rc)
				}
			}
		}
	}
	return all
}

func parseIdeaRunConfig(xmlStr, workspaceRoot string) *RunConfig {
	cfgTag := xmlStr
	if cm := regexp.MustCompile(`<configuration\b[^>]*>`).FindString(xmlStr); cm != "" {
		cfgTag = cm
	}
	nameM := regexp.MustCompile(`name="([^"]+)"`).FindStringSubmatch(cfgTag)
	typeM := regexp.MustCompile(`type="([^"]+)"`).FindStringSubmatch(cfgTag)
	if nameM == nil {
		return nil
	}
	rc := &RunConfig{
		ID:     "idea-" + nameM[1],
		Name:   nameM[1],
		Type:   "shell",
		Cwd:    workspaceRoot,
		Source: "idea",
	}
	t := ""
	if typeM != nil {
		t = strings.ToLower(typeM[1])
	}
	switch {
	case strings.Contains(t, "maven"):
		rc.Type = "maven"
		rc.Command = "mvn"
		if m := regexp.MustCompile(`name="goals"\s+value="([^"]+)"`).FindStringSubmatch(xmlStr); m != nil {
			rc.Args = strings.Fields(m[1])
		} else {
			rc.Args = []string{"test"}
		}
	case strings.Contains(t, "python"):
		rc.Type = "python"
		rc.Command = "python3"
		if m := regexp.MustCompile(`name="SCRIPT_NAME"\s+value="([^"]+)"`).FindStringSubmatch(xmlStr); m != nil {
			script := strings.ReplaceAll(m[1], "$PROJECT_DIR$", workspaceRoot)
			rc.Args = []string{script}
		}
	case strings.Contains(t, "application"):
		rc.Type = "java"
		rc.Command = "java"
		if m := regexp.MustCompile(`name="MAIN_CLASS_NAME"\s+value="([^"]+)"`).FindStringSubmatch(xmlStr); m != nil {
			rc.Args = []string{m[1]}
		}
	default:
		if m := regexp.MustCompile(`name="SCRIPT_TEXT"\s+value="([^"]+)"`).FindStringSubmatch(xmlStr); m != nil {
			rc.Command = m[1]
		}
	}
	return rc
}

func (rm *RunnerManager) SaveConfig(cfg RunConfig) ([]RunConfig, error) {
	if cfg.ID == "" {
		cfg.ID = fmt.Sprintf("rc-%d", time.Now().UnixNano())
	}
	cfg.Source = "user"
	var list []RunConfig
	if b, err := os.ReadFile(rm.configPath); err == nil {
		_ = json.Unmarshal(b, &list)
	}
	found := false
	for i := range list {
		if list[i].ID == cfg.ID {
			list[i] = cfg
			found = true
			break
		}
	}
	if !found {
		list = append(list, cfg)
	}
	b, _ := json.MarshalIndent(list, "", "  ")
	if err := os.WriteFile(rm.configPath, b, 0644); err != nil {
		return nil, err
	}
	return list, nil
}

func (rm *RunnerManager) DeleteConfig(id string) error {
	var list, kept []RunConfig
	if b, err := os.ReadFile(rm.configPath); err == nil {
		_ = json.Unmarshal(b, &list)
	}
	for _, c := range list {
		if c.ID != id {
			kept = append(kept, c)
		}
	}
	b, _ := json.MarshalIndent(kept, "", "  ")
	return os.WriteFile(rm.configPath, b, 0644)
}

func (rm *RunnerManager) StopTask(taskID string) bool {
	rm.mu.Lock()
	cancel, ok := rm.running[taskID]
	rm.mu.Unlock()
	if ok {
		cancel()
		return true
	}
	return false
}

// StreamExec runs a command and streams stdout/stderr lines via SSE!
func (rm *RunnerManager) StreamExec(w http.ResponseWriter, r *http.Request, taskID, cwd, command string, args []string, envMap map[string]string) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	sendEvent := func(evt, data string) {
		payload, _ := json.Marshal(map[string]string{"type": evt, "data": data})
		fmt.Fprintf(w, "data: %s\n\n", payload)
		flusher.Flush()
	}

	ctx, cancel := context.WithCancel(r.Context())
	if taskID == "" {
		taskID = fmt.Sprintf("task-%d", time.Now().UnixNano())
	}
	rm.mu.Lock()
	rm.running[taskID] = cancel
	rm.mu.Unlock()
	defer func() {
		cancel()
		rm.mu.Lock()
		delete(rm.running, taskID)
		rm.mu.Unlock()
	}()

	sendEvent("start", taskID)

	var cmd *exec.Cmd
	if len(args) == 0 && (strings.Contains(command, " ") || strings.Contains(command, "|") || strings.Contains(command, "&&")) {
		if runtime.GOOS == "windows" {
			cmd = exec.CommandContext(ctx, "cmd.exe", "/C", command)
		} else {
			cmd = exec.CommandContext(ctx, "/bin/sh", "-c", command)
		}
	} else {
		resolvedBin, resolvedArgs := ResolveExecutable(command, args)
		cmd = exec.CommandContext(ctx, resolvedBin, resolvedArgs...)
	}
	if cwd != "" {
		if st, err := os.Stat(cwd); err == nil && st.IsDir() {
			cmd.Dir = cwd
		}
	}
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
	for k, v := range envMap {
		cmd.Env = append(cmd.Env, k+"="+v)
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		sendEvent("error", err.Error())
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		sendEvent("error", err.Error())
		return
	}

	startTime := time.Now()
	sendEvent("info", fmt.Sprintf("$ %s %s\n", command, strings.Join(args, " ")))
	if err := cmd.Start(); err != nil {
		sendEvent("error", "Failed to start: "+err.Error())
		sendEvent("exit", "1")
		return
	}

	var mu sync.Mutex
	var wg sync.WaitGroup
	streamPipe := func(rd io.Reader, kind string) {
		defer wg.Done()
		sc := bufio.NewScanner(rd)
		sc.Buffer(make([]byte, 32*1024), 4*1024*1024)
		for sc.Scan() {
			line := strings.TrimRight(sc.Text(), "\r")
			mu.Lock()
			sendEvent(kind, line+"\n")
			mu.Unlock()
		}
	}
	wg.Add(2)
	go streamPipe(stdout, "stdout")
	go streamPipe(stderr, "stderr")
	wg.Wait()

	err = cmd.Wait()
	code := 0
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			code = exitErr.ExitCode()
		} else {
			code = 1
		}
	}
	sendEvent("info", fmt.Sprintf("\nProcess finished with exit code %d (%dms)\n", code, time.Since(startTime).Milliseconds()))
	sendEvent("exit", strconv.Itoa(code))
}

// ==================== LSP BRIDGE ====================

type LSPServerStatus struct {
	Language  string   `json:"language"`
	Name      string   `json:"name"`
	Command   string   `json:"command"`
	Args      []string `json:"args"`
	Installed bool     `json:"installed"`
	Path      string   `json:"path,omitempty"`
}

func DetectLSPServers() []LSPServerStatus {
	candidates := []LSPServerStatus{
		{Language: "java", Name: "Eclipse JDTLS (Java)", Command: "jdtls", Args: []string{}},
		{Language: "python", Name: "Pyright (Python)", Command: "pyright-langserver", Args: []string{"--stdio"}},
		{Language: "python", Name: "BasedPyright (Python)", Command: "basedpyright-langserver", Args: []string{"--stdio"}},
		{Language: "python", Name: "Ruff LSP (Python Lint/Format)", Command: "ruff", Args: []string{"server"}},
		{Language: "typescript", Name: "TypeScript Language Server", Command: "typescript-language-server", Args: []string{"--stdio"}},
		{Language: "go", Name: "gopls (Go)", Command: "gopls", Args: []string{"serve"}},
		{Language: "rust", Name: "rust-analyzer (Rust)", Command: "rust-analyzer", Args: []string{}},
	}
	for i := range candidates {
		if p, err := exec.LookPath(candidates[i].Command); err == nil {
			candidates[i].Installed = true
			candidates[i].Path = p
		}
	}
	return candidates
}

// BridgeLSP connects a WebSocket client directly to an external stdio LSP server using JSON-RPC framing.
func BridgeLSP(ws *websocket.Conn, command string, args []string, cwd string) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	cmd := exec.CommandContext(ctx, command, args...)
	if cwd != "" {
		cmd.Dir = cwd
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	defer func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}()

	// LSP stdout -> WebSocket
	go func() {
		rd := bufio.NewReader(stdout)
		for {
			contentLen := 0
			for {
				line, err := rd.ReadString('\n')
				if err != nil {
					cancel()
					return
				}
				line = strings.TrimSpace(line)
				if line == "" {
					break
				}
				if strings.HasPrefix(strings.ToLower(line), "content-length:") {
					val := strings.TrimSpace(line[len("content-length:"):])
					contentLen, _ = strconv.Atoi(val)
				}
			}
			if contentLen <= 0 {
				continue
			}
			body := make([]byte, contentLen)
			if _, err := io.ReadFull(rd, body); err != nil {
				cancel()
				return
			}
			if err := ws.WriteMessage(websocket.TextMessage, body); err != nil {
				cancel()
				return
			}
		}
	}()

	// WebSocket -> LSP stdin
	for {
		_, msg, err := ws.ReadMessage()
		if err != nil {
			return nil
		}
		header := fmt.Sprintf("Content-Length: %d\r\n\r\n", len(msg))
		if _, err := stdin.Write([]byte(header)); err != nil {
			return err
		}
		if _, err := stdin.Write(msg); err != nil {
			return err
		}
	}
}

// ==================== INTELLIJ MAVEN & BUILD SETTINGS INSPECTOR ====================

type MavenSettingsInfo struct {
	DetectedMavenBin     string `json:"detectedMavenBin"`
	DetectedMavenHome    string `json:"detectedMavenHome"`
	InferredMavenHome    string `json:"inferredMavenHome,omitempty"`
	MavenVersion         string `json:"mavenVersion"`
	DefaultSettingsPath  string `json:"defaultSettingsPath"`
	EffectiveSettings    string `json:"effectiveSettings"`
	SettingsExists       bool   `json:"settingsExists"`
	DefaultLocalRepo     string `json:"defaultLocalRepo"`
	EffectiveLocalRepo   string `json:"effectiveLocalRepo"`
	ParsedRepoFromXML    string `json:"parsedRepoFromXml,omitempty"`
	DetectedJavaHome     string `json:"detectedJavaHome"`
	DetectedJavaVersion  string `json:"detectedJavaVersion"`
	DetectedGitBin       string `json:"detectedGitBin"`
	DetectedGitVersion   string `json:"detectedGitVersion"`
	DefaultGradleUserDir string `json:"defaultGradleUserDir"`
}

// ExtractCleanVersionLine strips JDK 21-24 WARNING / Picked up / JVM banner noise
// and returns the actual version line (e.g. "Apache Maven 3.9.9" or "openjdk version \"21.0.5\"").
func ExtractCleanVersionLine(raw string, preferredSubstrings ...string) string {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	var clean []string
	for _, ln := range lines {
		s := strings.TrimSpace(ln)
		if s == "" {
			continue
		}
		lower := strings.ToLower(s)
		if strings.HasPrefix(lower, "warning:") ||
			strings.HasPrefix(lower, "note:") ||
			strings.HasPrefix(lower, "picked up ") ||
			strings.Contains(lower, "restricted method") ||
			strings.Contains(lower, "will be blocked in a future release") ||
			strings.Contains(lower, "enable-native-access") ||
			strings.Contains(lower, "server vm warning") {
			continue
		}
		clean = append(clean, s)
	}
	for _, pref := range preferredSubstrings {
		lp := strings.ToLower(pref)
		for _, s := range clean {
			if strings.Contains(strings.ToLower(s), lp) {
				return s
			}
		}
	}
	if len(clean) > 0 {
		return clean[0]
	}
	return ""
}

func inferMavenHomeFromAncestor(p string) string {
	cur := strings.TrimSpace(p)
	if cur == "" {
		return ""
	}
	cur = filepath.Clean(filepath.FromSlash(cur))
	for i := 0; i < 4; i++ {
		for _, rel := range []string{
			filepath.Join("bin", "mvn"),
			filepath.Join("bin", "mvn.cmd"),
			filepath.Join("bin", "mvn.bat"),
		} {
			if st, err := os.Stat(filepath.Join(cur, rel)); err == nil && !st.IsDir() {
				return cur
			}
		}
		parent := filepath.Dir(cur)
		if parent == cur || parent == "" || parent == "." || parent == string(filepath.Separator) {
			break
		}
		cur = parent
	}
	return ""
}

func ResolveMavenExecutable(workspaceRoot, customMavenHome string) string {
	if mh := strings.TrimSpace(customMavenHome); mh != "" {
		mh = filepath.Clean(filepath.FromSlash(mh))
		// Allow user to point either to Maven Home folder OR directly to mvn / mvn.cmd executable
		if st, err := os.Stat(mh); err == nil && !st.IsDir() {
			return mh
		}
		cands := []string{
			filepath.Join(mh, "bin", "mvn"),
			filepath.Join(mh, "bin", "mvn.cmd"),
			filepath.Join(mh, "bin", "mvn.bat"),
		}
		for _, c := range cands {
			if st, err := os.Stat(c); err == nil && !st.IsDir() {
				return c
			}
		}
	}
	bin, _ := DetectMavenBin(workspaceRoot)
	return bin
}

func InspectMavenSettings(workspaceRoot, customMavenHome, customSettingsPath, customLocalRepo, customJavaHome, customGitBin string) MavenSettingsInfo {
	home, _ := os.UserHomeDir()
	m2Dir := filepath.Join(home, ".m2")
	defSettings := filepath.Join(m2Dir, "settings.xml")
	defRepo := filepath.Join(m2Dir, "repository")

	effSettings := strings.TrimSpace(customSettingsPath)
	if effSettings == "" {
		effSettings = defSettings
	} else {
		effSettings = filepath.Clean(filepath.FromSlash(effSettings))
	}

	settingsExists := false
	parsedRepo := ""
	if b, err := os.ReadFile(effSettings); err == nil {
		settingsExists = true
		var parsed struct {
			LocalRepository string `xml:"localRepository"`
		}
		if xml.Unmarshal(b, &parsed) == nil && strings.TrimSpace(parsed.LocalRepository) != "" {
			parsedRepo = strings.TrimSpace(parsed.LocalRepository)
			parsedRepo = strings.ReplaceAll(parsedRepo, "${user.home}", home)
		}
	}

	effRepo := strings.TrimSpace(customLocalRepo)
	if effRepo == "" {
		if parsedRepo != "" {
			effRepo = parsedRepo
		} else {
			effRepo = defRepo
		}
	}

	inferredMavenHome := inferMavenHomeFromAncestor(effRepo)
	if inferredMavenHome == "" {
		inferredMavenHome = inferMavenHomeFromAncestor(effSettings)
	}

	effectiveCustomHome := strings.TrimSpace(customMavenHome)
	if effectiveCustomHome == "" && inferredMavenHome != "" {
		effectiveCustomHome = inferredMavenHome
	}

	mvnBin := ResolveMavenExecutable(workspaceRoot, effectiveCustomHome)
	mvnHome := strings.TrimSpace(effectiveCustomHome)
	if mvnHome == "" && mvnBin != "" && filepath.IsAbs(mvnBin) {
		// e.g. /usr/share/maven/bin/mvn -> /usr/share/maven
		mvnHome = filepath.Dir(filepath.Dir(mvnBin))
	}
	mvnVer := ""
	if mvnBin != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		out, err := exec.CommandContext(ctx, mvnBin, "-version").CombinedOutput()
		cancel()
		if err == nil {
			mvnVer = ExtractCleanVersionLine(string(out), "Apache Maven", "Maven")
		}
	}

	javaHome := strings.TrimSpace(customJavaHome)
	if javaHome == "" {
		javaHome = os.Getenv("JAVA_HOME")
	}
	javaBin := "java"
	if javaHome != "" {
		cand := filepath.Join(javaHome, "bin", "java")
		if runtime.GOOS == "windows" {
			cand += ".exe"
		}
		if _, err := os.Stat(cand); err == nil {
			javaBin = cand
		}
	} else if p, err := exec.LookPath("java"); err == nil {
		javaHome = filepath.Dir(filepath.Dir(p))
		javaBin = p
	}
	javaVer := ""
	{
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		out, err := exec.CommandContext(ctx, javaBin, "-version").CombinedOutput()
		cancel()
		if err == nil {
			javaVer = ExtractCleanVersionLine(string(out), "openjdk version", "java version", "version")
		}
	}

	gitBin := strings.TrimSpace(customGitBin)
	if gitBin == "" {
		if p, err := exec.LookPath("git"); err == nil {
			gitBin = p
		} else {
			gitBin = "git"
		}
	}
	gitVer := ""
	{
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		out, err := exec.CommandContext(ctx, gitBin, "--version").CombinedOutput()
		cancel()
		if err == nil {
			gitVer = strings.TrimSpace(string(out))
		}
	}

	return MavenSettingsInfo{
		DetectedMavenBin:     mvnBin,
		DetectedMavenHome:    mvnHome,
		InferredMavenHome:    inferredMavenHome,
		MavenVersion:         mvnVer,
		DefaultSettingsPath:  defSettings,
		EffectiveSettings:    effSettings,
		SettingsExists:       settingsExists,
		DefaultLocalRepo:     defRepo,
		EffectiveLocalRepo:   effRepo,
		ParsedRepoFromXML:    parsedRepo,
		DetectedJavaHome:     javaHome,
		DetectedJavaVersion:  javaVer,
		DetectedGitBin:       gitBin,
		DetectedGitVersion:   gitVer,
		DefaultGradleUserDir: filepath.Join(home, ".gradle"),
	}
}

func EnsureMavenSettingsXML(targetPath string, localRepo string, useAliyunMirror bool) (string, error) {
	home, _ := os.UserHomeDir()
	p := strings.TrimSpace(targetPath)
	if p == "" {
		p = filepath.Join(home, ".m2", "settings.xml")
	} else {
		p = filepath.Clean(filepath.FromSlash(p))
	}
	if _, err := os.Stat(p); err == nil {
		return p, nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		return "", err
	}
	repoTag := ""
	if strings.TrimSpace(localRepo) != "" {
		repoTag = fmt.Sprintf("  <localRepository>%s</localRepository>\n", strings.TrimSpace(localRepo))
	}
	mirrorBlock := `  <mirrors>
    <!-- Maven Central Direct (uncomment Aliyun mirror if in mainland China) -->
  </mirrors>`
	if useAliyunMirror {
		mirrorBlock = `  <mirrors>
    <mirror>
      <id>aliyunmaven</id>
      <mirrorOf>central</mirrorOf>
      <name>阿里云公共仓库</name>
      <url>https://maven.aliyun.com/repository/public</url>
    </mirror>
  </mirrors>`
	}
	xmlContent := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<settings xmlns="http://maven.apache.org/SETTINGS/1.2.0"
          xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
          xsi:schemaLocation="http://maven.apache.org/SETTINGS/1.2.0 https://maven.apache.org/xsd/settings-1.2.0.xsd">
%s%s
</settings>
`, repoTag, mirrorBlock)
	if err := os.WriteFile(p, []byte(xmlContent), 0644); err != nil {
		return "", err
	}
	return p, nil
}
