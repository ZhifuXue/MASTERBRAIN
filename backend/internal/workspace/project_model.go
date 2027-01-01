package workspace

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"jetlite-core/internal/sysproc"
)

type ProjectModule struct {
	Name          string   `json:"name"`
	RelPath       string   `json:"relPath"`
	AbsPath       string   `json:"absPath"`
	Kind          string   `json:"kind"` // "maven", "gradle", "go", "python", "node", "rust", "idea"
	BuildFile     string   `json:"buildFile,omitempty"`
	GroupID       string   `json:"groupId,omitempty"`
	ArtifactID    string   `json:"artifactId,omitempty"`
	Version       string   `json:"version,omitempty"`
	Packaging     string   `json:"packaging,omitempty"`
	SourceRoots   []string `json:"sourceRoots,omitempty"`
	ResourceRoots []string `json:"resourceRoots,omitempty"`
	TestRoots     []string `json:"testRoots,omitempty"`
	TestResRoots  []string `json:"testResourceRoots,omitempty"`
	ExcludedDirs  []string `json:"excludedDirs,omitempty"`
}

type DiscoveredRunTarget struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"` // "spring-boot", "java-main", "maven", "gradle", "go", "python", "node"
	Module    string   `json:"module,omitempty"`
	MainClass string   `json:"mainClass,omitempty"`
	FilePath  string   `json:"filePath,omitempty"`
	RelPath   string   `json:"relPath,omitempty"`
	Command   string   `json:"command"`
	Args      []string `json:"args"`
	Cwd       string   `json:"cwd,omitempty"`
}

type ExternalLibrary struct {
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
	Scope   string `json:"scope,omitempty"`
	Kind    string `json:"kind"` // "maven", "gradle", "python", "node", "go"
}

type ProjectModel struct {
	WorkspaceRoot     string                `json:"workspaceRoot"`
	PrimaryKind       string                `json:"primaryKind"`
	Summary           string                `json:"summary"`
	Modules           []ProjectModule       `json:"modules"`
	DirectoryRoles    map[string]string     `json:"directoryRoles"` // workspace relPath -> role
	ModuleBadges      map[string]string     `json:"moduleBadges"`   // workspace relPath -> short badge
	RunTargets        []DiscoveredRunTarget `json:"runTargets"`
	ExternalLibraries []ExternalLibrary     `json:"externalLibraries"`
	BuildCommand      []string              `json:"buildCommand,omitempty"`
	BuildCwd          string                `json:"buildCwd,omitempty"`
	AutoCompileReady  bool                  `json:"autoCompileReady"`
}

type CompileDiagnostic struct {
	Path     string `json:"path"`
	RelPath  string `json:"relPath"`
	Line     int    `json:"line"`
	Column   int    `json:"column"`
	Severity string `json:"severity"` // "error" | "warning"
	Message  string `json:"message"`
	Source   string `json:"source"`
}

type CompileResult struct {
	OK           bool                `json:"ok"`
	Tool         string              `json:"tool"`
	Command      string              `json:"command"`
	Cwd          string              `json:"cwd"`
	DurationMs   int64               `json:"durationMs"`
	Summary      string              `json:"summary"`
	ErrorCount   int                 `json:"errorCount"`
	WarningCount int                 `json:"warningCount"`
	Diagnostics  []CompileDiagnostic `json:"diagnostics"`
	Output       string              `json:"output"`
}

type miniPom struct {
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
}

var (
	reJavaPackage   = regexp.MustCompile(`(?m)^\s*package\s+([a-zA-Z0-9_.]+)\s*;`)
	reProjJavaClass = regexp.MustCompile(`(?m)\b(?:public\s+)?(?:final\s+|abstract\s+)?(?:class|record)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reJavaMain      = regexp.MustCompile(`public\s+static\s+void\s+main\s*\(\s*String`)
	reSpringBoot  = regexp.MustCompile(`@SpringBootApplication\b|SpringApplication\.run\s*\(`)
	rePomProp     = regexp.MustCompile(`\$\{([^}]+)\}`)
	reImlSource   = regexp.MustCompile(`<sourceFolder\s+[^>]*url="file://\$MODULE_DIR\$/([^"]+)"([^>]*)/>`)
	reImlExclude  = regexp.MustCompile(`<excludeFolder\s+[^>]*url="file://\$MODULE_DIR\$/([^"]+)"`)
	reMvnError    = regexp.MustCompile(`^\[ERROR\]\s+(.+?\.(?:java|kt|groovy)):?\[(\d+),(\d+)\]\s*(.+)$`)
	reJavacError  = regexp.MustCompile(`^(.+?\.(?:java|kt)):(\d+):\s*(error|warning):\s*(.+)$`)
	reGoCompErr   = regexp.MustCompile(`^(.+?\.go):(\d+):(\d+):\s*(.+)$`)
	reTscError    = regexp.MustCompile(`^(.+?\.(?:ts|tsx|js|jsx))\((\d+),(\d+)\):\s*(error|warning)\s+(TS\d+:\s*.+)$`)
)

func relSlash(root, target string) string {
	rel, err := filepath.Rel(root, target)
	if err != nil || strings.HasPrefix(rel, "..") {
		return ""
	}
	s := filepath.ToSlash(rel)
	if s == "" {
		return "."
	}
	return s
}

