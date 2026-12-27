package workspace

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"
)

type IMLParsedModule struct {
	Name            string
	IMLPath         string
	ModuleDir       string
	ModuleKind      string // "java", "python", "web", "idea"
	JDKName         string
	JDKType         string
	SourceRoots     []string
	ResourceRoots   []string
	TestRoots       []string
	TestResRoots    []string
	ExcludedDirs    []string
	PackagePrefixes map[string]string // wsRel -> packagePrefix
	Libraries       []ExternalLibrary
}

var (
	reIMLAttr         = regexp.MustCompile(`([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"`)
	reIMLModuleEntry  = regexp.MustCompile(`<module\b([^>]*)/?>`)
	reIMLContentOpen  = regexp.MustCompile(`<content\b([^>]*)>`)
	reIMLSourceTag    = regexp.MustCompile(`<sourceFolder\b([^>]*)/?>`)
	reIMLExcludeTag   = regexp.MustCompile(`<excludeFolder\b([^>]*)/?>`)
	reIMLOrderTag     = regexp.MustCompile(`<orderEntry\b([^>]*)/?>`)
	reIMLLibRootTag   = regexp.MustCompile(`<root\b([^>]*)/?>`)
)

func parseAttrs(raw string) map[string]string {
	m := map[string]string{}
	for _, sub := range reIMLAttr.FindAllStringSubmatch(raw, -1) {
		m[sub[1]] = sub[2]
	}
	return m
}

func expandIMLURL(rawURL, moduleDir, projectRoot string) string {
	u := strings.TrimSpace(rawURL)
	if u == "" {
		return ""
	}
	for _, pfx := range []string{"file://", "jar://", "jrt://"} {
		u = strings.TrimPrefix(u, pfx)
	}
	if idx := strings.Index(u, "!/"); idx >= 0 {
		u = u[:idx]
	}
	u = strings.ReplaceAll(u, "$MODULE_DIR$", moduleDir)
	u = strings.ReplaceAll(u, "$PROJECT_DIR$", projectRoot)
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		u = strings.ReplaceAll(u, "$USER_HOME$", home)
	}
	return filepath.Clean(filepath.FromSlash(u))
}

