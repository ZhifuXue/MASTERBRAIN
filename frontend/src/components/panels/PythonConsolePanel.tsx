import React, { useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Trash2, Table2, Terminal, X, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { PythonVariable } from '../../types';

export interface PythonConsolePanelProps {
  workspaceRoot: string;
  activePython: string;
  pendingCode?: { code: string; nonce: number } | null;
}

interface ConsoleEntry {
  id: string;
  execCount: number;
  code: string;
  stdout: string;
  stderr: string;
  result?: string;
  error?: string;
  images?: string[];
  durationMs?: number;
}

export const PythonConsolePanel: React.FC<PythonConsolePanelProps> = React.memo(({
  workspaceRoot,
  activePython,
  pendingCode,
}) => {
  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  const [vars, setVars] = useState<PythonVariable[]>([]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [tableVar, setTableVar] = useState<PythonVariable | null>(null);
  const outRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!tableVar) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTableVar(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tableVar]);

  const execCode = async (snippet: string) => {
    const trimmed = snippet.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setHistory((prev) => [trimmed, ...prev.slice(0, 60)]);
    setHistIdx(-1);
    try {
      const res = await api<any>('/api/python/console/exec', {
        method: 'POST',
        body: JSON.stringify({ code: trimmed, pythonBin: activePython, cwd: workspaceRoot }),
      });
      setEntries((prev) => [
        ...prev,
        {
          id: `py-${Date.now()}-${Math.random()}`,
          execCount: res.execCount || prev.length + 1,
          code: trimmed,
          stdout: res.stdout || '',
          stderr: res.stderr || '',
          result: res.result || '',
          error: res.error || '',
          images: res.images || [],
          durationMs: res.durationMs,
        },
      ]);
      setVars(res.variables || []);
    } catch (err: any) {
      setEntries((prev) => [
        ...prev,
        {
          id: `py-err-${Date.now()}`,
          execCount: prev.length + 1,
          code: trimmed,
          stdout: '',
          stderr: '',
          error: err.message || String(err),
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  // Support PyCharm "Execute Selection in Python Console" (Alt+Shift+E)
  useEffect(() => {
    if (pendingCode?.code) {
      execCode(pendingCode.code);
    }
  }, [pendingCode?.nonce]);

  useEffect(() => {
    outRef.current?.scrollTo({ top: outRef.current.scrollHeight, behavior: 'smooth' });
  }, [entries.length]);

  const refreshVars = async () => {
    try {
      const res = await api<any>('/api/python/console/vars');
      setVars(res?.variables || []);
    } catch {}
  };

  const resetKernel = async () => {
    setBusy(true);
    try {
      await api('/api/python/console/reset', { method: 'POST', body: '{}' });
      setEntries([]);
      setVars([]);
      setTableVar(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="python-console-panel"
      style={{ display: 'flex', height: '100%', background: 'var(--bg-editor)' }}
    >
      {/* Left: Interactive Python REPL */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, borderRight: '1px solid var(--border)' }}>
        <div
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '4px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel)',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 600 }}>
            <Terminal size={12} color="var(--green-bright)" />
            Python Console
            <span className="pill mono" style={{ fontSize: 10 }}>{activePython ? activePython.split(/[\\/]/).pop() : 'python3'}</span>
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button className="btn btn-ghost btn-sm" title="清空输出" onClick={() => setEntries([])}><Trash2 size={11} /></button>
            <button className="btn btn-ghost btn-sm" title="重启 Python 内核" onClick={resetKernel}><RotateCcw size={11} /> Reset</button>
          </div>
        </div>

        <div ref={outRef} className="mono" style={{ flex: 1, overflowY: 'auto', padding: '8px 10px', fontSize: 12, lineHeight: 1.55 }}>
          {entries.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
              PyCharm Interactive Console ready. Type Python code below and press Enter (Shift+Enter for multiline), or select code in editor and press Alt+Shift+E.
            </div>
          )}
          {entries.map((e) => (
            <div key={e.id} style={{ marginBottom: 8, borderBottom: '1px dashed var(--border)', paddingBottom: 6 }}>
              <div style={{ color: 'var(--accent-text)', whiteSpace: 'pre-wrap' }}>
                <span style={{ color: 'var(--text-muted)', marginRight: 6 }}>In[{e.execCount}]:</span>
                {e.code}
              </div>
              {e.stdout && <pre style={{ margin: '3px 0 0', color: 'var(--text-primary)', whiteSpace: 'pre-wrap' }}>{e.stdout}</pre>}
              {e.stderr && <pre style={{ margin: '3px 0 0', color: 'var(--orange)', whiteSpace: 'pre-wrap' }}>{e.stderr}</pre>}
              {e.result && (
                <div style={{ marginTop: 3, color: 'var(--green-bright)', whiteSpace: 'pre-wrap' }}>
                  <span style={{ color: 'var(--text-muted)', marginRight: 6 }}>Out[{e.execCount}]:</span>
                  {e.result}
                </div>
              )}
              {e.error && <pre style={{ margin: '3px 0 0', color: 'var(--red)', whiteSpace: 'pre-wrap' }}>{e.error}</pre>}
              {e.images && e.images.map((src, i) => (
                <img key={i} src={src} alt="plot" style={{ maxWidth: '100%', maxHeight: 240, marginTop: 6, borderRadius: 6, background: '#fff' }} />
              ))}
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 6, padding: '6px 8px', borderTop: '1px solid var(--border)', background: 'var(--bg-panel)' }}>
          <span className="mono" style={{ color: 'var(--green-bright)', fontWeight: 700, paddingTop: 5, fontSize: 12 }}>&gt;&gt;&gt;</span>
          <textarea
            className="textarea mono"
            rows={1}
            data-testid="python-console-input"
            style={{ flex: 1, minHeight: 28, maxHeight: 96, resize: 'vertical', fontSize: 12 }}
            placeholder="输入 Python 表达式或语句 (Enter 执行, Shift+Enter 换行)..."
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                const toRun = code;
                setCode('');
                execCode(toRun);
              } else if (e.key === 'ArrowUp' && !code.includes('\n') && history.length > 0) {
                const next = Math.min(histIdx + 1, history.length - 1);
                setHistIdx(next);
                setCode(history[next]);
              } else if (e.key === 'ArrowDown' && histIdx >= 0) {
                const next = histIdx - 1;
                setHistIdx(next);
                setCode(next >= 0 ? history[next] : '');
              }
            }}
          />
          <button
            className="btn btn-primary btn-sm"
            data-testid="python-console-run-btn"
            disabled={busy || !code.trim()}
            onClick={() => { const c = code; setCode(''); execCode(c); }}
          >
            <Play size={11} /> Run
          </button>
        </div>
      </div>

      {/* Right: PyCharm SciView Variable Explorer */}
      <div style={{ width: 320, minWidth: 220, display: 'flex', flexDirection: 'column', background: 'var(--bg-panel)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 10px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 11.5, fontWeight: 600 }}>Variables (SciView · {vars.length})</span>
          <button className="btn btn-ghost btn-sm" onClick={refreshVars} title="刷新变量"><RefreshCw size={11} /></button>
        </div>
        <div data-testid="sciview-var-list" style={{ flex: 1, overflowY: 'auto', padding: 6 }}>
          {vars.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 11.5, padding: 6 }}>
              No variables yet. Execute Python assignments to inspect types, shapes, and DataFrame/list tables live.
            </div>
          ) : (
            vars.map((v) => (
              <div
                key={v.name}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px',
                  borderBottom: '1px solid var(--border)', fontSize: 11.5,
                }}
              >
                <span className="mono" style={{ fontWeight: 700, color: 'var(--cyan)', minWidth: 56 }}>{v.name}</span>
                <span className="pill" style={{ fontSize: 9.5 }}>{v.type}{v.shape ? ` ${v.shape}` : ''}</span>
                <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                  {v.preview}
                </span>
                {v.isTable && (
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '1px 5px', fontSize: 10 }}
                    title="View as DataFrame / Table"
                    onClick={() => setTableVar(v)}
                  >
                    <Table2 size={11} color="var(--accent-text)" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* SciView DataFrame / List-of-Dict Table Viewer Modal */}
      {tableVar && (
        <div
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 1200,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
          onClick={() => setTableVar(null)}
        >
          <div
            style={{
              width: 'min(760px, 86vw)', maxHeight: '75vh', background: 'var(--bg-panel)',
              border: '1px solid var(--border-strong)', borderRadius: 10, display: 'flex', flexDirection: 'column',
              boxShadow: 'var(--shadow-lg)', overflow: 'hidden',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-header">
              <span>SciView Table: <code className="mono">{tableVar.name}</code> ({tableVar.type} {tableVar.shape})</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setTableVar(null)}><X size={13} /></button>
            </div>
            <div style={{ flex: 1, overflow: 'auto', padding: 8 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }} className="mono">
                <thead>
                  <tr>
                    <th style={{ padding: '5px 8px', borderBottom: '1px solid var(--border-strong)', textAlign: 'left', color: 'var(--text-muted)' }}>#</th>
                    {(tableVar.tableCols || []).map((c) => (
                      <th key={c} style={{ padding: '5px 8px', borderBottom: '1px solid var(--border-strong)', textAlign: 'left' }}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(tableVar.tableRows || []).map((row, ri) => (
                    <tr key={ri}>
                      <td style={{ padding: '4px 8px', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)' }}>{ri}</td>
                      {row.map((cell, ci) => (
                        <td key={ci} style={{ padding: '4px 8px', borderBottom: '1px solid var(--border)' }}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
