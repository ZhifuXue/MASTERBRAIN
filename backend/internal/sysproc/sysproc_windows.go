//go:build windows

package sysproc

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

const (
	winDetachedProcess       = 0x00000008
	winCreateNewProcessGroup = 0x00000200
)

// HideWindow prevents background console tools (git, reg, javac, python, etc.) from flashing
// black CMD windows on Windows desktop launches.
func HideWindow(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
}

// ConfigureDetached spawns a child command in its own detached process group with no visible console,
// surviving parent termination (used by seamless self-updater scripts).
func ConfigureDetached(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= winCreateNewProcessGroup | winDetachedProcess
}

// RevealInFileManager opens Windows Explorer highlighting absPath, safely handling spaces and Unicode.
func RevealInFileManager(absPath string) error {
	clean := filepath.Clean(absPath)
	// Strip any stray quotes to prevent command-line injection into explorer.exe
	safe := strings.ReplaceAll(clean, `"`, "")
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine: fmt.Sprintf(`explorer.exe /select,"%s"`, safe),
	}
	return cmd.Start()
}