// ParseWorkspaceIMLModules inspects .idea/modules.xml, .idea/*.iml, .idea/modules/**/*.iml,
// workspace *.iml files, and .idea/libraries/*.xml to extract complete JetBrains module structure.
func ParseWorkspaceIMLModules(root string) ([]IMLParsedModule, map[string]string, []ExternalLibrary) {
	roles := map[string]string{}
	if root == "" {
		return nil, roles, nil
	}
	ideaDir := filepath.Join(root, ".idea")
	seenIML := map[string]bool{}
	var imlFiles []string
	addIML := func(p string) {
		if p == "" || !strings.HasSuffix(strings.ToLower(p), ".iml") {
			return
		}
		clean := filepath.Clean(p)
		if seenIML[clean] {
			return
		}
		if st, err := os.Stat(clean); err == nil && !st.IsDir() {
			seenIML[clean] = true
			imlFiles = append(imlFiles, clean)
		}
	}

	// 1. Explicit modules listed in .idea/modules.xml
	if b, err := os.ReadFile(filepath.Join(ideaDir, "modules.xml")); err == nil {
		for _, mm := range reIMLModuleEntry.FindAllStringSubmatch(string(b), -1) {
			attrs := parseAttrs(mm[1])
			p := attrs["filepath"]
			if p == "" {
				p = attrs["fileurl"]
			}
			if p != "" {
				addIML(expandIMLURL(p, root, root))
			}
		}
	}

	// 2. Scan .idea/, .idea/modules/, and workspace directories (up to depth 2)
	for _, base := range []string{ideaDir, filepath.Join(ideaDir, "modules"), root} {
		_ = filepath.WalkDir(base, func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p != base {
					name := d.Name()
					if base == root && (strings.HasPrefix(name, ".") || DefaultIgnoredDirs[name] || name == "out") {
						return filepath.SkipDir
					}
					rel, _ := filepath.Rel(base, p)
					if strings.Count(filepath.ToSlash(rel), "/") > 2 {
						return filepath.SkipDir
					}
				}
				return nil
			}
			if strings.HasSuffix(strings.ToLower(d.Name()), ".iml") {
				addIML(p)
			}
			return nil
		})
	}

	// 3. Parse .idea/libraries/*.xml for project-level libraries
	projectLibMap := map[string]ExternalLibrary{}
	var allLibs []ExternalLibrary
	seenLib := map[string]bool{}
	if entries, err := os.ReadDir(filepath.Join(ideaDir, "libraries")); err == nil {
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".xml") {
				continue
			}
			b, err := os.ReadFile(filepath.Join(ideaDir, "libraries", e.Name()))
			if err != nil {
				continue
			}
			s := string(b)
			libName := strings.TrimSuffix(e.Name(), filepath.Ext(e.Name()))
			if nm := regexp.MustCompile(`<library\b[^>]*name="([^"]+)"`).FindStringSubmatch(s); nm != nil {
				libName = nm[1]
			}
			libPath := ""
			for _, rm := range reIMLLibRootTag.FindAllStringSubmatch(s, -1) {
				ra := parseAttrs(rm[1])
				if ra["url"] != "" {
					libPath = expandIMLURL(ra["url"], root, root)
					break
				}
			}
			kind := "idea-lib"
			ver := ""
			if strings.HasPrefix(libName, "Maven: ") {
				kind = "maven"
				parts := strings.Split(strings.TrimPrefix(libName, "Maven: "), ":")
				if len(parts) >= 3 {
					libName = parts[0] + ":" + parts[1]
					ver = parts[len(parts)-1]
				}
			} else if strings.HasPrefix(libName, "Gradle: ") {
				kind = "gradle"
				parts := strings.Split(strings.TrimPrefix(libName, "Gradle: "), ":")
				if len(parts) >= 3 {
					libName = parts[0] + ":" + parts[1]
					ver = parts[len(parts)-1]
				}
			}
			el := ExternalLibrary{Name: libName, Version: ver, Kind: kind, Scope: libPath}
			projectLibMap[libName] = el
			if !seenLib[libName+":"+ver] {
				seenLib[libName+":"+ver] = true
				allLibs = append(allLibs, el)
			}
		}
	}

	var modules []IMLParsedModule
	for _, imlPath := range imlFiles {
		data, err := os.ReadFile(imlPath)
		if err != nil {
			continue
		}
		txt := string(data)
		modName := strings.TrimSuffix(filepath.Base(imlPath), filepath.Ext(imlPath))

		// Note: When .iml lives directly inside `<root>/.idea/<name>.iml` (standard in PyCharm & WebStorm!),
		// JetBrains resolves `$MODULE_DIR$` inside `<root>/.idea/<name>.iml` to `<root>` (or `.idea` if relative `..`),
		// unless `<content url="file://$MODULE_DIR$">` explicitly targets the project root!
		imlDir := filepath.Dir(imlPath)
		effectiveModDir := imlDir
		if filepath.Clean(imlDir) == filepath.Clean(ideaDir) {
			effectiveModDir = root
		} else if strings.HasPrefix(filepath.ToSlash(imlDir), filepath.ToSlash(filepath.Join(ideaDir, "modules"))) {
			relMod, err := filepath.Rel(filepath.Join(ideaDir, "modules"), imlDir)
			if err == nil && relMod != "." {
				cand := filepath.Join(root, relMod)
				if st, sErr := os.Stat(cand); sErr == nil && st.IsDir() {
					effectiveModDir = cand
				}
			} else {
				effectiveModDir = root
			}
		}

		// Check `<content url="...">` to refine effectiveModDir if it points to a concrete root directory
		if cm := reIMLContentOpen.FindStringSubmatch(txt); cm != nil {
			ca := parseAttrs(cm[1])
			if cu := ca["url"]; cu != "" {
				resolvedContent := expandIMLURL(cu, effectiveModDir, root)
				if st, sErr := os.Stat(resolvedContent); sErr == nil && st.IsDir() {
					effectiveModDir = resolvedContent
				}
			}
		}

		modKind := "idea"
		lowTxt := strings.ToLower(txt)
		switch {
		case strings.Contains(lowTxt, "python_module") || strings.Contains(lowTxt, "python sdk"):
			modKind = "python"
		case strings.Contains(lowTxt, "web_module"):
			modKind = "node"
		case strings.Contains(lowTxt, "java_module"):
			modKind = "idea"
		}

		pm := IMLParsedModule{
			Name:            modName,
			IMLPath:         imlPath,
			ModuleDir:       effectiveModDir,
			ModuleKind:      modKind,
			PackagePrefixes: map[string]string{},
		}

		for _, sm := range reIMLSourceTag.FindAllStringSubmatch(txt, -1) {
			attrs := parseAttrs(sm[1])
			u := attrs["url"]
			if u == "" {
				continue
			}
			absSrc := expandIMLURL(u, effectiveModDir, root)
			st, sErr := os.Stat(absSrc)
			if sErr != nil || !st.IsDir() {
				continue
			}
			wsRel := relSlash(root, absSrc)
			if wsRel == "" {
				continue
			}
			role := "sources"
			tp := strings.ToLower(attrs["type"])
			switch {
			case tp == "java-test-resource":
				role = "test-resources"
			case tp == "java-resource":
				role = "resources"
			case strings.EqualFold(attrs["isTestSource"], "true") || strings.Contains(tp, "test"):
				role = "test-sources"
			}
			if wsRel != "." {
				roles[wsRel] = role
			}
			if pfx := strings.TrimSpace(attrs["packagePrefix"]); pfx != "" {
				pm.PackagePrefixes[wsRel] = pfx
			}
			switch role {
			case "sources":
				pm.SourceRoots = appendUniqueStr(pm.SourceRoots, wsRel)
			case "resources":
				pm.ResourceRoots = appendUniqueStr(pm.ResourceRoots, wsRel)
			case "test-sources":
				pm.TestRoots = appendUniqueStr(pm.TestRoots, wsRel)
			case "test-resources":
				pm.TestResRoots = appendUniqueStr(pm.TestResRoots, wsRel)
			}
		}

		for _, em := range reIMLExcludeTag.FindAllStringSubmatch(txt, -1) {
			attrs := parseAttrs(em[1])
			u := attrs["url"]
			if u == "" {
				continue
			}
			absEx := expandIMLURL(u, effectiveModDir, root)
			if wsRel := relSlash(root, absEx); wsRel != "" && wsRel != "." {
				roles[wsRel] = "excluded"
				pm.ExcludedDirs = appendUniqueStr(pm.ExcludedDirs, wsRel)
			}
		}

		for _, om := range reIMLOrderTag.FindAllStringSubmatch(txt, -1) {
			attrs := parseAttrs(om[1])
			switch attrs["type"] {
			case "jdk":
				pm.JDKName = attrs["jdkName"]
				pm.JDKType = attrs["jdkType"]
				if pm.JDKName != "" && !seenLib["jdk:"+pm.JDKName] {
					seenLib["jdk:"+pm.JDKName] = true
					allLibs = append(allLibs, ExternalLibrary{
						Name:  pm.JDKName,
						Kind:  "sdk",
						Scope: pm.JDKType,
					})
				}
			case "library":
				ln := attrs["name"]
				if ln != "" && !seenLib[ln+":"] {
					if existing, ok := projectLibMap[ln]; ok {
						pm.Libraries = append(pm.Libraries, existing)
					} else {
						seenLib[ln+":"] = true
						el := ExternalLibrary{Name: ln, Kind: "idea-lib", Scope: attrs["level"]}
						pm.Libraries = append(pm.Libraries, el)
						allLibs = append(allLibs, el)
					}
				}
			}
		}

		modules = append(modules, pm)
	}
	return modules, roles, allLibs
}

