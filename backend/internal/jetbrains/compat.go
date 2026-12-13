package jetbrains

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// ==================== JSONC / UTF-8 BOM SAFE PARSING ====================

// StripBOM removes leading UTF-8 BOM (\xEF\xBB\xBF) common on Windows/Eclipse files.
func StripBOM(b []byte) []byte {
	return bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
}

// StripJSONC converts VS Code JSONC (// comments, /* */ comments, trailing commas) into strict JSON.
func StripJSONC(input string) string {
	input = strings.TrimPrefix(input, "\uFEFF")
	var out strings.Builder
	out.Grow(len(input))
	inStr := false
	escaped := false
	inLineComment := false
	inBlockComment := false

	for i := 0; i < len(input); i++ {
		c := input[i]
		next := byte(0)
		if i+1 < len(input) {
			next = input[i+1]
		}
		if inLineComment {
			if c == '\n' {
				inLineComment = false
				out.WriteByte(c)
			}
			continue
		}
		if inBlockComment {
			if c == '*' && next == '/' {
				inBlockComment = false
				i++
			} else if c == '\n' {
				out.WriteByte('\n')
			}
			continue
		}
		if inStr {
			out.WriteByte(c)
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				inStr = false
			}
			continue
		}
		if c == '"' {
			inStr = true
			out.WriteByte(c)
			continue
		}
		if c == '/' && next == '/' {
			inLineComment = true
			i++
			continue
		}
		if c == '/' && next == '*' {
			inBlockComment = true
			i++
			continue
		}
		out.WriteByte(c)
	}
	// Remove trailing commas before } or ] outside strings
	s := out.String()
	reTrailing := regexp.MustCompile(`,(\s*[}\]])`)
	for reTrailing.MatchString(s) {
		s = reTrailing.ReplaceAllString(s, "$1")
	}
	return s
}

// ==================== VS CODE & ECLIPSE METADATA MODELS ====================

type VSCodeInfo struct {
	HasVSCodeDir      bool                   `json:"hasVSCodeDir"`
	WorkspaceFiles    []string               `json:"workspaceFiles"`
	WorkspaceFolders  []string               `json:"workspaceFolders"`
	Settings          map[string]interface{} `json:"settings"`
	TabSize           int                    `json:"tabSize,omitempty"`
	FontSize          int                    `json:"fontSize,omitempty"`
	PythonInterpreter string                 `json:"pythonInterpreter,omitempty"`
	ColorTheme        string                 `json:"colorTheme,omitempty"`
	TasksCount        int                    `json:"tasksCount"`
	LaunchCount       int                    `json:"launchCount"`
	SnippetsCount     int                    `json:"snippetsCount"`
	Recommendations   []string               `json:"recommendations"`
}

type EclipseInfo struct {
	HasEclipseProject bool              `json:"hasEclipseProject"`
	HasClasspath      bool              `json:"hasClasspath"`
	ProjectName       string            `json:"projectName,omitempty"`
	Natures           []string          `json:"natures"`
	Builders          []string          `json:"builders"`
	SourceDirs        []string          `json:"sourceDirs"`
	OutputDir         string            `json:"outputDir,omitempty"`
	JREContainer      string            `json:"jreContainer,omitempty"`
	Libraries         []string          `json:"libraries"`
	JavaCompliance    string            `json:"javaCompliance,omitempty"`
	Encoding          string            `json:"encoding,omitempty"`
	TabSize           int               `json:"tabSize,omitempty"`
	LaunchFiles       []string          `json:"launchFiles"`
	Prefs             map[string]string `json:"prefs"`
}

type EcosystemReport struct {
	Idea        *IdeaProjectInfo `json:"idea"`
	VSCode      *VSCodeInfo      `json:"vscode"`
	Eclipse     *EclipseInfo     `json:"eclipse"`
	HasPkgJSON  bool             `json:"hasPackageJson"`
	HasMakefile bool             `json:"hasMakefile"`
	TabSize     int              `json:"recommendedTabSize,omitempty"`
	FontSize    int              `json:"recommendedFontSize,omitempty"`
}