func resolveProp(val string, props map[string]string) string {
	return rePomProp.ReplaceAllStringFunc(val, func(m string) string {
		k := m[2 : len(m)-1]
		if v, ok := props[k]; ok && v != "" {
			return v
		}
		return m
	})
}

func detectMavenExecutable(root string, st AppState) (string, bool) {
	wrapper := "mvnw"
	if runtime.GOOS == "windows" {
		wrapper = "mvnw.cmd"
	}
	if _, err := os.Stat(filepath.Join(root, wrapper)); err == nil {
		return filepath.Join(root, wrapper), true
	}
	if mh := strings.TrimSpace(st.MavenHome); mh != "" {
		binName := "mvn"
		if runtime.GOOS == "windows" {
			binName = "mvn.cmd"
		}
		for _, c := range []string{filepath.Join(mh, "bin", binName), mh} {
			if info, err := os.Stat(c); err == nil && !info.IsDir() {
				return c, false
			}
		}
	}
	if p, err := exec.LookPath("mvn"); err == nil {
		return p, false
	}
	for _, c := range []string{"/opt/homebrew/bin/mvn", "/usr/local/bin/mvn", "/usr/bin/mvn"} {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c, false
		}
	}
	return "mvn", false
}

func detectGradleExecutable(root string, st AppState) (string, bool) {
	wrapper := "gradlew"
	if runtime.GOOS == "windows" {
		wrapper = "gradlew.bat"
	}
	if _, err := os.Stat(filepath.Join(root, wrapper)); err == nil {
		return filepath.Join(root, wrapper), true
	}
	if gh := strings.TrimSpace(st.GradleHome); gh != "" {
		binName := "gradle"
		if runtime.GOOS == "windows" {
			binName = "gradle.bat"
		}
		for _, c := range []string{filepath.Join(gh, "bin", binName), gh} {
			if info, err := os.Stat(c); err == nil && !info.IsDir() {
				return c, false
			}
		}
	}
	if p, err := exec.LookPath("gradle"); err == nil {
		return p, false
	}
	return "gradle", false
}