// ==================== TRANSPARENT CHARSET DETECTION & TRANSCODING ====================

func NormalizeCharset(cs string) string {
	switch strings.ToUpper(strings.TrimSpace(cs)) {
	case "", "UTF8", "UTF-8":
		return "UTF-8"
	case "UTF-8-BOM":
		return "UTF-8-BOM"
	case "GBK", "GB2312", "CP936", "MS936":
		return "GBK"
	case "GB18030":
		return "GB18030"
	case "UTF-16LE", "UTF16LE":
		return "UTF-16LE"
	case "UTF-16BE", "UTF16BE", "UTF-16":
		return "UTF-16BE"
	case "ISO-8859-1", "LATIN1", "WINDOWS-1252", "CP1252":
		return "ISO-8859-1"
	default:
		return "UTF-8"
	}
}

// DecodeTextBytes inspects BOM, configured .idea/encodings.xml charset, and UTF-8/GB18030 validity.
// Returns (utf8String, detectedCharset, isBinary).
func DecodeTextBytes(data []byte, preferredCharset string) (string, string, bool) {
	if len(data) == 0 {
		cs := NormalizeCharset(preferredCharset)
		return "", cs, false
	}

	// 1. Check explicit BOMs BEFORE IsBinaryBytes (UTF-16 text contains NUL bytes!)
	if bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}) {
		return string(data[3:]), "UTF-8-BOM", false
	}
	if bytes.HasPrefix(data, []byte{0xFF, 0xFE}) {
		dec := unicode.UTF16(unicode.LittleEndian, unicode.UseBOM).NewDecoder()
		if out, err := dec.Bytes(data); err == nil {
			return string(out), "UTF-16LE", false
		}
	}
	if bytes.HasPrefix(data, []byte{0xFE, 0xFF}) {
		dec := unicode.UTF16(unicode.BigEndian, unicode.UseBOM).NewDecoder()
		if out, err := dec.Bytes(data); err == nil {
			return string(out), "UTF-16BE", false
		}
	}

	pref := strings.ToUpper(strings.TrimSpace(preferredCharset))
	if pref == "UTF-16LE" {
		if out, err := unicode.UTF16(unicode.LittleEndian, unicode.IgnoreBOM).NewDecoder().Bytes(data); err == nil {
			return string(out), "UTF-16LE", false
		}
	} else if pref == "UTF-16BE" {
		if out, err := unicode.UTF16(unicode.BigEndian, unicode.IgnoreBOM).NewDecoder().Bytes(data); err == nil {
			return string(out), "UTF-16BE", false
		}
	}

	// 2. Binary check (NUL byte in first 8KB for non-UTF16 payloads)
	if IsBinaryBytes(data) {
		return "", "", true
	}

	// 3. Honor explicit .idea/encodings.xml non-UTF8 charset when configured
	switch pref {
	case "GBK", "GB2312", "CP936":
		if out, err := simplifiedchinese.GBK.NewDecoder().Bytes(data); err == nil {
			return string(out), "GBK", false
		}
	case "GB18030":
		if out, err := simplifiedchinese.GB18030.NewDecoder().Bytes(data); err == nil {
			return string(out), "GB18030", false
		}
	case "ISO-8859-1", "LATIN1", "WINDOWS-1252":
		if out, err := charmap.Windows1252.NewDecoder().Bytes(data); err == nil {
			return string(out), "ISO-8859-1", false
		}
	}

	// 4. Valid UTF-8
	if utf8.Valid(data) {
		return string(data), "UTF-8", false
	}

	// 5. Automatic GB18030/GBK fallback for legacy Chinese source files without .idea/encodings.xml
	if out, err := simplifiedchinese.GB18030.NewDecoder().Bytes(data); err == nil && utf8.Valid(out) && !bytes.ContainsRune(out, utf8.RuneError) {
		return string(out), "GBK", false
	}

	// 6. Latin-1 / Windows-1252 lossless byte fallback
	if out, err := charmap.Windows1252.NewDecoder().Bytes(data); err == nil {
		return string(out), "ISO-8859-1", false
	}
	return string(data), "UTF-8", false
}

