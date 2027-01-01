//go:build windows

package toolchain

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"unicode/utf8"
	"unsafe"

	"github.com/gorilla/websocket"
)

type termControlMsg struct {
	Type string `json:"type"`
	Data string `json:"data,omitempty"`
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
}

// Pure-Go Win32 ConPTY bindings (Windows 10 1809+ / Windows 11, zero CGO required)
var (
	kernel32                              = syscall.NewLazyDLL("kernel32.dll")
	procCreatePseudoConsole               = kernel32.NewProc("CreatePseudoConsole")
	procResizePseudoConsole               = kernel32.NewProc("ResizePseudoConsole")
	procClosePseudoConsole                = kernel32.NewProc("ClosePseudoConsole")
	procInitializeProcThreadAttributeList = kernel32.NewProc("InitializeProcThreadAttributeList")
	procUpdateProcThreadAttribute         = kernel32.NewProc("UpdateProcThreadAttribute")
	procDeleteProcThreadAttributeList     = kernel32.NewProc("DeleteProcThreadAttributeList")
	procCreateProcessW                    = kernel32.NewProc("CreateProcessW")
)

const (
	extendedStartupInfoPresent       = 0x00080000
	createUnicodeEnvironment         = 0x00000400
	procThreadAttributePseudoConsole = 0x00020016
	startfUseStdHandles              = 0x00000100
)

type startupInfoEx struct {
	StartupInfo   syscall.StartupInfo
	AttributeList *byte
}

func packCoord(cols, rows uint16) uintptr {
	if cols == 0 {
		cols = 110
	}
	if rows == 0 {
		rows = 28
	}
	return uintptr(uint32(cols) | (uint32(rows) << 16))
}

func buildUTF16EnvBlock(env []string) (*uint16, error) {
	var buf []uint16
	for _, entry := range env {
		if entry == "" || strings.ContainsRune(entry, 0) {
			continue
		}
		s, err := syscall.UTF16FromString(entry)
		if err != nil {
			continue
		}
		buf = append(buf, s...) // includes trailing 0
	}
	if len(buf) == 0 {
		buf = []uint16{0, 0}
	} else {
		buf = append(buf, 0)
	}
	return &buf[0], nil
}

func resolveWindowsShellCommand(initCmd string) string {
	shell := "powershell.exe"
	if pwsh, err := exec.LookPath("pwsh.exe"); err == nil && pwsh != "" {
		shell = pwsh
	} else if ps, err := exec.LookPath("powershell.exe"); err == nil && ps != "" {
		shell = ps
	} else {
		shell = "cmd.exe"
	}

	isCmd := strings.HasSuffix(strings.ToLower(shell), "cmd.exe")
	quotedShell := syscall.EscapeArg(shell)
	psUtf8 := "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::InputEncoding=[System.Text.Encoding]::UTF8; chcp 65001 > $null"
	if strings.TrimSpace(initCmd) != "" {
		if isCmd {
			return quotedShell + ` /K "chcp 65001 >nul && ` + initCmd + `"`
		}
		return quotedShell + " -NoLogo -NoExit -Command " + syscall.EscapeArg(psUtf8+"; "+initCmd)
	}
	if isCmd {
		return quotedShell + " /K chcp 65001 >nul"
	}
	return quotedShell + " -NoLogo -NoExit -Command " + syscall.EscapeArg(psUtf8)
}

