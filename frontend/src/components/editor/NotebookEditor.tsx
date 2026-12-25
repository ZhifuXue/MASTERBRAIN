import React, { useEffect, useState } from 'react';
import { Play, Plus, Save, Trash2, RotateCcw, Eraser, ArrowUp, ArrowDown, Code2, FileText } from 'lucide-react';
import { api } from '../../api/client';

export interface NotebookEditorProps {
  path: string;
  activePython: string;
  onSaved?: () => void;
  onToast?: (msg: string) => void;
}

interface NbCell {
  id: string;
  cell_type: 'code' | 'markdown' | 'raw';
  source: string;
  execution_count: number | null;
  outputs: any[];
  metadata: Record<string, any>;
}

export const NotebookEditor: React.FC<NotebookEditorProps> = ({
  path,
  activePython,
  onSaved,
  onToast,
}) => {
  const [cells, setCells] = useState<NbCell[]>([]);
  const [meta, setMeta] = useState<Record<string, any>>({});
  const [nbFormat, setNbFormat] = useState(4);
  const [nbMinor, setNbMinor] = useState(5);
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');

  const loadNotebook = async () => {
    setError('');
    try {
      const nb = await api<any>(`/api/python/notebook/read?path=${encodeURIComponent(path)}`);
      setCells(nb.cells || []);
      setMeta(nb.metadata || {});
      setNbFormat(nb.nbformat || 4);
      setNbMinor(nb.nbformat_minor || 5);
      setDirty(false);
    } catch (err: any) {
      setError(err.message || 'Failed to read notebook');
    }
  };

  useEffect(() => { loadNotebook(); }, [path]);

  const saveNotebook = async (overrideCells?: NbCell[]) => {
    try {
      await api('/api/python/notebook/save', {
        method: 'POST',
        body: JSON.stringify({
          path,
          nbformat: nbFormat,
          nbformat_minor: nbMinor,
          metadata: meta,
          cells: overrideCells || cells,
        }),
      });
      setDirty(false);
      onSaved?.();
      onToast?.('Jupyter Notebook 已保存');
    } catch (err: any) {
      onToast?.(`保存失败: ${err.message}`);
    }
  };

  const runCell = async (cellId: string, curCells?: NbCell[]): Promise<NbCell[]> => {
    const list = curCells || cells;
    const cell = list.find((c) => c.id === cellId);
    if (!cell || cell.cell_type !== 'code') return list;
    setRunningCellId(cellId);
    try {
      const res = await api<any>('/api/python/notebook/exec', {
        method: 'POST',
        body: JSON.stringify({ code: cell.source, pythonBin: activePython, path }),
      });
      const updated = list.map((c) =>
        c.id === cellId
          ? { ...c, execution_count: res.executionCount || 1, outputs: res.outputs || [] }
          : c
      );
      setCells(updated);
      setDirty(true);
      return updated;
    } catch (err: any) {
      const updated = list.map((c) =>
        c.id === cellId
          ? { ...c, outputs: [{ output_type: 'error', ename: 'ExecError', evalue: err.message, traceback: [err.message] }] }
          : c
      );
      setCells(updated);
      return updated;
    } finally {
      setRunningCellId(null);
    }
  };

  const runAll = async () => {
    let cur = cells;
    for (const c of cells) {
      if (c.cell_type === 'code') {
        cur = await runCell(c.id, cur);
      }
    }
  };

  const addCell = (type: 'code' | 'markdown') => {
    const nc: NbCell = {
      id: `cell-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      cell_type: type,
      source: type === 'markdown' ? '### Section Heading\n' : '',
      execution_count: null,
      outputs: [],
      metadata: {},
    };
    setCells((prev) => [...prev, nc]);
    setDirty(true);
  };

  const moveCell = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= cells.length) return;
    const copy = [...cells];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    setCells(copy);
    setDirty(true);
  };

  const clearOutputs = () => {
    setCells((prev) => prev.map((c) => ({ ...c, execution_count: null, outputs: [] })));
    setDirty(true);
  };

  const restartKernel = async () => {
    await api('/api/python/console/reset', { method: 'POST', body: '{}' });
    onToast?.('Python Notebook Kernel 已重启');
  };

  return (
    <div data-testid="notebook-editor" style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg-editor)' }}>
      {/* PyCharm Pro Jupyter Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel)', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: 12, marginRight: 6 }}>Jupyter Notebook</span>
        <button className="btn btn-success btn-sm" data-testid="nb-run-all" onClick={runAll}><Play size={11} /> Run All</button>
        <button className="btn btn-sm" data-testid="nb-add-code" onClick={() => addCell('code')}><Plus size={11} /><Code2 size={11} /> Code</button>
        <button className="btn btn-sm" onClick={() => addCell('markdown')}><Plus size={11} /><FileText size={11} /> Markdown</button>
        <button className="btn btn-ghost btn-sm" onClick={clearOutputs}><Eraser size={11} /> Clear Outputs</button>
        <button className="btn btn-ghost btn-sm" onClick={restartKernel}><RotateCcw size={11} /> Restart Kernel</button>
        <button className="btn btn-primary btn-sm" style={{ marginLeft: 'auto' }} onClick={() => saveNotebook()}>
          <Save size={11} /> {dirty ? 'Save *' : 'Save'}
        </button>
      </div>

      {error && <div style={{ padding: 12, color: 'var(--red)', fontSize: 12 }}>{error}</div>}

      {/* Cells Canvas */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {cells.map((cell, idx) => (
          <div
            key={cell.id}
            data-testid={`nb-cell-${idx}`}
            style={{
              border: '1px solid var(--border-strong)',
              borderRadius: 9,
              background: 'var(--bg-panel)',
              overflow: 'hidden',
            }}
          >
            {/* Cell Header */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', fontSize: 11 }}>
              {cell.cell_type === 'code' ? (
                <button
                  className="btn btn-success btn-sm"
                  data-testid={`nb-run-cell-${idx}`}
                  style={{ padding: '2px 7px' }}
                  disabled={runningCellId === cell.id}
                  onClick={() => runCell(cell.id)}
                >
                  <Play size={10} /> {runningCellId === cell.id ? '...' : `[${cell.execution_count ?? ' '}]`}
                </button>
              ) : (
                <span className="pill pill-blue">Markdown</span>
              )}
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>Cell #{idx + 1}</span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 2 }}>
                <button className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={() => moveCell(idx, -1)}><ArrowUp size={11} /></button>
                <button className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={() => moveCell(idx, 1)}><ArrowDown size={11} /></button>
                <button
                  className="btn btn-ghost btn-sm"
                  style={{ padding: 2 }}
                  onClick={() => { setCells((prev) => prev.filter((x) => x.id !== cell.id)); setDirty(true); }}
                >
                  <Trash2 size={11} color="var(--red)" />
                </button>
              </div>
            </div>

            {/* Source Editor */}
            <textarea
              className="textarea mono"
              rows={Math.max(2, Math.min(18, cell.source.split('\n').length + 1))}
              style={{ width: '100%', border: 'none', borderRadius: 0, background: 'var(--bg-editor)', padding: '8px 10px', fontSize: 12.5, lineHeight: 1.55 }}
              value={cell.source}
              onChange={(e) => {
                const v = e.target.value;
                setCells((prev) => prev.map((x) => (x.id === cell.id ? { ...x, source: v } : x)));
                setDirty(true);
              }}
              onKeyDown={(e) => {
                if ((e.shiftKey || e.ctrlKey || e.metaKey) && e.key === 'Enter' && cell.cell_type === 'code') {
                  e.preventDefault();
                  runCell(cell.id);
                }
              }}
            />

            {/* Cell Outputs */}
            {cell.outputs && cell.outputs.length > 0 && (
              <div
                data-testid={`nb-cell-output-${idx}`}
                style={{ borderTop: '1px solid var(--border)', padding: '8px 12px', background: 'rgba(0,0,0,0.18)', fontSize: 12 }}
                className="mono"
              >
                {cell.outputs.map((out, oi) => {
                  if (out.output_type === 'stream') {
                    const txt = Array.isArray(out.text) ? out.text.join('') : String(out.text || '');
                    return <pre key={oi} style={{ margin: 0, color: out.name === 'stderr' ? 'var(--orange)' : 'var(--text-primary)', whiteSpace: 'pre-wrap' }}>{txt}</pre>;
                  }
                  if (out.output_type === 'execute_result' || out.output_type === 'display_data') {
                    const png = out.data?.['image/png'];
                    const plain = out.data?.['text/plain'];
                    return (
                      <div key={oi}>
                        {png && <img src={`data:image/png;base64,${png}`} alt="output" style={{ maxWidth: '100%', maxHeight: 280, borderRadius: 6, background: '#fff', marginBottom: 4 }} />}
                        {plain && <pre style={{ margin: 0, color: 'var(--green-bright)', whiteSpace: 'pre-wrap' }}>{Array.isArray(plain) ? plain.join('') : String(plain)}</pre>}
                      </div>
                    );
                  }
                  if (out.output_type === 'error') {
                    const tb = Array.isArray(out.traceback) ? out.traceback.join('\n') : String(out.evalue || '');
                    return <pre key={oi} style={{ margin: 0, color: 'var(--red)', whiteSpace: 'pre-wrap' }}>{tb}</pre>;
                  }
                  return null;
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
