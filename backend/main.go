package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"

	"jetlite-core/internal/server"
)

func main() {
	// Keep Go core cold-boot RSS ultra-compact (~5-10 MB) while allowing up to 192 MiB soft ceiling
	// during large-repo symbol indexing so Go GC never CPU-thrashes at 48 MiB.
	debug.SetGCPercent(75)
	debug.SetMemoryLimit(192 * 1024 * 1024)

	port := flag.Int("port", 0, "TCP port to listen on (0 for ephemeral)")
	host := flag.String("host", "127.0.0.1", "Host interface to bind")
	token := flag.String("token", "", "Optional auth token for API requests")
	workspaceDir := flag.String("workspace", "", "Initial workspace folder")
	staticDir := flag.String("static", "", "Optional static UI directory to serve")
	flag.Parse()

	addr := fmt.Sprintf("%s:%d", *host, *port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("jetlite-core failed to bind %s: %v", addr, err)
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port

	srv := server.New(*workspaceDir, *token, *staticDir)
	httpSrv := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	// Print machine-readable startup banner on stdout for Electron parent process
	readyBanner, _ := json.Marshal(map[string]interface{}{
		"event": "ready",
		"host":  *host,
		"port":  actualPort,
		"url":   fmt.Sprintf("http://%s:%d", *host, actualPort),
	})
	fmt.Println(string(readyBanner))

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		srv.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
	}()

	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatalf("jetlite-core serve error: %v", err)
	}
}
