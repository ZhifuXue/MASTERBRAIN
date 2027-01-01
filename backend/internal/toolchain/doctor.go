package toolchain

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type ToolCheck struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"` // "vcs", "runtime", "build", "ai", "lint"
	Found    bool   `json:"found"`
	Path     string `json:"path,omitempty"`
	Version  string `json:"version,omitempty"`
	Hint     string `json:"hint,omitempty"`
}

type EnvironmentDoctorReport struct {
	OS         string      `json:"os"`
	Arch       string      `json:"arch"`
	NumCPU     int         `json:"numCpu"`
	Shell      string      `json:"shell"`
	PathCount  int         `json:"pathEntries"`
	Tools      []ToolCheck `json:"tools"`
	ReadyCount int         `json:"readyCount"`
}

// IsWindowsStoreStub detects the 0-byte Microsoft Store alias stubs (WindowsApps\python3.exe)
// that silently fail or open the Windows Store instead of running Python.
func IsWindowsStoreStub(p string) bool {
	if runtime.GOOS != "windows" {
		return false
	}
	lower := strings.ToLower(p)
	if !strings.Contains(lower, `\microsoft\windowsapps\`) {
		return false
	}
	if st, err := os.Stat(p); err == nil && st.Size() == 0 {
		return true
	}
	return true
}

// ResolveExecutable resolves a command cleanly across macOS, Linux, and Windows,
// avoiding Windows Store python3 stubs and wrapping .ps1 scripts safely.
func ResolveExecutable(command string, args []string) (string, []string) {
	if runtime.GOOS == "windows" {
		lower := strings.ToLower(command)
		if lower == "python3" {
			if p, err := exec.LookPath("python3"); err == nil && !IsWindowsStoreStub(p) {
				command = p
			} else if p, err := exec.LookPath("python"); err == nil && !IsWindowsStoreStub(p) {
				command = p
			} else if p, err := exec.LookPath("py"); err == nil {
				return p, append([]string{"-3"}, args...)
			}
		}
		if strings.HasSuffix(strings.ToLower(command), ".ps1") {
			return "powershell.exe", append([]string{"-NoProfile", "-ExecutionPolicy", "Bypass", "-File", command}, args...)
		}
	}
	return command, args
}

func probeToolVersion(bin string, versionArgs ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if len(versionArgs) == 0 {
		versionArgs = []string{"--version"}
	}
	cmdBin, cmdArgs := ResolveExecutable(bin, versionArgs)
	cmd := exec.CommandContext(ctx, cmdBin, cmdArgs...)
	configureProcessGroup(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil && len(out) == 0 {
		return ""
	}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		line = strings.TrimSpace(strings.TrimRight(line, "\r"))
		if line != "" {
			if len(line) > 72 {
				return line[:72]
			}
			return line
		}
	}
	return ""
}

func lookBestTool(names ...string) string {
	for _, n := range names {
		if p, err := exec.LookPath(n); err == nil && !IsWindowsStoreStub(p) {
			return p
		}
	}
	return ""
}

// RunEnvironmentDoctor checks all common developer toolchains & AI CLIs in <2s so any
// user immediately sees what is ready out-of-the-box vs optional to install.
func RunEnvironmentDoctor() EnvironmentDoctorReport {
	shell := os.Getenv("SHELL")
	if runtime.GOOS == "windows" {
		shell = "powershell.exe"
	}
	pathList := filepath.SplitList(os.Getenv("PATH"))

	specs := []struct {
		id, name, cat, hint string
		bins                []string
		verArgs             []string
	}{
		{"git", "Git", "vcs", "Required for Git Commit, Blame & Log Graph", []string{"git"}, []string{"--version"}},
		{"java", "Java JDK", "runtime", "Optional: needed for Java / Maven / Gradle projects", []string{"java"}, []string{"-version"}},
		{"mvn", "Apache Maven", "build", "Optional: projects with ./mvnw work automatically", []string{"mvn"}, []string{"-v"}},
		{"gradle", "Gradle", "build", "Optional: projects with ./gradlew work automatically", []string{"gradle"}, []string{"--version"}},
		{"python", "Python 3", "runtime", "Optional: needed for Python / PyCharm workflows", []string{"python3", "python"}, []string{"--version"}},
		{"node", "Node.js", "runtime", "Optional: needed for npm/Vite/TS projects & JS diagnostics", []string{"node"}, []string{"--version"}},
		{"go", "Go Toolchain", "runtime", "Optional: needed for Go projects & go vet", []string{"go"}, []string{"version"}},
		{"ruff", "Ruff (Python Lint)", "lint", "Optional: ultra-fast Python linting & formatting", []string{"ruff"}, []string{"--version"}},
		{"claude", "Claude Code CLI", "ai", "Optional: npm i -g @anthropic-ai/claude-code", []string{"claude"}, []string{"--version"}},
		{"codex", "OpenAI Codex CLI", "ai", "Optional: npm i -g @openai/codex", []string{"codex"}, []string{"--version"}},
		{"agy", "Antigravity CLI", "ai", "Optional: connect local Antigravity CLI", []string{"agy", "antigravity"}, []string{"--version"}},
	}

	tools := make([]ToolCheck, 0, len(specs))
	ready := 0
	for _, s := range specs {
		p := lookBestTool(s.bins...)
		tc := ToolCheck{
			ID:       s.id,
			Name:     s.name,
			Category: s.cat,
			Found:    p != "",
			Path:     p,
			Hint:     s.hint,
		}
		if p != "" {
			tc.Version = probeToolVersion(p, s.verArgs...)
			ready++
		}
		tools = append(tools, tc)
	}

	return EnvironmentDoctorReport{
		OS:         runtime.GOOS,
		Arch:       runtime.GOARCH,
		NumCPU:     runtime.NumCPU(),
		Shell:      shell,
		PathCount:  len(pathList),
		Tools:      tools,
		ReadyCount: ready,
	}
}