func startConPTY(cmdLine, cwd string, env []string, cols, rows uint16) (
	hPC syscall.Handle,
	ptyIn *os.File,
	ptyOut *os.File,
	procHandle syscall.Handle,
	err error,
) {
	if err := procCreatePseudoConsole.Find(); err != nil {
		return 0, nil, nil, 0, err
	}

	var ptyInRead, ptyInWrite syscall.Handle
	var ptyOutRead, ptyOutWrite syscall.Handle

	if err := syscall.CreatePipe(&ptyInRead, &ptyInWrite, nil, 0); err != nil {
		return 0, nil, nil, 0, err
	}
	if err := syscall.CreatePipe(&ptyOutRead, &ptyOutWrite, nil, 0); err != nil {
		_ = syscall.CloseHandle(ptyInRead)
		_ = syscall.CloseHandle(ptyInWrite)
		return 0, nil, nil, 0, err
	}

	var hConsole syscall.Handle
	hr, _, _ := procCreatePseudoConsole.Call(
		packCoord(cols, rows),
		uintptr(ptyInRead),
		uintptr(ptyOutWrite),
		0,
		uintptr(unsafe.Pointer(&hConsole)),
	)
	// Child ends of pipes can be closed in parent once handed to ConPTY
	_ = syscall.CloseHandle(ptyInRead)
	_ = syscall.CloseHandle(ptyOutWrite)

	if hr != 0 {
		_ = syscall.CloseHandle(ptyInWrite)
		_ = syscall.CloseHandle(ptyOutRead)
		return 0, nil, nil, 0, syscall.Errno(hr)
	}

	var attrListSize uintptr
	_, _, _ = procInitializeProcThreadAttributeList.Call(0, 1, 0, uintptr(unsafe.Pointer(&attrListSize)))
	if attrListSize == 0 {
		attrListSize = 128
	}
	attrBuf := make([]byte, attrListSize)
	r1, _, e1 := procInitializeProcThreadAttributeList.Call(
		uintptr(unsafe.Pointer(&attrBuf[0])),
		1,
		0,
		uintptr(unsafe.Pointer(&attrListSize)),
	)
	if r1 == 0 {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hConsole))
		_ = syscall.CloseHandle(ptyInWrite)
		_ = syscall.CloseHandle(ptyOutRead)
		return 0, nil, nil, 0, e1
	}
	defer procDeleteProcThreadAttributeList.Call(uintptr(unsafe.Pointer(&attrBuf[0])))

	r2, _, e2 := procUpdateProcThreadAttribute.Call(
		uintptr(unsafe.Pointer(&attrBuf[0])),
		0,
		procThreadAttributePseudoConsole,
		uintptr(hConsole),
		unsafe.Sizeof(hConsole),
		0,
		0,
	)
	if r2 == 0 {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hConsole))
		_ = syscall.CloseHandle(ptyInWrite)
		_ = syscall.CloseHandle(ptyOutRead)
		return 0, nil, nil, 0, e2
	}

	var siEx startupInfoEx
	siEx.StartupInfo.Cb = uint32(unsafe.Sizeof(siEx))
	siEx.AttributeList = &attrBuf[0]

	cmdUTF16, err := syscall.UTF16PtrFromString(cmdLine)
	if err != nil {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hConsole))
		_ = syscall.CloseHandle(ptyInWrite)
		_ = syscall.CloseHandle(ptyOutRead)
		return 0, nil, nil, 0, err
	}
	var cwdUTF16 *uint16
	if cwd != "" {
		cwdUTF16, _ = syscall.UTF16PtrFromString(cwd)
	}
	envPtr, _ := buildUTF16EnvBlock(env)

	var pi syscall.ProcessInformation
	flags := uint32(extendedStartupInfoPresent | createUnicodeEnvironment)
	r3, _, e3 := procCreateProcessW.Call(
		0,
		uintptr(unsafe.Pointer(cmdUTF16)),
		0,
		0,
		0,
		uintptr(flags),
		uintptr(unsafe.Pointer(envPtr)),
		uintptr(unsafe.Pointer(cwdUTF16)),
		uintptr(unsafe.Pointer(&siEx.StartupInfo)),
		uintptr(unsafe.Pointer(&pi)),
	)
	if r3 == 0 {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hConsole))
		_ = syscall.CloseHandle(ptyInWrite)
		_ = syscall.CloseHandle(ptyOutRead)
		return 0, nil, nil, 0, e3
	}
	_ = syscall.CloseHandle(pi.Thread)

	inFile := os.NewFile(uintptr(ptyInWrite), "conpty-in")
	outFile := os.NewFile(uintptr(ptyOutRead), "conpty-out")
	return hConsole, inFile, outFile, pi.Process, nil
}