// AnalyzeProject inspects workspaceRoot and constructs an IntelliJ-style ProjectModel:
// multi-module Maven/Gradle/Go/Python/Node/IDEA structure, source/resource/test/excluded roots,
// External Libraries, and runnable entry points (@SpringBootApplication, main classes, etc.).
func (m *Manager) AnalyzeProject() *ProjectModel {
	root := m.Root()
	model := &ProjectModel{
		WorkspaceRoot:     root,
		PrimaryKind:       "generic",
		Modules:           []ProjectModule{},
		DirectoryRoles:    map[string]string{},
		ModuleBadges:      map[string]string{},
		RunTargets:        []DiscoveredRunTarget{},
		ExternalLibraries: []ExternalLibrary{},
	}
	if root == "" {
		return model
	}

	st := m.State()
	mvnBin, _ := detectMavenExecutable(root, st)
	gradleBin, _ := detectGradleExecutable(root, st)

	seenModules := map[string]int{} // absDir -> index in model.Modules
	seenLibs := map[string]bool{}
	addLib := func(lib ExternalLibrary) {
		if lib.Name == "" || len(model.ExternalLibraries) >= 160 {
			return
		}
		k := lib.Kind + ":" + lib.Name + ":" + lib.Version
		if seenLibs[k] {
			return
		}
		seenLibs[k] = true
		model.ExternalLibraries = append(model.ExternalLibraries, lib)
	}

	markStandardJVMRoots := func(mod *ProjectModule) {
		addRoot := func(relSub, role string, dst *[]string) {
			absSub := filepath.Join(mod.AbsPath, filepath.FromSlash(relSub))
			if info, err := os.Stat(absSub); err == nil && info.IsDir() {
				wsRel := relSlash(root, absSub)
				if wsRel != "" {
					model.DirectoryRoles[wsRel] = role
					*dst = append(*dst, wsRel)
				}
			}
		}
		addRoot("src/main/java", "sources", &mod.SourceRoots)
		addRoot("src/main/kotlin", "sources", &mod.SourceRoots)
		addRoot("src/main/scala", "sources", &mod.SourceRoots)
		addRoot("src/main/groovy", "sources", &mod.SourceRoots)
		addRoot("src/main/resources", "resources", &mod.ResourceRoots)
		addRoot("src/test/java", "test-sources", &mod.TestRoots)
		addRoot("src/test/kotlin", "test-sources", &mod.TestRoots)
		addRoot("src/test/resources", "test-resources", &mod.TestResRoots)
		for _, ex := range []string{"target", "build", "out"} {
			absEx := filepath.Join(mod.AbsPath, ex)
			if info, err := os.Stat(absEx); err == nil && info.IsDir() {
				if wsRel := relSlash(root, absEx); wsRel != "" {
					model.DirectoryRoles[wsRel] = "excluded"
					mod.ExcludedDirs = append(mod.ExcludedDirs, wsRel)
				}
			}
		}

		// Order-independent *.iml inspection inside module directory
		if entries, err := os.ReadDir(mod.AbsPath); err == nil {
			for _, e := range entries {
				if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".iml") {
					if data, err := os.ReadFile(filepath.Join(mod.AbsPath, e.Name())); err == nil {
						txt := string(data)
						for _, sm := range reIMLSourceTag.FindAllStringSubmatch(txt, -1) {
							attrs := parseAttrs(sm[1])
							u := attrs["url"]
							if u == "" {
								continue
							}
							absSub := expandIMLURL(u, mod.AbsPath, root)
							if info, err := os.Stat(absSub); err == nil && info.IsDir() {
								if wsRel := relSlash(root, absSub); wsRel != "" && wsRel != "." {
									role := "sources"
									tp := strings.ToLower(attrs["type"])
									if tp == "java-test-resource" {
										role = "test-resources"
									} else if tp == "java-resource" {
										role = "resources"
									} else if strings.EqualFold(attrs["isTestSource"], "true") || strings.Contains(tp, "test") {
										role = "test-sources"
									}
									model.DirectoryRoles[wsRel] = role
									switch role {
									case "sources":
										mod.SourceRoots = appendUniqueStr(mod.SourceRoots, wsRel)
									case "resources":
										mod.ResourceRoots = appendUniqueStr(mod.ResourceRoots, wsRel)
									case "test-sources":
										mod.TestRoots = appendUniqueStr(mod.TestRoots, wsRel)
									case "test-resources":
										mod.TestResRoots = appendUniqueStr(mod.TestResRoots, wsRel)
									}
								}
							}
						}
						for _, em := range reIMLExcludeTag.FindAllStringSubmatch(txt, -1) {
							attrs := parseAttrs(em[1])
							u := attrs["url"]
							if u == "" {
								continue
							}
							absEx := expandIMLURL(u, mod.AbsPath, root)
							if wsRel := relSlash(root, absEx); wsRel != "" && wsRel != "." {
								model.DirectoryRoles[wsRel] = "excluded"
								mod.ExcludedDirs = appendUniqueStr(mod.ExcludedDirs, wsRel)
							}
						}
					}
				}
			}
		}
	}

	var registerMavenPom func(pomPath string, inheritedProps map[string]string)
	registerMavenPom = func(pomPath string, inheritedProps map[string]string) {
		absPom, err := filepath.Abs(pomPath)
		if err != nil {
			return
		}
		modDir := filepath.Dir(absPom)
		if _, exists := seenModules[modDir]; exists {
			return
		}
		data, err := os.ReadFile(absPom)
		if err != nil {
			return
		}
		var p miniPom
		if xml.Unmarshal(data, &p) != nil {
			return
		}
		gid := strings.TrimSpace(p.GroupID)
		if gid == "" {
			gid = strings.TrimSpace(p.Parent.GroupID)
		}
		ver := strings.TrimSpace(p.Version)
		if ver == "" {
			ver = strings.TrimSpace(p.Parent.Version)
		}
		pkg := strings.TrimSpace(p.Packaging)
		if pkg == "" {
			pkg = "jar"
		}
		props := map[string]string{}
		for k, v := range inheritedProps {
			props[k] = v
		}
		props["project.version"] = ver
		props["project.groupId"] = gid
		props["project.artifactId"] = strings.TrimSpace(p.ArtifactID)
		for _, e := range p.Properties.Entries {
			props[e.XMLName.Local] = strings.TrimSpace(e.Value)
		}
		for _, d := range p.Dependencies.Dependency {
			dg := resolveProp(strings.TrimSpace(d.GroupID), props)
			da := resolveProp(strings.TrimSpace(d.ArtifactID), props)
			dv := resolveProp(strings.TrimSpace(d.Version), props)
			if da != "" {
				label := da
				if dg != "" {
					label = dg + ":" + da
				}
				addLib(ExternalLibrary{Name: label, Version: dv, Scope: d.Scope, Kind: "maven"})
			}
		}
		wsRel := relSlash(root, modDir)
		if wsRel == "" {
			wsRel = "."
		}
		name := strings.TrimSpace(p.ArtifactID)
		if name == "" {
			name = strings.TrimSpace(p.Name)
		}
		if name == "" {
			name = filepath.Base(modDir)
		}
		mod := ProjectModule{
			Name:       name,
			RelPath:    wsRel,
			AbsPath:    modDir,
			Kind:       "maven",
			BuildFile:  absPom,
			GroupID:    gid,
			ArtifactID: strings.TrimSpace(p.ArtifactID),
			Version:    ver,
			Packaging:  pkg,
		}
		markStandardJVMRoots(&mod)
		seenModules[modDir] = len(model.Modules)
		model.Modules = append(model.Modules, mod)
		if wsRel != "." {
			model.DirectoryRoles[wsRel] = "module"
			badge := "Maven"
			if pkg == "pom" {
				badge = "Maven POM"
			}
			model.ModuleBadges[wsRel] = badge
		}
		for _, sub := range p.Modules.Module {
			sub = strings.TrimSpace(sub)
			if sub != "" {
				registerMavenPom(filepath.Join(modDir, filepath.FromSlash(sub), "pom.xml"), props)
			}
		}
	}

	// 1. Walk up to depth 3 to discover Maven, Gradle, Go, Python, Node, Rust modules
	var walkDiscover func(dir string, depth int)
	walkDiscover = func(dir string, depth int) {
		if depth > 3 || len(model.Modules) >= 64 {
			return
		}
		// Check Maven pom.xml
		if _, err := os.Stat(filepath.Join(dir, "pom.xml")); err == nil {
			registerMavenPom(filepath.Join(dir, "pom.xml"), nil)
		}
		// Check Gradle
		for _, gf := range []string{"build.gradle.kts", "build.gradle"} {
			gPath := filepath.Join(dir, gf)
			if _, err := os.Stat(gPath); err == nil {
				if _, exists := seenModules[dir]; !exists {
					wsRel := relSlash(root, dir)
					mod := ProjectModule{
						Name:      filepath.Base(dir),
						RelPath:   wsRel,
						AbsPath:   dir,
						Kind:      "gradle",
						BuildFile: gPath,
					}
					markStandardJVMRoots(&mod)
					seenModules[dir] = len(model.Modules)
					model.Modules = append(model.Modules, mod)
					if wsRel != "." && wsRel != "" {
						model.DirectoryRoles[wsRel] = "module"
						model.ModuleBadges[wsRel] = "Gradle"
					}
				}
				break
			}
		}
		// Check Go module
		if goModPath := filepath.Join(dir, "go.mod"); func() bool { _, e := os.Stat(goModPath); return e == nil }() {
			if _, exists := seenModules[dir]; !exists {
				wsRel := relSlash(root, dir)
				mod := ProjectModule{
					Name:      filepath.Base(dir),
					RelPath:   wsRel,
					AbsPath:   dir,
					Kind:      "go",
					BuildFile: goModPath,
				}
				seenModules[dir] = len(model.Modules)
				model.Modules = append(model.Modules, mod)
				if wsRel != "." && wsRel != "" {
					model.DirectoryRoles[wsRel] = "module"
					model.ModuleBadges[wsRel] = "Go"
				}
				if b, err := os.ReadFile(goModPath); err == nil {
					for _, line := range strings.Split(string(b), "\n") {
						line = strings.TrimSpace(line)
						if strings.HasPrefix(line, "//") || strings.HasPrefix(line, "module ") || strings.HasPrefix(line, "go ") || strings.HasPrefix(line, "require") || line == ")" || line == "" {
							continue
						}
						fields := strings.Fields(line)
						if len(fields) >= 2 && strings.Contains(fields[0], ".") {
							addLib(ExternalLibrary{Name: fields[0], Version: fields[1], Kind: "go"})
						}
					}
				}
			}
		}
		// Check Node/TS package.json
		if pkgPath := filepath.Join(dir, "package.json"); func() bool { _, e := os.Stat(pkgPath); return e == nil }() {
			if _, exists := seenModules[dir]; !exists {
				wsRel := relSlash(root, dir)
				mod := ProjectModule{
					Name:      filepath.Base(dir),
					RelPath:   wsRel,
					AbsPath:   dir,
					Kind:      "node",
					BuildFile: pkgPath,
				}
				if srcDir := filepath.Join(dir, "src"); func() bool { i, e := os.Stat(srcDir); return e == nil && i.IsDir() }() {
					if sr := relSlash(root, srcDir); sr != "" {
						model.DirectoryRoles[sr] = "sources"
						mod.SourceRoots = append(mod.SourceRoots, sr)
					}
				}
				for _, ex := range []string{"node_modules", "dist", ".next", "build"} {
					exAbs := filepath.Join(dir, ex)
					if i, e := os.Stat(exAbs); e == nil && i.IsDir() {
						if er := relSlash(root, exAbs); er != "" {
							model.DirectoryRoles[er] = "excluded"
							mod.ExcludedDirs = append(mod.ExcludedDirs, er)
						}
					}
				}
				seenModules[dir] = len(model.Modules)
				model.Modules = append(model.Modules, mod)
				if wsRel != "." && wsRel != "" {
					model.DirectoryRoles[wsRel] = "module"
					model.ModuleBadges[wsRel] = "Node"
				}
				if b, err := os.ReadFile(pkgPath); err == nil {
					var pj struct {
						Name         string            `json:"name"`
						Dependencies map[string]string `json:"dependencies"`
						Scripts      map[string]string `json:"scripts"`
					}
					if json.Unmarshal(b, &pj) == nil {
						for k, v := range pj.Dependencies {
							addLib(ExternalLibrary{Name: k, Version: v, Kind: "node"})
						}
						for _, sc := range []string{"dev", "start", "build"} {
							if _, ok := pj.Scripts[sc]; ok {
								lbl := fmt.Sprintf("npm · %s [%s]", mod.Name, sc)
								model.RunTargets = append(model.RunTargets, DiscoveredRunTarget{
									ID:      "auto:npm:" + wsRel + ":" + sc,
									Name:    lbl,
									Kind:    "node",
									Module:  mod.Name,
									Command: "npm",
									Args:    []string{"run", sc},
									Cwd:     dir,
								})
							}
						}
					}
				}
			}
		}
		// Check Python project
		for _, pf := range []string{"pyproject.toml", "requirements.txt"} {
			pyPath := filepath.Join(dir, pf)
			if _, err := os.Stat(pyPath); err == nil {
				if _, exists := seenModules[dir]; !exists {
					wsRel := relSlash(root, dir)
					mod := ProjectModule{
						Name:      filepath.Base(dir),
						RelPath:   wsRel,
						AbsPath:   dir,
						Kind:      "python",
						BuildFile: pyPath,
					}
					for _, ex := range []string{".venv", "venv", "__pycache__"} {
						exAbs := filepath.Join(dir, ex)
						if i, e := os.Stat(exAbs); e == nil && i.IsDir() {
							if er := relSlash(root, exAbs); er != "" {
								model.DirectoryRoles[er] = "excluded"
								mod.ExcludedDirs = append(mod.ExcludedDirs, er)
							}
						}
					}
					seenModules[dir] = len(model.Modules)
					model.Modules = append(model.Modules, mod)
					if wsRel != "." && wsRel != "" {
						model.DirectoryRoles[wsRel] = "module"
						model.ModuleBadges[wsRel] = "Python"
					}
				}
				break
			}
		}

		// Recurse into visible child directories
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			name := entry.Name()
			if DefaultIgnoredDirs[name] || strings.HasPrefix(name, ".") || name == "src" || name == "vendor" {
				continue
			}
			walkDiscover(filepath.Join(dir, name), depth+1)
		}
	}
	walkDiscover(root, 0)

	// 1b. Register any linked external/sub-directory pom.xml files from .idea/mavenProjects.xml or .idea/workspace.xml
	for _, xmlRel := range []string{filepath.Join(".idea", "mavenProjects.xml"), filepath.Join(".idea", "workspace.xml")} {
		if b, err := os.ReadFile(filepath.Join(root, xmlRel)); err == nil {
			if orig := regexp.MustCompile(`(?s)<option\s+name="originalFiles">\s*<list>(.*?)</list>`).FindStringSubmatch(string(b)); orig != nil {
				for _, om := range regexp.MustCompile(`<option\s+value="([^"]+)"`).FindAllStringSubmatch(orig[1], -1) {
					pomP := expandIMLURL(om[1], root, root)
					if pomP != "" && strings.HasSuffix(strings.ToLower(pomP), "pom.xml") {
						if _, sErr := os.Stat(pomP); sErr == nil {
							registerMavenPom(pomP, nil)
						}
					}
				}
			}
		}
	}

	// 1c. Directly integrate JetBrains .idea/modules.xml, .idea/*.iml, .idea/modules/**/*.iml, *.iml, and .idea/libraries/*.xml!
	imlMods, imlRoles, imlLibs := ParseWorkspaceIMLModules(root)
	for k, role := range imlRoles {
		model.DirectoryRoles[k] = role
	}
	for _, lib := range imlLibs {
		addLib(lib)
	}
	for _, im := range imlMods {
		if idx, exists := seenModules[im.ModuleDir]; exists {
			existing := &model.Modules[idx]
			for _, sr := range im.SourceRoots {
				existing.SourceRoots = appendUniqueStr(existing.SourceRoots, sr)
			}
			for _, rr := range im.ResourceRoots {
				existing.ResourceRoots = appendUniqueStr(existing.ResourceRoots, rr)
			}
			for _, tr := range im.TestRoots {
				existing.TestRoots = appendUniqueStr(existing.TestRoots, tr)
			}
			for _, trr := range im.TestResRoots {
				existing.TestResRoots = appendUniqueStr(existing.TestResRoots, trr)
			}
			for _, ex := range im.ExcludedDirs {
				existing.ExcludedDirs = appendUniqueStr(existing.ExcludedDirs, ex)
			}
		} else {
			wsRel := relSlash(root, im.ModuleDir)
			if wsRel == "" {
				wsRel = "."
			}
			kind := im.ModuleKind
			if kind == "" {
				kind = "idea"
			}
			if model.PrimaryKind == "generic" {
				model.PrimaryKind = kind
			}
			newMod := ProjectModule{
				Name:          im.Name,
				Kind:          kind,
				RelPath:       wsRel,
				AbsPath:       im.ModuleDir,
				BuildFile:     relSlash(root, im.IMLPath),
				SourceRoots:   im.SourceRoots,
				ResourceRoots: im.ResourceRoots,
				TestRoots:     im.TestRoots,
				TestResRoots:  im.TestResRoots,
				ExcludedDirs:  im.ExcludedDirs,
			}
			seenModules[im.ModuleDir] = len(model.Modules)
			model.Modules = append(model.Modules, newMod)
			if wsRel != "." {
				model.DirectoryRoles[wsRel] = "module"
				badge := "IDEA"
				if kind == "python" {
					badge = "Python"
				} else if kind == "node" {
					badge = "Web"
				}
				model.ModuleBadges[wsRel] = badge
			}
		}
	}

	// Sync discovered .iml directory roles onto Manager so ListDirCompact compacts custom Java source packages
	// and search/refactor skip .iml excluded folders automatically!
	if len(imlRoles) > 0 {
		m.mu.Lock()
		m.imlRoles = map[string]string{}
		for k, v := range imlRoles {
			m.imlRoles[strings.Trim(filepath.ToSlash(k), "/")] = v
		}
		m.mu.Unlock()
	}

	// Mark common excluded directories at workspace top levels even without a build file
	for _, ex := range []string{"target", "build", "dist", "out", "node_modules", ".venv", "venv", "__pycache__"} {
		absEx := filepath.Join(root, ex)
		if i, e := os.Stat(absEx); e == nil && i.IsDir() {
			if wsRel := relSlash(root, absEx); wsRel != "" {
				model.DirectoryRoles[wsRel] = "excluded"
			}
		}
	}

	// 2. Scan Java/Kotlin source roots (Maven, Gradle, AND pure IntelliJ .iml modules!) to auto-discover @SpringBootApplication & main() classes!
	springCount := 0
	javaMainCount := 0
	for i := range model.Modules {
		mod := &model.Modules[i]
		if mod.Kind != "maven" && mod.Kind != "gradle" && mod.Kind != "idea" {
			continue
		}
		for _, srcRel := range mod.SourceRoots {
			srcAbs := filepath.Join(root, filepath.FromSlash(srcRel))
			scannedFiles := 0
			_ = filepath.WalkDir(srcAbs, func(p string, d os.DirEntry, err error) error {
				if err != nil {
					return nil
				}
				if d.IsDir() {
					return nil
				}
				ext := strings.ToLower(filepath.Ext(d.Name()))
				if ext != ".java" && ext != ".kt" {
					return nil
				}
				scannedFiles++
				if scannedFiles > 250 {
					return filepath.SkipAll
				}
				// Fast heuristic: inspect files named *Application*, *Main*, *App*, *Server*, *Bootstrap*, or <= 24KB
				info, iErr := d.Info()
				if iErr != nil || info.Size() > 128*1024 {
					return nil
				}
				data, rErr := os.ReadFile(p)
				if rErr != nil {
					return nil
				}
				txt := string(data)
				isSpring := reSpringBoot.MatchString(txt)
				isMain := reJavaMain.MatchString(txt)
				if !isSpring && !isMain {
					return nil
				}
				pkgName := ""
				if pm := reJavaPackage.FindStringSubmatch(txt); pm != nil {
					pkgName = pm[1]
				}
				clsName := strings.TrimSuffix(d.Name(), filepath.Ext(d.Name()))
				if cm := reProjJavaClass.FindStringSubmatch(txt); cm != nil {
					clsName = cm[1]
				}
				fqcn := clsName
				if pkgName != "" {
					fqcn = pkgName + "." + clsName
				}
				relFile := relSlash(root, p)
				if isSpring {
					springCount++
					if mod.RelPath != "." && mod.RelPath != "" {
						model.ModuleBadges[mod.RelPath] = "Spring Boot"
					}
					if mod.Kind == "maven" {
						model.RunTargets = append(model.RunTargets, DiscoveredRunTarget{
							ID:        "auto:spring:" + fqcn,
							Name:      "Spring Boot · " + clsName,
							Kind:      "spring-boot",
							Module:    mod.Name,
							MainClass: fqcn,
							FilePath:  p,
							RelPath:   relFile,
							Command:   mvnBin,
							Args:      []string{"-f", mod.BuildFile, "spring-boot:run"},
							Cwd:       mod.AbsPath,
						})
					} else {
						model.RunTargets = append(model.RunTargets, DiscoveredRunTarget{
							ID:        "auto:spring:" + fqcn,
							Name:      "Spring Boot · " + clsName,
							Kind:      "spring-boot",
							Module:    mod.Name,
							MainClass: fqcn,
							FilePath:  p,
							RelPath:   relFile,
							Command:   gradleBin,
							Args:      []string{"bootRun"},
							Cwd:       mod.AbsPath,
						})
					}
				} else if isMain && javaMainCount < 6 {
					javaMainCount++
					if mod.Kind == "maven" {
						model.RunTargets = append(model.RunTargets, DiscoveredRunTarget{
							ID:        "auto:java:" + fqcn,
							Name:      "Java · " + clsName,
							Kind:      "java-main",
							Module:    mod.Name,
							MainClass: fqcn,
							FilePath:  p,
							RelPath:   relFile,
							Command:   mvnBin,
							Args:      []string{"-f", mod.BuildFile, "compile", "exec:java", "-Dexec.mainClass=" + fqcn},
							Cwd:       mod.AbsPath,
						})
					}
				}
				return nil
			})
		}
	}

	// 3. Determine PrimaryKind, default BuildCommand, and clean Summary
	mavenCount, gradleCount, goCount, pyCount, nodeCount := 0, 0, 0, 0, 0
	var rootMaven *ProjectModule
	for i := range model.Modules {
		mod := &model.Modules[i]
		switch mod.Kind {
		case "maven":
			mavenCount++
			if rootMaven == nil || mod.RelPath == "." || mod.Packaging == "pom" {
				if rootMaven == nil || mod.RelPath == "." || (rootMaven.RelPath != "." && mod.Packaging == "pom") {
					rootMaven = mod
				}
			}
		case "gradle":
			gradleCount++
		case "go":
			goCount++
		case "python":
			pyCount++
		case "node":
			nodeCount++
		}
	}

	switch {
	case mavenCount > 0:
		if springCount > 0 {
			model.PrimaryKind = "spring-boot"
		} else {
			model.PrimaryKind = "maven"
		}
		if rootMaven != nil {
			model.BuildCommand = []string{mvnBin, "-f", rootMaven.BuildFile, "test-compile", "-DskipTests", "-T", "1C", "-B"}
			model.BuildCwd = rootMaven.AbsPath
			model.AutoCompileReady = true
		}
		if springCount > 0 {
			model.Summary = fmt.Sprintf("Spring Boot / Maven · %d 模块 · %d 启动入口", mavenCount, springCount)
		} else {
			model.Summary = fmt.Sprintf("Maven 工程 · %d 模块", mavenCount)
		}
	case gradleCount > 0:
		model.PrimaryKind = "gradle"
		for _, mod := range model.Modules {
			if mod.Kind == "gradle" {
				model.BuildCommand = []string{gradleBin, "compileJava", "compileTestJava"}
				model.BuildCwd = mod.AbsPath
				model.AutoCompileReady = true
				break
			}
		}
		model.Summary = fmt.Sprintf("Gradle 工程 · %d 模块", gradleCount)
	case goCount > 0:
		model.PrimaryKind = "go"
		for _, mod := range model.Modules {
			if mod.Kind == "go" {
				model.BuildCommand = []string{"go", "build", "./..."}
				model.BuildCwd = mod.AbsPath
				model.AutoCompileReady = true
				break
			}
		}
		model.Summary = fmt.Sprintf("Go 工程 · %d 模块", goCount)
	case nodeCount > 0:
		model.PrimaryKind = "node"
		for _, mod := range model.Modules {
			if mod.Kind == "node" {
				if _, err := os.Stat(filepath.Join(mod.AbsPath, "tsconfig.json")); err == nil {
					model.BuildCommand = []string{"npx", "--no-install", "tsc", "--noEmit"}
					model.BuildCwd = mod.AbsPath
					model.AutoCompileReady = true
					break
				}
			}
		}
		model.Summary = fmt.Sprintf("Node / TypeScript · %d 模块", nodeCount)
	case pyCount > 0:
		model.PrimaryKind = "python"
		model.BuildCommand = []string{"python3", "-m", "compileall", "-q", "."}
		model.BuildCwd = root
		model.AutoCompileReady = true
		model.Summary = fmt.Sprintf("Python 工程 · %d 模块", pyCount)
	default:
		model.Summary = "通用代码工程"
	}

	// Merge user-configured "Mark Directory as" overrides (takes precedence over auto-detection)
	if marks, ok := st.DirectoryMarks[root]; ok {
		for rel, role := range marks {
			normRel := strings.Trim(filepath.ToSlash(strings.TrimSpace(rel)), "/")
			if normRel == "" {
				continue
			}
			if role == "" || role == "unmarked" {
				delete(model.DirectoryRoles, normRel)
			} else {
				model.DirectoryRoles[normRel] = role
			}
		}
	}

	sort.SliceStable(model.Modules, func(i, j int) bool {
		if model.Modules[i].RelPath == "." {
			return true
		}
		if model.Modules[j].RelPath == "." {
			return false
		}
		return strings.ToLower(model.Modules[i].RelPath) < strings.ToLower(model.Modules[j].RelPath)
	})
	return model
}

