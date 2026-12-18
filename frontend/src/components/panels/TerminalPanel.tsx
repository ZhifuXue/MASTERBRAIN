import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Plus, X, Terminal, Eraser, Trash2 } from 'lucide-react';
import { wsUrl } from '../../api/client';

interface TermTab {
  id: string;
  title: string;
  cmd?: string;
  clearNonce?: number;
}

interface SingleTerminalProps {
  tab: TermTab;
  workspaceRoot: string;
  active: boolean;
  theme?: string;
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

const SingleTerminal: React.FC<SingleTerminalProps> = ({ tab, workspaceRoot, active, theme }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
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
    term.open(hostRef.current);

    // Ensure Backspace, Delete, Ctrl+C/V/W/U/H are handled directly by XTerm and never swallowed by global shortcuts!
    term.attachCustomKeyEventHandler((ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === '`') {
        return false; // allow Ctrl+` toggle panel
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
    ws.onopen = () => {
      if (disposed) return;
      try {
        fit.fit();
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      } catch {}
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

    const onResize = () => {
      if (disposed) return;
      try {
        fit.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {}
    };
    window.addEventListener('resize', onResize);

    return () => {
      disposed = true;
      window.removeEventListener('resize', onResize);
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
    if (active && fitRef.current) {
      setTimeout(() => {
        try {
          fitRef.current?.fit();
          termRef.current?.focus();
        } catch {}
      }, 30);
    }
  }, [active]);

  const pal = xtermPalette(theme);
  return (
    <div
      ref={hostRef}
      onClick={() => termRef.current?.focus()}
      onKeyDown={(e) => {
        if (!((e.ctrlKey || e.metaKey) && e.key === '`')) {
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
}

export const TerminalPanel: React.FC<TerminalPanelProps> = ({
  workspaceRoot,
  theme,
  externalLaunch,
  onExternalHandled,
  onClosePanel,
}) => {
  const [tabs, setTabs] = useState<TermTab[]>([{ id: 'term-1', title: 'Local' }]);
  const [activeId, setActiveId] = useState('term-1');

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

  const clearActiveTab = () => {
    setTabs((prev) =>
      prev.map((t) => (t.id === activeId ? { ...t, clearNonce: (t.clearNonce || 0) + 1 } : t))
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
              <span>{t.title}</span>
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
          <button className="btn btn-ghost btn-sm" onClick={clearActiveTab} title="清屏 (Clear Terminal)">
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
          <SingleTerminal key={t.id} tab={t} workspaceRoot={workspaceRoot} active={t.id === activeId} theme={theme} />
        ))}
      </div>
    </div>
  );
};