func resolveWorkingDir(cwd string) string {
	if cwd != "" {
		if st, err := os.Stat(cwd); err == nil && st.IsDir() {
			return cwd
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		return home
	}
	return ""
}

func ServeTerminalWS(ws *websocket.Conn, cwd string, initCmd string) error {
	workDir := resolveWorkingDir(cwd)
	env := append(os.Environ(), "TERM=xterm-256color", "COLORTERM=truecolor", "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
	cmdLine := resolveWindowsShellCommand(initCmd)

	// 1. Primary Path: Real Windows 10/11 ConPTY Pseudo-Console (full Backspace, Delete, arrows, history, ANSI!)
	if hPC, ptyIn, ptyOut, procH, err := startConPTY(cmdLine, workDir, env, 110, 28); err == nil {
		defer func() {
			_, _, _ = procClosePseudoConsole.Call(uintptr(hPC))
			_ = ptyIn.Close()
			_ = ptyOut.Close()
			_ = syscall.TerminateProcess(procH, 0)
			_ = syscall.CloseHandle(procH)
		}()

		var wsMu sync.Mutex
		go func() {
			buf := make([]byte, 8192)
			for {
				n, rErr := ptyOut.Read(buf)
				if n > 0 {
					wsMu.Lock()
					wErr := ws.WriteMessage(websocket.BinaryMessage, buf[:n])
					wsMu.Unlock()
					if wErr != nil {
						return
					}
				}
				if rErr != nil {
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
							_, _, _ = procResizePseudoConsole.Call(uintptr(hPC), packCoord(ctrl.Cols, ctrl.Rows))
						}
					case "input":
						_, _ = ptyIn.Write([]byte(ctrl.Data))
					}
					continue
				}
			}
			_, _ = ptyIn.Write(msg)
		}
	}

	// 2. Fallback Path (legacy Windows without ConPTY): Pipe shell with full UTF-8 line editing & Backspace erase!
	return serveWindowsPipeFallback(ws, workDir, initCmd, env)
}

func serveWindowsPipeFallback(ws *websocket.Conn, workDir, initCmd string, env []string) error {
	shell := "powershell.exe"
	args := []string{"-NoLogo", "-NoExit", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::InputEncoding=[System.Text.Encoding]::UTF8"}
	if _, err := exec.LookPath(shell); err != nil {
		shell = "cmd.exe"
		args = []string{"/K", "chcp 65001 >nul"}
	}
	if strings.TrimSpace(initCmd) != "" {
		if shell == "powershell.exe" {
			args = []string{"-NoLogo", "-NoExit", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + initCmd}
		} else {
			args = []string{"/K", "chcp 65001 >nul && " + initCmd}
		}
	}

	cmd := exec.Command(shell, args...)
	configureProcessGroup(cmd)
	cmd.Dir = workDir
	cmd.Env = env

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	defer func() {
		killProcessTree(cmd)
		_ = cmd.Wait()
	}()

	var wsMu sync.Mutex
	writeWS := func(b []byte) error {
		wsMu.Lock()
		defer wsMu.Unlock()
		return ws.WriteMessage(websocket.BinaryMessage, b)
	}
	pump := func(r io.Reader) {
		buf := make([]byte, 4096)
		for {
			n, rErr := r.Read(buf)
			if n > 0 {
				if writeWS(buf[:n]) != nil {
					return
				}
			}
			if rErr != nil {
				return
			}
		}
	}
	go pump(stdout)
	go pump(stderr)

	var lineBuf []rune
	handleInput := func(s string) {
		for len(s) > 0 {
			// Skip CSI escape sequences in raw pipe fallback so arrow keys don't inject garbage
			if strings.HasPrefix(s, "\x1b[") {
				end := 2
				for end < len(s) && (s[end] < 0x40 || s[end] > 0x7E) {
					end++
				}
				if end < len(s) {
					end++
				}
				s = s[end:]
				continue
			}
			r, size := utf8.DecodeRuneInString(s)
			s = s[size:]
			switch r {
			case '\x7f', '\b': // Backspace / Delete
				if len(lineBuf) > 0 {
					lineBuf = lineBuf[:len(lineBuf)-1]
					_ = writeWS([]byte("\b \b"))
				}
			case '\r', '\n':
				_ = writeWS([]byte("\r\n"))
				_, _ = stdin.Write([]byte(string(lineBuf) + "\r\n"))
				lineBuf = lineBuf[:0]
			case '\x03': // Ctrl+C
				lineBuf = lineBuf[:0]
				_ = writeWS([]byte("^C\r\n"))
				_, _ = stdin.Write([]byte("\r\n"))
			case '\x0c': // Ctrl+L clear screen
				_ = writeWS([]byte("\x1b[2J\x1b[H"))
			default:
				if r >= 32 || r == '\t' {
					lineBuf = append(lineBuf, r)
					_ = writeWS([]byte(string(r)))
				}
			}
		}
	}

	for {
		mt, msg, err := ws.ReadMessage()
		if err != nil {
			return nil
		}
		if mt == websocket.TextMessage && len(msg) > 0 && msg[0] == '{' {
			var ctrl termControlMsg
			if json.Unmarshal(msg, &ctrl) == nil && ctrl.Type != "" {
				if ctrl.Type == "input" {
					handleInput(ctrl.Data)
				}
				continue
			}
		}
		handleInput(string(msg))
	}
}
