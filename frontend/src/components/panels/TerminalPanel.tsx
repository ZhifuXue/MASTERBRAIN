import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Plus, X, Terminal, Eraser, Trash2 } from 'lucide-react';
import { wsUrl } from '../../api/client';
import { fmtShortcut } from '../../utils/platform';

interface TermTab {
  id: string;
  title: string;
  cmd?: string;
  clearNonce?: number;
  actionSignal?: { kind: 'copy' | 'paste' | 'select-all' | 'ctrl-c'; nonce: number };
}

interface SingleTerminalProps {
  tab: TermTab;
  workspaceRoot: string;
  active: boolean;
  theme?: string;
  onContextMenu?: (e: React.MouseEvent, tabId: string) => void;
}

function xtermPalette(theme?: string) {
  if (theme === 'intellij-light') {
    return {
      background: '#f8f9fc',
      foreground: '#171c26',
      cursor: '#3574f0',
      selectionBackground: 'rgba(53, 116, 240, 0.2)',
    };
  }
  return {
    background: '#16181d',
    foreground: '#dfe3ec',
    cursor: '#70a5ff',
    selectionBackground: 'rgba(53, 116, 240, 0.28)',
  };
}

const SingleTerminal: React.FC<SingleTerminalProps> = ({ tab, workspaceRoot, active, theme, onContextMenu }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    if (!hostRef.current) return;
    const hostEl = hostRef.current;
    const term = new XTerm({
      fontFamily: '"JetBrains Mono", "Fira Code", Menlo, Consolas, monospace',
      fontSize: 12.5,
      scrollback: 1500,
      cursorBlink: true,
      macOptionIsMeta: true,
      theme: xtermPalette(theme),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostEl);

    // Cross-platform terminal clipboard & shortcut ergonomics:
    // - macOS: Cmd+C copies selection, Cmd+V pastes, Cmd+K clears terminal
    // - Windows/Linux: Ctrl+Shift+C / Ctrl+C (when text selected) copies, Ctrl+Shift+V / Ctrl+V pastes
    // - Ctrl+C with NO selection always sends SIGINT (\x03) to the shell!
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      const k = ev.key.toLowerCase();
      if ((ev.ctrlKey || ev.metaKey) && ev.key === '`') {
        return false; // allow Ctrl/Cmd+` toggle panel
      }
      if (ev.altKey && ev.key === 'F12') {
        return false; // allow Alt+F12 toggle terminal
      }
      const isMac = /mac/i.test(navigator.platform || navigator.userAgent) || window.jetlite?.platform === 'darwin';
      if (isMac && ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        if (k === 'c' && term.hasSelection()) {
          navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
          return false;
        }
        if (k === 'v') {
          navigator.clipboard?.readText().then((txt) => {
            if (txt && wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'input', data: txt }));
            }
          }).catch(() => {});
          return false;
        }
        if (k === 'k') {
          term.clear();
          return false;
        }
      } else if (!isMac && ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (k === 'c' && (ev.shiftKey || term.hasSelection())) {
          const sel = term.getSelection();
          if (sel) {
            navigator.clipboard?.writeText(sel).catch(() => {});
            term.clearSelection();
            return false;
          }
        }
        if (k === 'v') {
          navigator.clipboard?.readText().then((txt) => {
            if (txt && wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'input', data: txt }));
            }
          }).catch(() => {});
          return false;
        }
      }
      return true;
    });

    setTimeout(() => {
      try {
        fit.fit();
        term.focus();
      } catch {}
    }, 40);

    termRef.current = term;
    fitRef.current = fit;

    const params: Record<string, string> = {};
    if (workspaceRoot) params.cwd = workspaceRoot;
    if (tab.cmd) params.cmd = tab.cmd;

    const ws = new WebSocket(wsUrl('/ws/terminal', params));
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    let disposed = false;
    let rafId = 0;
    const syncFitAndPty = () => {
      if (disposed || !activeRef.current) return;
      if (hostEl.clientWidth < 20 || hostEl.clientHeight < 20) return;
      try {
        fit.fit();
        if (ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {}
    };
    const scheduleResize = () => {
      if (disposed || rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncFitAndPty();
      });
    };

    ws.onopen = () => {
      if (disposed) return;
      syncFitAndPty();
    };
    ws.onmessage = (ev) => {
      if (disposed) return;
      try {
        if (ev.data instanceof ArrayBuffer) {
          term.write(new Uint8Array(ev.data));
        } else {
          term.write(String(ev.data));
        }
      } catch {}
    };
    ws.onclose = () => {
      if (disposed) return;
      try {
        term.write('\r\n\x1b[90m[终端会话已结束 / Session ended]\x1b[0m\r\n');
      } catch {}
    };

    const disp = term.onData((data) => {
      if (!disposed && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    window.addEventListener('resize', scheduleResize);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => scheduleResize());
      ro.observe(hostEl);
    }

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleResize);
      ro?.disconnect();
      disp.dispose();
      try { ws.close(); } catch {}
      wsRef.current = null;
      try { term.dispose(); } catch {}
    };
  }, [tab.id]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = xtermPalette(theme);
    }
  }, [theme]);

  useEffect(() => {
    if (tab.clearNonce && tab.clearNonce > 0 && termRef.current) {
      termRef.current.clear();
      termRef.current.focus();
    }
  }, [tab.clearNonce]);

  useEffect(() => {
    const act = tab.actionSignal;
    if (!act || !termRef.current) return;
    if (act.kind === 'copy') {
      const sel = termRef.current.getSelection();
      if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
    } else if (act.kind === 'select-all') {
      termRef.current.selectAll();
    } else if (act.kind === 'paste') {
      navigator.clipboard?.readText().then((txt) => {
        if (txt && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'input', data: txt }));
        }
      }).catch(() => {});
    } else if (act.kind === 'ctrl-c') {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'input', data: '\x03' }));
      }
    }
    termRef.current.focus();
  }, [tab.actionSignal?.nonce]);

  useEffect(() => {
    if (active && fitRef.current) {
      setTimeout(() => {
        try {
          fitRef.current?.fit();
          const ws = wsRef.current;
          const term = termRef.current;
          if (ws?.readyState === WebSocket.OPEN && term && term.cols > 0 && term.rows > 0) {
            ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
          }
          term?.focus();
        } catch {}
      }, 30);
    }
  }, [active]);

  const pal = xtermPalette(theme);
  return (
    <div
      ref={hostRef}
      data-testid="terminal-xterm-host"
      onClick={() => termRef.current?.focus()}
      onContextMenu={(e) => onContextMenu?.(e, tab.id)}
      onKeyDown={(e) => {
        if (!((e.ctrlKey || e.metaKey) && e.key === '`') && !(e.altKey && e.key === 'F12')) {
          e.stopPropagation();
        }
      }}
      style={{
        display: active ? 'block' : 'none',
        width: '100%',
        height: '100%',
        padding: '4px 6px',
        background: pal.background,
      }}
    />
  );
};