// CompileProject runs the workspace's native build/compile command (Maven/Gradle/Go/TypeScript/Python)
// using the user's configured Settings (Maven settings.xml, local repo, JAVA_HOME, offline mode),
// parses compiler errors into structured CompileDiagnostics, and returns a concise summary.
func (m *Manager) CompileProject(ctx context.Context, moduleRelPath string) *CompileResult {
	start := time.Now()
	model := m.AnalyzeProject()
	root := m.Root()
	res := &CompileResult{
		Diagnostics: []CompileDiagnostic{},
	}
	if root == "" {
		res.Summary = "尚未打开工程目录"
		return res
	}
	st := m.State()

	var cmdParts []string
	cwd := root
	tool := model.PrimaryKind

	// Allow targeting a specific module if requested
	if rel := strings.TrimSpace(moduleRelPath); rel != "" {
		for _, mod := range model.Modules {
			if mod.RelPath == rel || mod.Name == rel {
				cwd = mod.AbsPath
				tool = mod.Kind
				switch mod.Kind {
				case "maven":
					mvnBin, _ := detectMavenExecutable(mod.AbsPath, st)
					cmdParts = []string{mvnBin, "-f", mod.BuildFile, "test-compile", "-DskipTests", "-T", "1C", "-B"}
				case "gradle":
					gBin, _ := detectGradleExecutable(mod.AbsPath, st)
					cmdParts = []string{gBin, "compileJava", "compileTestJava"}
				case "go":
					cmdParts = []string{"go", "build", "./..."}
				case "node":
					cmdParts = []string{"npx", "--no-install", "tsc", "--noEmit"}
				case "python":
					cmdParts = []string{"python3", "-m", "compileall", "-q", "."}
				}
				break
			}
		}
	}
	if len(cmdParts) == 0 {
		cmdParts = append([]string{}, model.BuildCommand...)
		if model.BuildCwd != "" {
			cwd = model.BuildCwd
		}
	}
	if len(cmdParts) == 0 {
		res.OK = true
		res.Tool = "generic"
		res.DurationMs = time.Since(start).Milliseconds()
		res.Summary = "已完成目录索引（未检测到需要预编译的构建脚本）"
		return res
	}

	// Inject user-configured Maven settings.xml / localRepository / offline flags
	isMaven := tool == "maven" || tool == "spring-boot"
	if isMaven {
		if sp := strings.TrimSpace(st.MavenSettingsPath); sp != "" {
			cmdParts = append(cmdParts, "-s", sp)
		}
		if lr := strings.TrimSpace(st.MavenLocalRepo); lr != "" {
			cmdParts = append(cmdParts, "-Dmaven.repo.local="+lr)
		}
		if st.MavenOffline {
			cmdParts = append(cmdParts, "-o")
		}
	}

	res.Tool = tool
	res.Cwd = cwd
	res.Command = strings.Join(cmdParts, " ")

	// Ensure executable exists before spawning
	bin := cmdParts[0]
	if !filepath.IsAbs(bin) {
		if resolved, err := exec.LookPath(bin); err == nil {
			bin = resolved
		} else {
			res.OK = false
			res.DurationMs = time.Since(start).Milliseconds()
			res.Summary = fmt.Sprintf("未在 PATH 中找到 `%s`，请在 Settings 中配置工具链路径", cmdParts[0])
			return res
		}
	}

	if ctx == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
	}

	cmd := exec.CommandContext(ctx, bin, cmdParts[1:]...)
	sysproc.HideWindow(cmd)
	cmd.Dir = cwd
	env := os.Environ()
	if jh := strings.TrimSpace(st.JavaHome); jh != "" {
		env = append(env, "JAVA_HOME="+jh)
		env = append(env, "PATH="+filepath.Join(jh, "bin")+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	if vm := strings.TrimSpace(st.MavenVMOptions); vm != "" && isMaven {
		env = append(env, "MAVEN_OPTS="+vm)
	}
	cmd.Env = env

	var combined bytes.Buffer
	cmd.Stdout = &combined
	cmd.Stderr = &combined
	err := cmd.Run()
	outStr := combined.String()
	res.DurationMs = time.Since(start).Milliseconds()
	if len(outStr) > 32*1024 {
		res.Output = outStr[len(outStr)-32*1024:]
	} else {
		res.Output = outStr
	}

	// Parse compiler diagnostics from output
	seenDiag := map[string]bool{}
	addDiag := func(file string, line, col int, sev, msg, src string) {
		abs := file
		if !filepath.IsAbs(abs) {
			abs = filepath.Join(cwd, filepath.FromSlash(file))
		}
		abs = filepath.Clean(abs)
		rel := relSlash(root, abs)
		if rel == "" {
			rel = filepath.ToSlash(file)
		}
		key := fmt.Sprintf("%s:%d:%d:%s", abs, line, col, msg)
		if seenDiag[key] {
			return
		}
		seenDiag[key] = true
		if sev == "error" {
			res.ErrorCount++
		} else {
			res.WarningCount++
		}
		res.Diagnostics = append(res.Diagnostics, CompileDiagnostic{
			Path:     abs,
			RelPath:  rel,
			Line:     max1(line),
			Column:   max1(col),
			Severity: sev,
			Message:  strings.TrimSpace(msg),
			Source:   src,
		})
	}

	for _, rawLine := range strings.Split(outStr, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if m := reMvnError.FindStringSubmatch(line); m != nil {
			ln, _ := strconv.Atoi(m[2])
			col, _ := strconv.Atoi(m[3])
			addDiag(m[1], ln, col, "error", m[4], "maven-compiler")
			continue
		}
		if m := reJavacError.FindStringSubmatch(line); m != nil {
			ln, _ := strconv.Atoi(m[2])
			addDiag(m[1], ln, 1, m[3], m[4], "javac")
			continue
		}
		if m := reGoCompErr.FindStringSubmatch(line); m != nil {
			ln, _ := strconv.Atoi(m[2])
			col, _ := strconv.Atoi(m[3])
			addDiag(m[1], ln, col, "error", m[4], "go-build")
			continue
		}
		if m := reTscError.FindStringSubmatch(line); m != nil {
			ln, _ := strconv.Atoi(m[2])
			col, _ := strconv.Atoi(m[3])
			addDiag(m[1], ln, col, m[4], m[5], "tsc")
			continue
		}
	}

	if err == nil {
		res.OK = true
		res.Summary = fmt.Sprintf("自动编译通过 · %s (%dms)", model.Summary, res.DurationMs)
	} else {
		res.OK = false
		if res.ErrorCount > 0 {
			res.Summary = fmt.Sprintf("编译发现 %d 个错误 (%dms)", res.ErrorCount, res.DurationMs)
		} else if isMaven && (strings.Contains(outStr, "Could not resolve dependencies") || strings.Contains(outStr, "Non-resolvable parent POM") || strings.Contains(outStr, "Failed to read artifact descriptor")) {
			res.Summary = "Maven 依赖解析失败 · 请在 Settings → Maven 配置企业 settings.xml 镜像源"
		} else {
			res.Summary = fmt.Sprintf("编译未通过 (%dms) · 点击查看 Build 输出", res.DurationMs)
		}
	}
	return res
}

func appendUniqueStr(slice []string, item string) []string {
	for _, s := range slice {
		if s == item {
			return slice
		}
	}
	return append(slice, item)
}

func max1(v int) int {
	if v < 1 {
		return 1
	}
	return v
}