// EncodeTextString encodes a UTF-8 editor string back into targetCharset for lossless round-trip saves.
func EncodeTextString(content string, targetCharset string) ([]byte, error) {
	switch NormalizeCharset(targetCharset) {
	case "UTF-8-BOM":
		return append([]byte{0xEF, 0xBB, 0xBF}, []byte(content)...), nil
	case "GBK":
		if out, err := simplifiedchinese.GBK.NewEncoder().Bytes([]byte(content)); err == nil {
			return out, nil
		}
		return simplifiedchinese.GB18030.NewEncoder().Bytes([]byte(content))
	case "GB18030":
		return simplifiedchinese.GB18030.NewEncoder().Bytes([]byte(content))
	case "UTF-16LE":
		out, err := unicode.UTF16(unicode.LittleEndian, unicode.ExpectBOM).NewEncoder().Bytes([]byte(content))
		return out, err
	case "UTF-16BE":
		out, err := unicode.UTF16(unicode.BigEndian, unicode.ExpectBOM).NewEncoder().Bytes([]byte(content))
		return out, err
	case "ISO-8859-1":
		if out, err := charmap.Windows1252.NewEncoder().Bytes([]byte(content)); err == nil {
			return out, nil
		}
		return []byte(content), nil
	default:
		return []byte(content), nil
	}
}