type ImportedRunTask struct {
	ID      string            `json:"id"`
	Name    string            `json:"name"`
	Type    string            `json:"type"`
	Command string            `json:"command"`
	Args    []string          `json:"args"`
	Cwd     string            `json:"cwd,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	Source  string            `json:"source"`
}

// ==================== INSPECTORS ====================

func (m *Manager) InspectEcosystem(root string) *EcosystemReport {
	rep := &EcosystemReport{
		Idea:    m.InspectIdeaProject(root),
		VSCode:  InspectVSCodeProject(root),
		Eclipse: InspectEclipseProject(root),
	}
	if root != "" {
		if _, err := os.Stat(filepath.Join(root, "package.json")); err == nil {
			rep.HasPkgJSON = true
		}
		if _, err := os.Stat(filepath.Join(root, "Makefile")); err == nil {
			rep.HasMakefile = true
		}
	}
	// Resolve recommended editor tab/font size priority: .editorconfig > .vscode > Eclipse prefs
	if v, ok := rep.Idea.EditorConfig["indent_size"]; ok {
		if n, err := strconv.Atoi(v); err == nil && n >= 2 && n <= 8 {
			rep.TabSize = n
		}
	}
	if rep.TabSize == 0 && rep.VSCode.TabSize > 0 {
		rep.TabSize = rep.VSCode.TabSize
	}
	if rep.TabSize == 0 && rep.Eclipse.TabSize > 0 {
		rep.TabSize = rep.Eclipse.TabSize
	}
	if rep.VSCode.FontSize >= 10 && rep.VSCode.FontSize <= 24 {
		rep.FontSize = rep.VSCode.FontSize
	}
	return rep
}

func InspectVSCodeProject(root string) *VSCodeInfo {
	info := &VSCodeInfo{
		WorkspaceFiles:   []string{},
		WorkspaceFolders: []string{},
		Settings:         map[string]interface{}{},
		Recommendations:  []string{},
	}
	if root == "" {
		return info
	}
	vsDir := filepath.Join(root, ".vscode")
	if st, err := os.Stat(vsDir); err == nil && st.IsDir() {
		info.HasVSCodeDir = true
	}

	// 1. Scan *.code-workspace files at workspace root
	if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".code-workspace") {
				info.WorkspaceFiles = append(info.WorkspaceFiles, e.Name())
				if raw, err := os.ReadFile(filepath.Join(root, e.Name())); err == nil {
					var wsDoc struct {
						Folders  []struct{ Path string `json:"path"` } `json:"folders"`
						Settings map[string]interface{}               `json:"settings"`
					}
					if json.Unmarshal([]byte(StripJSONC(string(StripBOM(raw)))), &wsDoc) == nil {
						for _, f := range wsDoc.Folders {
							if f.Path != "" {
								abs := f.Path
								if !filepath.IsAbs(abs) {
									abs = filepath.Clean(filepath.Join(root, abs))
								}
								info.WorkspaceFolders = append(info.WorkspaceFolders, abs)
							}
						}
						for k, v := range wsDoc.Settings {
							info.Settings[k] = v
						}
					}
				}
			}
		}
	}

	// 2. .vscode/settings.json (JSONC)
	if raw, err := os.ReadFile(filepath.Join(vsDir, "settings.json")); err == nil {
		var m map[string]interface{}
		if json.Unmarshal([]byte(StripJSONC(string(StripBOM(raw)))), &m) == nil {
			for k, v := range m {
				info.Settings[k] = v
			}
		}
	}
	if v, ok := info.Settings["editor.tabSize"].(float64); ok && v >= 2 && v <= 8 {
		info.TabSize = int(v)
	}
	if v, ok := info.Settings["editor.fontSize"].(float64); ok && v >= 10 && v <= 28 {
		info.FontSize = int(v)
	}
	if v, ok := info.Settings["python.defaultInterpreterPath"].(string); ok && v != "" {
		info.PythonInterpreter = strings.ReplaceAll(v, "${workspaceFolder}", root)
	} else if v, ok := info.Settings["python.pythonPath"].(string); ok && v != "" {
		info.PythonInterpreter = strings.ReplaceAll(v, "${workspaceFolder}", root)
	}
	if v, ok := info.Settings["workbench.colorTheme"].(string); ok {
		info.ColorTheme = v
	}

	// 3. .vscode/extensions.json
	if raw, err := os.ReadFile(filepath.Join(vsDir, "extensions.json")); err == nil {
		var extDoc struct {
			Recommendations []string `json:"recommendations"`
		}
		if json.Unmarshal([]byte(StripJSONC(string(StripBOM(raw)))), &extDoc) == nil {
			info.Recommendations = extDoc.Recommendations
		}
	}

	// 4. Count tasks, launch configs, and snippets
	info.TasksCount = len(ParseVSCodeTasks(root))
	info.LaunchCount = len(ParseVSCodeLaunch(root))
	info.SnippetsCount = len(LoadVSCodeSnippets(root))

	return info
}

// ParseVSCodeTasks imports .vscode/tasks.json into JetLite Run Configurations.
func ParseVSCodeTasks(root string) []ImportedRunTask {
	if root == "" {
		return nil
	}
	raw, err := os.ReadFile(filepath.Join(root, ".vscode", "tasks.json"))
	if err != nil {
		return nil
	}
	var doc struct {
		Tasks []struct {
			Label   string        `json:"label"`
			Type    string        `json:"type"`
			Command string        `json:"command"`
			Args    []interface{} `json:"args"`
			Options struct {
				Cwd string            `json:"cwd"`
				Env map[string]string `json:"env"`
			} `json:"options"`
		} `json:"tasks"`
	}
	if json.Unmarshal([]byte(StripJSONC(string(StripBOM(raw)))), &doc) != nil {
		return nil
	}
	var out []ImportedRunTask
	for i, t := range doc.Tasks {
		cmd := strings.TrimSpace(expandVSCodeVars(t.Command, root))
		if cmd == "" {
			continue
		}
		var args []string
		for _, a := range t.Args {
			switch v := a.(type) {
			case string:
				args = append(args, expandVSCodeVars(v, root))
			case map[string]interface{}:
				if s, ok := v["value"].(string); ok {
					args = append(args, expandVSCodeVars(s, root))
				}
			}
		}
		label := t.Label
		if label == "" {
			label = fmt.Sprintf("VS Code Task #%d", i+1)
		}
		cwd := expandVSCodeVars(t.Options.Cwd, root)
		if cwd == "" {
			cwd = root
		}
		out = append(out, ImportedRunTask{
			ID:      fmt.Sprintf("vscode-task-%d-%s", i, slugify(label)),
			Name:    "VS Code · " + label,
			Type:    "vscode-task",
			Command: cmd,
			Args:    args,
			Cwd:     cwd,
			Env:     t.Options.Env,
			Source:  ".vscode/tasks.json",
		})
	}
	return out
}

// ParseVSCodeLaunch imports .vscode/launch.json runnable entries into JetLite Run Configurations.
func ParseVSCodeLaunch(root string) []ImportedRunTask {
	if root == "" {
		return nil
	}
	raw, err := os.ReadFile(filepath.Join(root, ".vscode", "launch.json"))
	if err != nil {
		return nil
	}
	var doc struct {
		Configurations []struct {
			Name    string            `json:"name"`
			Type    string            `json:"type"`
			Request string            `json:"request"`
			Program string            `json:"program"`
			Module  string            `json:"module"`
			Args    []string          `json:"args"`
			Cwd     string            `json:"cwd"`
			Env     map[string]string `json:"env"`
		} `json:"configurations"`
	}
	if json.Unmarshal([]byte(StripJSONC(string(StripBOM(raw)))), &doc) != nil {
		return nil
	}
	var out []ImportedRunTask
	for i, c := range doc.Configurations {
		if c.Request == "attach" {
			continue
		}
		prog := expandVSCodeVars(c.Program, root)
		cwd := expandVSCodeVars(c.Cwd, root)
		if cwd == "" {
			cwd = root
		}
		var expandedArgs []string
		for _, a := range c.Args {
			expandedArgs = append(expandedArgs, expandVSCodeVars(a, root))
		}
		t := strings.ToLower(c.Type)
		cmd := ""
		var args []string
		switch {
		case strings.Contains(t, "python") || strings.Contains(t, "debugpy"):
			cmd = "python3"
			if c.Module != "" {
				args = append([]string{"-m", c.Module}, expandedArgs...)
			} else if prog != "" {
				args = append([]string{prog}, expandedArgs...)
			}
		case t == "node" || t == "pwa-node":
			cmd = "node"
			if prog != "" {
				args = append([]string{prog}, expandedArgs...)
			}
		case t == "go":
			cmd = "go"
			target := prog
			if target == "" {
				target = "."
			}
			args = append([]string{"run", target}, expandedArgs...)
		case t == "java":
			cmd = "mvn"
			args = []string{"spring-boot:run"}
		default:
			if prog != "" {
				cmd = prog
				args = expandedArgs
			}
		}
		if cmd == "" {
			continue
		}
		name := c.Name
		if name == "" {
			name = fmt.Sprintf("Launch #%d", i+1)
		}
		out = append(out, ImportedRunTask{
			ID:      fmt.Sprintf("vscode-launch-%d-%s", i, slugify(name)),
			Name:    "Launch · " + name,
			Type:    "vscode-launch",
			Command: cmd,
			Args:    args,
			Cwd:     cwd,
			Env:     c.Env,
			Source:  ".vscode/launch.json",
		})
	}
	return out
}

func expandVSCodeVars(s, root string) string {
	s = strings.ReplaceAll(s, "${workspaceFolder}", root)
	s = strings.ReplaceAll(s, "${workspaceRoot}", root)
	s = strings.ReplaceAll(s, "${workspaceFolderBasename}", filepath.Base(root))
	return s
}

// LoadVSCodeSnippets loads project .vscode/*.code-snippets into JetLite LiveTemplates!
func LoadVSCodeSnippets(root string) []LiveTemplate {
	if root == "" {
		return nil
	}
	vsDir := filepath.Join(root, ".vscode")
	entries, err := os.ReadDir(vsDir)
	if err != nil {
		return nil
	}
	var out []LiveTemplate
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".code-snippets") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(vsDir, e.Name()))
		if err != nil {
			continue
		}
		var doc map[string]struct {
			Scope       string      `json:"scope"`
			Prefix      interface{} `json:"prefix"`
			Body        interface{} `json:"body"`
			Description string      `json:"description"`
		}
		if json.Unmarshal([]byte(StripJSONC(string(StripBOM(raw)))), &doc) != nil {
			continue
		}
		for name, snip := range doc {
			var prefixes []string
			switch p := snip.Prefix.(type) {
			case string:
				prefixes = []string{p}
			case []interface{}:
				for _, item := range p {
					if s, ok := item.(string); ok {
						prefixes = append(prefixes, s)
					}
				}
			}
			bodyStr := ""
			switch b := snip.Body.(type) {
			case string:
				bodyStr = b
			case []interface{}:
				var lines []string
				for _, item := range b {
					if s, ok := item.(string); ok {
						lines = append(lines, s)
					}
				}
				bodyStr = strings.Join(lines, "\n")
			}
			if bodyStr == "" {
				continue
			}
			langs := []string{"java", "python", "typescript", "javascript", "go", "sql"}
			if strings.TrimSpace(snip.Scope) != "" {
				langs = nil
				for _, sc := range strings.Split(snip.Scope, ",") {
					sc = strings.TrimSpace(sc)
					if sc != "" {
						langs = append(langs, sc)
					}
				}
			}
			desc := snip.Description
			if desc == "" {
				desc = "VS Code Snippet: " + name
			}
			for _, pref := range prefixes {
				for _, lg := range langs {
					out = append(out, LiveTemplate{
						Abbrev:      pref,
						Description: desc,
						Language:    lg,
						Template:    bodyStr,
					})
				}
			}
		}
	}
	return out
}

// ==================== ECLIPSE FORMATS (.project, .classpath, .settings, *.launch) ====================

type eclipseProjectXML struct {
	Name      string `xml:"name"`
	BuildSpec struct {
		BuildCommands []struct {
			Name string `xml:"name"`
		} `xml:"buildCommand"`
	} `xml:"buildSpec"`
	Natures struct {
		Nature []string `xml:"nature"`
	} `xml:"natures"`
}

type eclipseClasspathXML struct {
	Entries []struct {
		Kind string `xml:"kind,attr"`
		Path string `xml:"path,attr"`
	} `xml:"classpathentry"`
}

func InspectEclipseProject(root string) *EclipseInfo {
	info := &EclipseInfo{
		Natures:     []string{},
		Builders:    []string{},
		SourceDirs:  []string{},
		Libraries:   []string{},
		LaunchFiles: []string{},
		Prefs:       map[string]string{},
	}
	if root == "" {
		return info
	}

	// 1. .project
	if raw, err := os.ReadFile(filepath.Join(root, ".project")); err == nil {
		var p eclipseProjectXML
		if xml.Unmarshal(StripBOM(raw), &p) == nil {
			info.HasEclipseProject = true
			info.ProjectName = strings.TrimSpace(p.Name)
			for _, n := range p.Natures.Nature {
				n = strings.TrimSpace(n)
				if n != "" {
					info.Natures = append(info.Natures, shortEclipseNature(n))
				}
			}
			for _, b := range p.BuildSpec.BuildCommands {
				if strings.TrimSpace(b.Name) != "" {
					info.Builders = append(info.Builders, b.Name)
				}
			}
		}
	}

	// 2. .classpath
	if raw, err := os.ReadFile(filepath.Join(root, ".classpath")); err == nil {
		var cp eclipseClasspathXML
		if xml.Unmarshal(StripBOM(raw), &cp) == nil {
			info.HasClasspath = true
			for _, e := range cp.Entries {
				switch e.Kind {
				case "src":
					info.SourceDirs = append(info.SourceDirs, e.Path)
				case "output":
					info.OutputDir = e.Path
				case "con":
					if strings.Contains(e.Path, "JRE_CONTAINER") {
						parts := strings.Split(e.Path, "/")
						info.JREContainer = parts[len(parts)-1]
					}
				case "lib", "var":
					info.Libraries = append(info.Libraries, e.Path)
				}
			}
		}
	}

	// 3. .settings/*.prefs
	settingsDir := filepath.Join(root, ".settings")
	if entries, err := os.ReadDir(settingsDir); err == nil {
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(e.Name(), ".prefs") {
				continue
			}
			raw, err := os.ReadFile(filepath.Join(settingsDir, e.Name()))
			if err != nil {
				continue
			}
			for _, line := range strings.Split(string(StripBOM(raw)), "\n") {
				line = strings.TrimSpace(line)
				if line == "" || strings.HasPrefix(line, "#") {
					continue
				}
				if kv := strings.SplitN(line, "=", 2); len(kv) == 2 {
					k := strings.TrimSpace(kv[0])
					v := strings.TrimSpace(kv[1])
					info.Prefs[k] = v
					if strings.HasSuffix(k, "compiler.compliance") {
						info.JavaCompliance = v
					}
					if strings.HasPrefix(k, "encoding/") {
						info.Encoding = v
					}
					if strings.HasSuffix(k, "tabulation.size") {
						if n, err := strconv.Atoi(v); err == nil && n >= 2 && n <= 8 {
							info.TabSize = n
						}
					}
				}
			}
		}
	}

	// 4. Discover *.launch files
	for _, rc := range ParseEclipseLaunches(root) {
		info.LaunchFiles = append(info.LaunchFiles, rc.Name)
	}
	return info
}

func shortEclipseNature(n string) string {
	switch {
	case strings.Contains(n, "javanature"):
		return "Java"
	case strings.Contains(n, "maven2Nature"):
		return "Maven (m2e)"
	case strings.Contains(n, "gradle"):
		return "Gradle (Buildship)"
	case strings.Contains(n, "pythonNature"):
		return "PyDev"
	case strings.Contains(n, "spring"):
		return "Spring"
	case strings.Contains(n, "wst.jsdt"):
		return "JavaScript/Web"
	default:
		parts := strings.Split(n, ".")
		return parts[len(parts)-1]
	}
}

type eclipseLaunchXML struct {
	Type       string `xml:"type,attr"`
	StringAttr []struct {
		Key   string `xml:"key,attr"`
		Value string `xml:"value,attr"`
	} `xml:"stringAttribute"`
}

// ParseEclipseLaunches parses Eclipse *.launch XML files into JetLite Run Configurations.
func ParseEclipseLaunches(root string) []ImportedRunTask {
	if root == "" {
		return nil
	}
	var launchPaths []string
	// Check root and 1-level subdirs (e.g. .launch/ or launch/)
	if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".launch") {
				launchPaths = append(launchPaths, filepath.Join(root, e.Name()))
			} else if e.IsDir() && (e.Name() == ".launch" || e.Name() == "launch" || e.Name() == ".settings") {
				if sub, err := os.ReadDir(filepath.Join(root, e.Name())); err == nil {
					for _, se := range sub {
						if !se.IsDir() && strings.HasSuffix(strings.ToLower(se.Name()), ".launch") {
							launchPaths = append(launchPaths, filepath.Join(root, e.Name(), se.Name()))
						}
					}
				}
			}
		}
	}
	var out []ImportedRunTask
	for i, lp := range launchPaths {
		raw, err := os.ReadFile(lp)
		if err != nil {
			continue
		}
		var doc eclipseLaunchXML
		if xml.Unmarshal(StripBOM(raw), &doc) != nil {
			continue
		}
		attrs := map[string]string{}
		for _, a := range doc.StringAttr {
			attrs[a.Key] = a.Value
		}
		name := strings.TrimSuffix(filepath.Base(lp), ".launch")
		t := strings.ToLower(doc.Type)
		cmd := ""
		var args []string
		switch {
		case strings.Contains(t, "maven"):
			cmd = "mvn"
			if g := strings.TrimSpace(attrs["M2_GOALS"]); g != "" {
				args = strings.Fields(g)
			} else {
				args = []string{"test"}
			}
		case strings.Contains(t, "junit"):
			cmd = "mvn"
			if mc := attrs["org.eclipse.jdt.launching.MAIN_TYPE"]; mc != "" {
				args = []string{"test", "-Dtest=" + mc}
			} else {
				args = []string{"test"}
			}
		case strings.Contains(t, "localjavaapplication"):
			cmd = "java"
			if vm := strings.TrimSpace(attrs["org.eclipse.jdt.launching.VM_ARGUMENTS"]); vm != "" {
				args = append(args, strings.Fields(vm)...)
			}
			// Include bin / target/classes automatically if present
			cp := "bin"
			if _, err := os.Stat(filepath.Join(root, "target", "classes")); err == nil {
				cp = filepath.Join("target", "classes")
			}
			args = append(args, "-cp", cp)
			if mc := attrs["org.eclipse.jdt.launching.MAIN_TYPE"]; mc != "" {
				args = append(args, mc)
			}
			if pa := strings.TrimSpace(attrs["org.eclipse.jdt.launching.PROGRAM_ARGUMENTS"]); pa != "" {
				args = append(args, strings.Fields(pa)...)
			}
		case strings.Contains(t, "externaltools"):
			if loc := strings.TrimSpace(attrs["org.eclipse.ui.externaltools.ATTR_LOCATION"]); loc != "" {
				cmd = strings.ReplaceAll(loc, "${workspace_loc}", root)
				if ta := strings.TrimSpace(attrs["org.eclipse.ui.externaltools.ATTR_TOOL_ARGUMENTS"]); ta != "" {
					args = strings.Fields(strings.ReplaceAll(ta, "${workspace_loc}", root))
				}
			}
		}
		if cmd == "" {
			continue
		}
		out = append(out, ImportedRunTask{
			ID:      fmt.Sprintf("eclipse-launch-%d-%s", i, slugify(name)),
			Name:    "Eclipse · " + name,
			Type:    "eclipse-launch",
			Command: cmd,
			Args:    args,
			Cwd:     root,
			Source:  filepath.Base(lp),
		})
	}
	return out
}

// ParsePackageJSONScripts & ParseMakefileTargets so Node/Web/C/Go/Make projects work out of the box!
func ParseUniversalProjectTasks(root string) []ImportedRunTask {
	if root == "" {
		return nil
	}
	var out []ImportedRunTask

	// 1. package.json scripts (detect pnpm / yarn / npm)
	if raw, err := os.ReadFile(filepath.Join(root, "package.json")); err == nil {
		var pkg struct {
			Scripts map[string]string `json:"scripts"`
		}
		if json.Unmarshal(StripBOM(raw), &pkg) == nil && len(pkg.Scripts) > 0 {
			pm := "npm"
			if _, err := os.Stat(filepath.Join(root, "pnpm-lock.yaml")); err == nil {
				pm = "pnpm"
			} else if _, err := os.Stat(filepath.Join(root, "yarn.lock")); err == nil {
				pm = "yarn"
			}
			order := []string{"dev", "start", "build", "test", "lint", "typecheck"}
			added := map[string]bool{}
			addScript := func(k string) {
				if _, ok := pkg.Scripts[k]; !ok || added[k] {
					return
				}
				added[k] = true
				out = append(out, ImportedRunTask{
					ID:      "pkg-" + slugify(k),
					Name:    fmt.Sprintf("%s run %s", pm, k),
					Type:    "npm",
					Command: pm,
					Args:    []string{"run", k},
					Cwd:     root,
					Source:  "package.json",
				})
			}
			for _, k := range order {
				addScript(k)
			}
			for k := range pkg.Scripts {
				if len(added) >= 10 {
					break
				}
				addScript(k)
			}
		}
	}

	// 2. Makefile targets
	if raw, err := os.ReadFile(filepath.Join(root, "Makefile")); err == nil {
		reTarget := regexp.MustCompile(`^([A-Za-z0-9][A-Za-z0-9._-]*):`)
		count := 0
		for _, line := range strings.Split(string(StripBOM(raw)), "\n") {
			if m := reTarget.FindStringSubmatch(line); m != nil && !strings.HasPrefix(m[1], ".") {
				out = append(out, ImportedRunTask{
					ID:      "make-" + slugify(m[1]),
					Name:    "make " + m[1],
					Type:    "make",
					Command: "make",
					Args:    []string{m[1]},
					Cwd:     root,
					Source:  "Makefile",
				})
				count++
				if count >= 8 {
					break
				}
			}
		}
	}
	return out
}

// ==================== VS CODE (.vsix / *-color-theme.json) & ECLIPSE (.epf) THEME IMPORTER ====================

// ParseVSCodeColorThemeJSON converts a VS Code color theme JSONC file into a native JetLite ImportedTheme.
func ParseVSCodeColorThemeJSON(data []byte, fallbackName string) (*ImportedTheme, error) {
	cleaned := StripJSONC(string(StripBOM(data)))
	var doc struct {
		Name        string            `json:"name"`
		Type        string            `json:"type"`
		Colors      map[string]string `json:"colors"`
		TokenColors []struct {
			Scope    interface{} `json:"scope"`
			Settings struct {
				Foreground string `json:"foreground"`
				Background string `json:"background"`
				FontStyle  string `json:"fontStyle"`
			} `json:"settings"`
		} `json:"tokenColors"`
	}
	if err := json.Unmarshal([]byte(cleaned), &doc); err != nil {
		return nil, fmt.Errorf("invalid VS Code theme JSON: %w", err)
	}
	if len(doc.Colors) == 0 && len(doc.TokenColors) == 0 {
		return nil, fmt.Errorf("file does not contain VS Code theme colors or tokenColors")
	}
	name := doc.Name
	if name == "" {
		name = strings.TrimSuffix(fallbackName, filepath.Ext(fallbackName))
	}
	isDark := strings.ToLower(doc.Type) != "light" && !strings.Contains(strings.ToLower(name), "light")
	th := &ImportedTheme{
		ID:         "vscode-" + slugify(name),
		Name:       name + " (VS Code)",
		Dark:       isDark,
		Source:     "vscode-theme",
		UIColors:   map[string]string{},
		EditorCols: map[string]string{},
		TokenRules: []TokenRule{},
	}
	if bg := normalizeHex(doc.Colors["editor.background"]); bg != "" {
		th.EditorCols["editor.background"] = bg
		th.UIColors["--bg-editor"] = bg
	}
	if fg := normalizeHex(doc.Colors["editor.foreground"]); fg != "" {
		th.EditorCols["editor.foreground"] = fg
		th.UIColors["--text-primary"] = fg
	}
	if sb := normalizeHex(doc.Colors["sideBar.background"]); sb != "" {
		th.UIColors["--bg-panel"] = sb
	}
	if ac := normalizeHex(doc.Colors["focusBorder"]); ac != "" {
		th.UIColors["--accent"] = ac
	} else if ac := normalizeHex(doc.Colors["button.background"]); ac != "" {
		th.UIColors["--accent"] = ac
	}
	if sel := normalizeHex(doc.Colors["editor.selectionBackground"]); sel != "" {
		th.EditorCols["editor.selectionBackground"] = sel
	}
	if lh := normalizeHex(doc.Colors["editor.lineHighlightBackground"]); lh != "" {
		th.EditorCols["editor.lineHighlightBackground"] = lh
	}

	mapScope := func(sc string) string {
		sc = strings.ToLower(strings.TrimSpace(sc))
		switch {
		case strings.HasPrefix(sc, "comment"):
			return "comment"
		case strings.HasPrefix(sc, "keyword") || strings.HasPrefix(sc, "storage"):
			return "keyword"
		case strings.HasPrefix(sc, "string"):
			return "string"
		case strings.HasPrefix(sc, "constant.numeric"):
			return "number"
		case strings.HasPrefix(sc, "entity.name.function") || strings.HasPrefix(sc, "support.function"):
			return "function"
		case strings.HasPrefix(sc, "entity.name.type") || strings.HasPrefix(sc, "entity.name.class") || strings.HasPrefix(sc, "support.type"):
			return "type"
		case strings.HasPrefix(sc, "variable"):
			return "identifier"
		case strings.HasPrefix(sc, "entity.name.tag"):
			return "tag"
		default:
			return ""
		}
	}

	seenTok := map[string]bool{}
	for _, tc := range doc.TokenColors {
		fg := strings.TrimPrefix(normalizeHex(tc.Settings.Foreground), "#")
		if fg == "" {
			continue
		}
		var scopes []string
		switch sc := tc.Scope.(type) {
		case string:
			scopes = strings.Split(sc, ",")
		case []interface{}:
			for _, x := range sc {
				if s, ok := x.(string); ok {
					scopes = append(scopes, s)
				}
			}
		}
		for _, sc := range scopes {
			tok := mapScope(sc)
			if tok != "" && !seenTok[tok] {
				seenTok[tok] = true
				th.TokenRules = append(th.TokenRules, TokenRule{
					Token:      tok,
					Foreground: fg,
					FontStyle:  tc.Settings.FontStyle,
				})
			}
		}
	}
	return th, nil
}

// ParseVSCodeVSIX extracts the color theme JSON from a VS Code .vsix extension archive!
func ParseVSCodeVSIX(data []byte, filename string) (*ImportedTheme, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, fmt.Errorf("invalid .vsix archive: %w", err)
	}
	var pkgThemePath string
	var fallbackJSON []byte
	var fallbackName string

	for _, f := range zr.File {
		lower := strings.ToLower(f.Name)
		if lower == "extension/package.json" || strings.HasSuffix(lower, "/package.json") {
			if rc, err := f.Open(); err == nil {
				var buf bytes.Buffer
				_, _ = buf.ReadFrom(rc)
				_ = rc.Close()
				var pkg struct {
					Contributes struct {
						Themes []struct {
							Label string `json:"label"`
							Path  string `json:"path"`
						} `json:"themes"`
					} `json:"contributes"`
				}
				if json.Unmarshal(StripBOM(buf.Bytes()), &pkg) == nil && len(pkg.Contributes.Themes) > 0 {
					p := strings.TrimPrefix(pkg.Contributes.Themes[0].Path, "./")
					pkgThemePath = strings.ToLower("extension/" + p)
					fallbackName = pkg.Contributes.Themes[0].Label
				}
			}
		}
	}

	for _, f := range zr.File {
		lower := strings.ToLower(f.Name)
		if (pkgThemePath != "" && lower == pkgThemePath) ||
			(strings.Contains(lower, "themes/") && strings.HasSuffix(lower, ".json")) {
			if rc, err := f.Open(); err == nil {
				var buf bytes.Buffer
				_, _ = buf.ReadFrom(rc)
				_ = rc.Close()
				if pkgThemePath != "" && lower == pkgThemePath {
					th, err := ParseVSCodeColorThemeJSON(buf.Bytes(), nonEmptyStr(fallbackName, filepath.Base(f.Name)))
					if err == nil {
						th.Source = "vscode-vsix"
						return th, nil
					}
				}
				if fallbackJSON == nil {
					fallbackJSON = buf.Bytes()
					fallbackName = filepath.Base(f.Name)
				}
			}
		}
	}
	if fallbackJSON != nil {
		th, err := ParseVSCodeColorThemeJSON(fallbackJSON, nonEmptyStr(fallbackName, filename))
		if err == nil {
			th.Source = "vscode-vsix"
			return th, nil
		}
	}
	return nil, fmt.Errorf("no VS Code color theme found inside %s", filename)
}

// ParseEclipseEPF parses Eclipse Color Theme / Preferences (.epf) files into a JetLite ImportedTheme!
func ParseEclipseEPF(data []byte, filename string) (*ImportedTheme, error) {
	lines := strings.Split(string(StripBOM(data)), "\n")
	rgbToHex := func(val string) string {
		parts := strings.Split(strings.TrimSpace(val), ",")
		if len(parts) != 3 {
			return normalizeHex(val)
		}
		r, err1 := strconv.Atoi(strings.TrimSpace(parts[0]))
		g, err2 := strconv.Atoi(strings.TrimSpace(parts[1]))
		b, err3 := strconv.Atoi(strings.TrimSpace(parts[2]))
		if err1 != nil || err2 != nil || err3 != nil {
			return ""
		}
		return fmt.Sprintf("#%02x%02x%02x", r, g, b)
	}
	name := strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename))
	th := &ImportedTheme{
		ID:         "eclipse-" + slugify(name),
		Name:       name + " (Eclipse)",
		Dark:       true,
		Source:     "eclipse-epf",
		UIColors:   map[string]string{},
		EditorCols: map[string]string{},
		TokenRules: []TokenRule{},
	}
	foundColors := 0
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "!") {
			continue
		}
		kv := strings.SplitN(line, "=", 2)
		if len(kv) != 2 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(kv[0]))
		hex := rgbToHex(kv[1])
		if hex == "" {
			continue
		}
		bare := strings.TrimPrefix(hex, "#")
		switch {
		case strings.HasSuffix(k, "abstracttexteditor.color.background"):
			th.EditorCols["editor.background"] = hex
			th.UIColors["--bg-editor"] = hex
			// Detect light vs dark by luminance
			if r, err := strconv.ParseInt(bare[:2], 16, 64); err == nil && r > 180 {
				th.Dark = false
			}
			foundColors++
		case strings.HasSuffix(k, "abstracttexteditor.color.foreground"):
			th.EditorCols["editor.foreground"] = hex
			th.UIColors["--text-primary"] = hex
			foundColors++
		case strings.Contains(k, "java_keyword"):
			th.TokenRules = append(th.TokenRules, TokenRule{Token: "keyword", Foreground: bare, FontStyle: "bold"})
			foundColors++
		case strings.Contains(k, "java_string"):
			th.TokenRules = append(th.TokenRules, TokenRule{Token: "string", Foreground: bare})
			foundColors++
		case strings.Contains(k, "java_single_line_comment") || strings.Contains(k, "java_multi_line_comment"):
			th.TokenRules = append(th.TokenRules, TokenRule{Token: "comment", Foreground: bare, FontStyle: "italic"})
			foundColors++
		case strings.Contains(k, "java_method_name"):
			th.TokenRules = append(th.TokenRules, TokenRule{Token: "function", Foreground: bare})
			foundColors++
		}
	}
	if foundColors == 0 {
		return nil, fmt.Errorf("no Eclipse color keys found in %s", filename)
	}
	return th, nil
}

func nonEmptyStr(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

var reNonSlug = regexp.MustCompile(`[^a-z0-9]+`)

func slugify(s string) string {
	out := reNonSlug.ReplaceAllString(strings.ToLower(strings.TrimSpace(s)), "-")
	out = strings.Trim(out, "-")
	if out == "" {
		return "item"
	}
	return out
}
