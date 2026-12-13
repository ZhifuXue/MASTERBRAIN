package toolchain

import (
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
)

type PortProcess struct {
	Port     int    `json:"port"`
	Protocol string `json:"protocol"`
	Address  string `json:"address"`
	PID      int    `json:"pid"`
	Process  string `json:"process"`
}

// ListListeningPorts inspects local TCP listening ports across Linux, macOS, and Windows
// so developers can diagnose and kill stuck dev servers (e.g. :8080, :3000, :5432) directly in the IDE.
func ListListeningPorts() []PortProcess {
	switch runtime.GOOS {
	case "darwin":
		return listPortsMac()
	case "windows":
		return listPortsWindows()
	default:
		return listPortsLinux()
	}
}

func listPortsLinux() []PortProcess {
	out, err := exec.Command("ss", "-tlnp").Output()
	if err != nil {
		return []PortProcess{}
	}
	rePID := regexp.MustCompile(`"([^"]+)",pid=(\d+)`)
	seen := map[string]bool{}
	var list []PortProcess
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || fields[0] != "LISTEN" {
			continue
		}
		addr := fields[3]
		lastColon := strings.LastIndex(addr, ":")
		if lastColon < 0 {
			continue
		}
		port, err := strconv.Atoi(addr[lastColon+1:])
		if err != nil || port <= 0 {
			continue
		}
		procName := ""
		pid := 0
		if m := rePID.FindStringSubmatch(line); len(m) == 3 {
			procName = m[1]
			pid, _ = strconv.Atoi(m[2])
		}
		key := fmt.Sprintf("%d-%d", port, pid)
		if seen[key] {
			continue
		}
		seen[key] = true
		list = append(list, PortProcess{
			Port:     port,
			Protocol: "TCP",
			Address:  addr[:lastColon],
			PID:      pid,
			Process:  procName,
		})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Port < list[j].Port })
	return list
}

func listPortsMac() []PortProcess {
	out, err := exec.Command("lsof", "-iTCP", "-sTCP:LISTEN", "-n", "-P").Output()
	if err != nil {
		return []PortProcess{}
	}
	seen := map[string]bool{}
	var list []PortProcess
	for i, line := range strings.Split(string(out), "\n") {
		if i == 0 {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 9 {
			continue
		}
		procName := fields[0]
		pid, _ := strconv.Atoi(fields[1])
		addr := fields[8]
		lastColon := strings.LastIndex(addr, ":")
		if lastColon < 0 {
			continue
		}
		port, err := strconv.Atoi(addr[lastColon+1:])
		if err != nil || port <= 0 {
			continue
		}
		key := fmt.Sprintf("%d-%d", port, pid)
		if seen[key] {
			continue
		}
		seen[key] = true
		list = append(list, PortProcess{
			Port:     port,
			Protocol: "TCP",
			Address:  addr[:lastColon],
			PID:      pid,
			Process:  procName,
		})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Port < list[j].Port })
	return list
}

func listPortsWindows() []PortProcess {
	out, err := exec.Command("netstat", "-ano", "-p", "TCP").Output()
	if err != nil {
		return []PortProcess{}
	}
	seen := map[string]bool{}
	var list []PortProcess
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || strings.ToUpper(fields[3]) != "LISTENING" {
			continue
		}
		addr := fields[1]
		lastColon := strings.LastIndex(addr, ":")
		if lastColon < 0 {
			continue
		}
		port, err := strconv.Atoi(addr[lastColon+1:])
		if err != nil || port <= 0 {
			continue
		}
		pid, _ := strconv.Atoi(fields[4])
		key := fmt.Sprintf("%d-%d", port, pid)
		if seen[key] {
			continue
		}
		seen[key] = true
		list = append(list, PortProcess{
			Port:     port,
			Protocol: "TCP",
			Address:  addr[:lastColon],
			PID:      pid,
			Process:  fmt.Sprintf("PID %d", pid),
		})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Port < list[j].Port })
	return list
}

// KillProcess terminates a local process by PID (refusing to kill self or PID <= 1).
func KillProcess(pid int) error {
	if pid <= 1 || pid == os.Getpid() {
		return fmt.Errorf("refusing to terminate protected PID %d", pid)
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		return proc.Kill()
	}
	if err := proc.Signal(syscall.SIGTERM); err != nil {
		return proc.Kill()
	}
	return nil
}
