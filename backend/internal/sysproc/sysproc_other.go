//go:build !windows

package sysproc

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
)

// HideWindow is a no-op on POSIX platforms.
func HideWindow(cmd *exec.Cmd) {}

// ConfigureDetached places the child command in a new process group on POSIX platforms.
func ConfigureDetached(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
}

// RevealInFileManager reveals absPath in macOS Finder or Linux desktop file manager.
func RevealInFileManager(absPath string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("open", "-R", absPath).Start()
	}
	target := absPath
	if st, err := os.Stat(absPath); err == nil && !st.IsDir() {
		target = filepath.Dir(absPath)
	}
	return exec.Command("xdg-open", target).Start()
}