interface TerminalPanelProps {
  workspaceRoot: string;
  theme?: string;
  externalLaunch?: { id: string; title: string; cmd: string } | null;
  onExternalHandled?: () => void;
  onClosePanel?: () => void;
  onOpenPythonConsole?: () => void;
}

export const TerminalPanel: React.FC<TerminalPanelProps> = React.memo(({
  workspaceRoot,
  theme,
  externalLaunch,
  onExternalHandled,
  onClosePanel,
  onOpenPythonConsole,
}) => {
  const [tabs, setTabs] = useState<TermTab[]>([{ id: 'term-1', title: 'Local' }]);
  const [activeId, setActiveId] = useState('term-1');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  useEffect(() => {
    const onGlobalClose = (ev: Event) => {
      if ((ev as CustomEvent)?.detail?.source !== 'terminal') {
        setCtxMenu(null);
      }
    };
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => window.removeEventListener('mb:close-menus', onGlobalClose);
  }, []);

  useEffect(() => {
    if (!ctxMenu) return;
    window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'terminal' } }));
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCtxMenu(null); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const openTermCtx = (e: React.MouseEvent, tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const mw = 220;
    const mh = 260;
    setCtxMenu({
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - mw - 8)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - mh - 8)),
      tabId,
    });
  };

  const triggerTabAction = (tabId: string, kind: 'copy' | 'paste' | 'select-all' | 'ctrl-c') => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, actionSignal: { kind, nonce: Date.now() } } : t)));
  };

  const addTab = (title = 'Local', cmd?: string) => {
    const id = `term-${Date.now()}`;
    setTabs((prev) => [...prev, { id, title, cmd }]);
    setActiveId(id);
  };

  useEffect(() => {
    if (externalLaunch) {
      addTab(externalLaunch.title, externalLaunch.cmd);
      onExternalHandled?.();
    }
  }, [externalLaunch]);

  // Ensure at least one tab exists if user reopens terminal after closing all tabs
  useEffect(() => {
    if (tabs.length === 0) {
      const fresh = { id: `term-${Date.now()}`, title: 'Local' };
      setTabs([fresh]);
      setActiveId(fresh.id);
    }
  }, [tabs.length]);

  const clearTab = (id: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === id ? { ...t, clearNonce: (t.clearNonce || 0) + 1 } : t))
    );
  };

  const closeTab = (id: string) => {
    const remaining = tabs.filter((t) => t.id !== id);
    if (remaining.length === 0) {
      if (onClosePanel) {
        onClosePanel();
        return;
      }
      const fresh = { id: `term-${Date.now()}`, title: 'Local' };
      setTabs([fresh]);
      setActiveId(fresh.id);
      return;
    }
    setTabs(remaining);
    if (activeId === id) {
      setActiveId(remaining[remaining.length - 1].id);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '3px 8px',
          background: 'var(--bg-panel-alt)',
          borderBottom: '1px solid var(--border)',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', gap: 4, overflowX: 'auto', alignItems: 'center' }}>
          {tabs.map((t) => (
            <div
              key={t.id}
              onClick={() => setActiveId(t.id)}
              onContextMenu={(e) => openTermCtx(e, t.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 8px',
                borderRadius: 5,
                fontSize: 11.5,
                fontWeight: activeId === t.id ? 600 : 400,
                cursor: 'pointer',
                background: activeId === t.id ? 'var(--bg-active)' : 'transparent',
                color: activeId === t.id ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              <Terminal size={11} />
              {renamingId === t.id ? (
                <input
                  autoFocus
                  className="input"
                  style={{ width: 92, padding: '0 4px', height: 18, fontSize: 11 }}
                  value={renameDraft}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => {
                    if (renameDraft.trim()) {
                      setTabs((prev) => prev.map((x) => (x.id === t.id ? { ...x, title: renameDraft.trim() } : x)));
                    }
                    setRenamingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (renameDraft.trim()) {
                        setTabs((prev) => prev.map((x) => (x.id === t.id ? { ...x, title: renameDraft.trim() } : x)));
                      }
                      setRenamingId(null);
                    } else if (e.key === 'Escape') {
                      setRenamingId(null);
                    }
                  }}
                />
              ) : (
                <span>{t.title}</span>
              )}
              <span
                role="button"
                title="关闭并销毁此终端会话 (Delete Session)"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: 2,
                  borderRadius: 3,
                  opacity: 0.8,
                }}
              >
                <X size={11} />
              </span>
            </div>
          ))}
          <button
            className="btn btn-ghost btn-sm"
            title="新建终端标签页 (New Shell Tab)"
            onClick={() => addTab(`Local (${tabs.length + 1})`)}
          >
            <Plus size={12} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <button className="btn btn-ghost btn-sm" onClick={() => clearTab(activeId)} title="清屏 (Clear Terminal)">
            <Eraser size={12} /> 清屏
          </button>
          <button
            className="btn btn-sm"
            onClick={() => addTab('Claude', 'claude')}
            title="启动交互式 Claude Code CLI"
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--orange)' }} /> claude
          </button>
          <button
            className="btn btn-sm"
            onClick={() => addTab('Codex', 'codex')}
            title="启动交互式 OpenAI Codex CLI"
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--green-bright)' }} /> codex
          </button>
          <button
            className="btn btn-sm"
            onClick={() => addTab('Antigravity', 'agy')}
            title="启动交互式 Antigravity CLI"
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent-text)' }} /> agy
          </button>
          {onClosePanel && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => closeTab(activeId)}
              title="关闭当前终端 / 收起面板"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {tabs.map((t) => (
          <SingleTerminal
            key={t.id}
            tab={t}
            workspaceRoot={workspaceRoot}
            active={t.id === activeId}
            theme={theme}
            onContextMenu={openTermCtx}
          />
        ))}
      </div>

      {/* Authentic JetBrains Terminal Right-Click Context Menu */}
      {ctxMenu && (
        <div
          className="context-menu"
          data-testid="terminal-context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y, minWidth: 215 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ctx-item" data-testid="term-ctx-copy" onClick={() => { triggerTabAction(ctxMenu.tabId, 'copy'); setCtxMenu(null); }}>
            <span>Copy</span><span className="kbd">{fmtShortcut('⌘C')}</span>
          </div>
          <div className="ctx-item" data-testid="term-ctx-paste" onClick={() => { triggerTabAction(ctxMenu.tabId, 'paste'); setCtxMenu(null); }}>
            <span>Paste</span><span className="kbd">{fmtShortcut('⌘V')}</span>
          </div>
          <div className="ctx-item" onClick={() => { triggerTabAction(ctxMenu.tabId, 'select-all'); setCtxMenu(null); }}>
            <span>Select All</span>
          </div>
          <div className="ctx-sep" />
          <div className="ctx-item" data-testid="term-ctx-clear" onClick={() => { clearTab(ctxMenu.tabId); setCtxMenu(null); }}>
            <span>Clear Buffer</span><span className="kbd">{fmtShortcut('⌘K')}</span>
          </div>
          <div className="ctx-item" onClick={() => { triggerTabAction(ctxMenu.tabId, 'ctrl-c'); setCtxMenu(null); }}>
            <span>Send Interrupt (Ctrl+C)</span>
          </div>
          <div className="ctx-sep" />
          <div className="ctx-item" data-testid="term-ctx-new" onClick={() => { addTab(`Local (${tabs.length + 1})`); setCtxMenu(null); }}>
            <span>New Session Tab</span>
          </div>
          {onOpenPythonConsole && (
            <div className="ctx-item" onClick={() => { setCtxMenu(null); onOpenPythonConsole(); }}>
              <span>Open Python Console (SciView)</span>
            </div>
          )}
          <div
            className="ctx-item"
            onClick={() => {
              const target = tabs.find((x) => x.id === ctxMenu.tabId);
              setRenameDraft(target?.title || 'Local');
              setRenamingId(ctxMenu.tabId);
              setCtxMenu(null);
            }}
          >
            <span>Rename Session...</span>
          </div>
          <div className="ctx-sep" />
          <div className="ctx-item danger" onClick={() => { closeTab(ctxMenu.tabId); setCtxMenu(null); }}>
            <span>Close Session</span>
          </div>
        </div>
      )}
    </div>
  );
});

