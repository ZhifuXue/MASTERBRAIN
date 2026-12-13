//go:build !windows

package toolchain

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"strings"

	"github.com/creack/pty"
	"github.com/gorilla/websocket"
)

type termControlMsg struct {
	Type string `json:"type"` // "input", "resize"
	Data string `json:"data,omitempty"`
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
}

func ServeTerminalWS(ws *websocket.Conn, cwd string, initCmd string) error {
	shell := os.Getenv("SHELL")
	if shell == "" {
		if _, err := os.Stat("/bin/zsh"); err == nil {
			shell = "/bin/zsh"
		} else {
			shell = "/bin/bash"
		}
	}

	var cmd *exec.Cmd
	if strings.TrimSpace(initCmd) != "" {
		if strings.HasSuffix(shell, "fish") {
			cmd = exec.Command(shell, "-c", initCmd)
		} else {
			cmd = exec.Command(shell, "-l", "-c", initCmd)
		}
	} else {
		cmd = exec.Command(shell, "-l")
	}
	if cwd != "" {
		if st, err := os.Stat(cwd); err == nil && st.IsDir() {
			cmd.Dir = cwd
		}
	}
	if cmd.Dir == "" {
		if home, err := os.UserHomeDir(); err == nil {
			cmd.Dir = home
		}
	}
	env := append(os.Environ(), "TERM=xterm-256color", "COLORTERM=truecolor", "PYTHONUTF8=1")
	if os.Getenv("LANG") == "" {
		env = append(env, "LANG=en_US.UTF-8")
	}
	cmd.Env = env

	ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: 28, Cols: 110})
	if err != nil {
		return err
	}
	defer func() {
		_ = ptmx.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 8192)
		for {
			n, err := ptmx.Read(buf)
			if n > 0 {
				if werr := ws.WriteMessage(websocket.BinaryMessage, buf[:n]); werr != nil {
					return
				}
			}
			if err != nil {
				if err != io.EOF {
					_ = ws.WriteMessage(websocket.TextMessage, []byte("\r\n[Terminal closed]\r\n"))
				}
				return
			}
		}
	}()

	for {
		mt, msg, err := ws.ReadMessage()
		if err != nil {
			return nil
		}
		if mt == websocket.TextMessage && len(msg) > 0 && msg[0] == '{' {
			var ctrl termControlMsg
			if json.Unmarshal(msg, &ctrl) == nil && ctrl.Type != "" {
				switch ctrl.Type {
				case "resize":
					if ctrl.Cols > 0 && ctrl.Rows > 0 {
						_ = pty.Setsize(ptmx, &pty.Winsize{Cols: ctrl.Cols, Rows: ctrl.Rows})
					}
				case "input":
					_, _ = ptmx.Write([]byte(ctrl.Data))
				}
				continue
			}
		}
		_, _ = ptmx.Write(msg)
	}
}
