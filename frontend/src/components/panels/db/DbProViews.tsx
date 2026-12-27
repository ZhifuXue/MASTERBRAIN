import React, { useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, CheckCircle2, Copy, Download, Key, Plus,
  RefreshCw, Trash2, Upload, X,
} from 'lucide-react';
import { api } from '../../../api/client';

// ==================== ROW INSPECTOR & PRETTY JSON DRAWER ====================
export const RowInspectorDrawer: React.FC<{
  columns: string[];
  columnTypes?: string[];
  row: any[];
  onClose: () => void;
}> = ({ columns, columnTypes = [], row, onClose }) => {
  const tryPrettyJSON = (val: any): string | null => {
    if (typeof val !== 'string') return null;
    const t = val.trim();
    if (!(t.startsWith('{') || t.startsWith('['))) return null;
    try {
      return JSON.stringify(JSON.parse(t), null, 2);
    } catch {
      return null;
    }
  };

  return (
    <div
      data-testid="db-row-inspector"
      style={{
        width: 310,
        flexShrink: 0,
        borderLeft: '1px solid var(--border)',
        background: 'var(--bg-panel)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div className="panel-header">
        <span>行详情</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭"><X size={13} /></button>
      </div>
      <div style={{ flex: 1, overflow: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {columns.map((col, i) => {
          const val = row[i];
          const pretty = tryPrettyJSON(val);
          return (
            <div key={col} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 3 }}>
                <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>{col}</span>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>{columnTypes[i] || ''}</span>
              </div>
              {pretty ? (
                <pre className="mono selectable" style={{ fontSize: 10.5, margin: 0, maxHeight: 160, overflow: 'auto', color: 'var(--cyan)', whiteSpace: 'pre-wrap' }}>
                  {pretty}
                </pre>
              ) : (
                <div className="mono selectable" style={{ fontSize: 11.5, color: val === null ? 'var(--text-muted)' : 'var(--text-primary)', wordBreak: 'break-all' }}>
                  {val === null ? 'NULL' : String(val)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ==================== VISUAL TABLE DESIGNER (CREATE / ALTER) ====================
interface DesignerCol {
  name: string;
  originalName?: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  defaultVal: string;
  comment: string;
}

export const TableDesignerModal: React.FC<{
  connectionId: string;
  driver: string;
  schema: string;
  mode: 'create' | 'alter';
  initialTable?: string;
  onClose: () => void;
  onExecuted: (tableName: string) => void;
}> = ({ connectionId, driver, schema, mode, initialTable = '', onClose, onExecuted }) => {
  const isSQLite = driver === 'sqlite';
  const [tableName, setTableName] = useState(initialTable || 'new_table');
  const [engine, setEngine] = useState('InnoDB');
  const [charset, setCharset] = useState('utf8mb4');
  const [comment, setComment] = useState('');
  const [columns, setColumns] = useState<DesignerCol[]>(
    mode === 'create'
      ? [
          { name: 'id', type: isSQLite ? 'INTEGER' : 'BIGINT', nullable: false, primaryKey: true, autoIncrement: true, defaultVal: '', comment: '主键' },
          { name: 'name', type: isSQLite ? 'TEXT' : 'VARCHAR(128)', nullable: false, primaryKey: false, autoIncrement: false, defaultVal: '', comment: '名称' },
        ]
      : [{ name: '', type: isSQLite ? 'TEXT' : 'VARCHAR(128)', nullable: true, primaryKey: false, autoIncrement: false, defaultVal: '', comment: '' }]
  );
  const [ddlPreview, setDdlPreview] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  React.useEffect(() => {
    if (mode !== 'alter' || !connectionId || !initialTable) return;
    api<any[]>(`/api/db/columns?id=${encodeURIComponent(connectionId)}&schema=${encodeURIComponent(schema || '')}&table=${encodeURIComponent(initialTable)}`)
      .then((cols) => {
        if (Array.isArray(cols) && cols.length > 0) {
          setColumns(
            cols.map((c: any) => ({
              name: c.name || '',
              originalName: c.name || '',
              type: c.type || (isSQLite ? 'TEXT' : 'VARCHAR(128)'),
              nullable: Boolean(c.nullable),
              primaryKey: Boolean(c.primaryKey),
              autoIncrement: String(c.extra || '').toLowerCase().includes('auto_increment'),
              defaultVal: c.defaultVal || '',
              comment: c.comment || '',
            }))
          );
        }
      })
      .catch(() => {});
  }, [mode, connectionId, schema, initialTable, isSQLite]);

  const buildPayload = (execute: boolean) => ({
    connectionId,
    schema,
    table: tableName.trim(),
    mode,
    engine,
    charset,
    comment,
    columns: columns.filter((c) => c.name.trim() !== ''),
    execute,
  });

  const handlePreview = async () => {
    setErr('');
    try {
      const r = await api<{ ddl: string }>('/api/db/design-table', { method: 'POST', body: JSON.stringify(buildPayload(false)) });
      setDdlPreview(r.ddl || '');
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const handleExecute = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ ddl: string }>('/api/db/design-table', { method: 'POST', body: JSON.stringify(buildPayload(true)) });
      setDdlPreview(r.ddl || '');
      onExecuted(tableName.trim());
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const updateCol = (idx: number, patch: Partial<DesignerCol>) => {
    setColumns((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-table-designer-modal" style={{ width: 820, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ fontWeight: 600 }}>{mode === 'create' ? '新建数据表' : `修改表结构 — ${initialTable}`}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭"><X size={14} /></button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: driver === 'mysql' ? '1.6fr 0.8fr 0.8fr 1.2fr' : '1fr', gap: 8 }}>
            <label className="form-field">
              <span className="form-label">表名</span>
              <input className="input mono" data-testid="db-designer-table-input" value={tableName} disabled={mode === 'alter'} onChange={(e) => setTableName(e.target.value)} />
            </label>
            {driver === 'mysql' && (
              <>
                <label className="form-field">
                  <span className="form-label">引擎</span>
                  <select className="select mono" value={engine} onChange={(e) => setEngine(e.target.value)}>
                    <option value="InnoDB">InnoDB</option>
                    <option value="MyISAM">MyISAM</option>
                  </select>
                </label>
                <label className="form-field">
                  <span className="form-label">字符集</span>
                  <select className="select mono" value={charset} onChange={(e) => setCharset(e.target.value)}>
                    <option value="utf8mb4">utf8mb4</option>
                    <option value="utf8">utf8</option>
                    <option value="gbk">gbk</option>
                  </select>
                </label>
                <label className="form-field">
                  <span className="form-label">表注释</span>
                  <input className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
                </label>
              </>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="form-label" style={{ fontWeight: 600 }}>字段列表 ({columns.length})</span>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="db-designer-add-col-btn"
              onClick={() => setColumns((p) => [...p, { name: `col_${p.length + 1}`, type: isSQLite ? 'TEXT' : 'VARCHAR(128)', nullable: true, primaryKey: false, autoIncrement: false, defaultVal: '', comment: '' }])}
            >
              <Plus size={12} /> 添加字段
            </button>
          </div>

          <div style={{ border: '1px solid var(--border)', borderRadius: 6, overflow: 'auto', maxHeight: 240 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>字段名</th><th>类型</th><th>主键</th><th>自增</th><th>可空</th><th>默认值</th><th>注释</th><th style={{ width: 34 }} />
                </tr>
              </thead>
              <tbody>
                {columns.map((c, idx) => (
                  <tr key={idx}>
                    <td><input className="input mono" style={{ height: 24, width: '100%' }} value={c.name} onChange={(e) => updateCol(idx, { name: e.target.value })} /></td>
                    <td><input className="input mono" style={{ height: 24, width: 120 }} value={c.type} onChange={(e) => updateCol(idx, { type: e.target.value })} /></td>
                    <td style={{ textAlign: 'center' }}><input type="checkbox" checked={c.primaryKey} onChange={(e) => updateCol(idx, { primaryKey: e.target.checked })} /></td>
                    <td style={{ textAlign: 'center' }}><input type="checkbox" checked={c.autoIncrement} onChange={(e) => updateCol(idx, { autoIncrement: e.target.checked })} /></td>
                    <td style={{ textAlign: 'center' }}><input type="checkbox" checked={c.nullable} onChange={(e) => updateCol(idx, { nullable: e.target.checked })} /></td>
                    <td><input className="input mono" style={{ height: 24, width: 95 }} value={c.defaultVal} onChange={(e) => updateCol(idx, { defaultVal: e.target.value })} /></td>
                    <td><input className="input" style={{ height: 24, width: 110 }} value={c.comment} onChange={(e) => updateCol(idx, { comment: e.target.value })} /></td>
                    <td style={{ textAlign: 'center' }}>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setColumns((p) => p.filter((_, i) => i !== idx))}>
                        <Trash2 size={11} color="var(--red)" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {ddlPreview && (
            <pre className="mono selectable" data-testid="db-designer-ddl-preview" style={{ margin: 0, padding: 10, borderRadius: 6, background: 'var(--bg-editor)', border: '1px solid var(--border)', fontSize: 11.5, maxHeight: 150, overflow: 'auto' }}>
              {ddlPreview}
            </pre>
          )}
          {err && <div style={{ color: 'var(--red)', fontSize: 11.5 }}>{err}</div>}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-sm" data-testid="db-designer-preview-btn" onClick={handlePreview}>预览 DDL</button>
          <button type="button" className="btn btn-primary btn-sm" data-testid="db-designer-exec-btn" disabled={busy || !tableName.trim()} onClick={handleExecute}>
            {busy ? '执行中...' : '执行'}
          </button>
        </div>
      </div>
    </div>
  );
};

// ==================== INTERACTIVE SVG ER DIAGRAM ====================
export const ERDiagramView: React.FC<{
  diagram: {
    tables: Array<{ name: string; columns: Array<{ name: string; type: string; primaryKey?: boolean }> }>;
    relations: Array<{ name: string; fromTable: string; fromColumn: string; toTable: string; toColumn: string; inferred: boolean }>;
  } | null;
  onSelectTable: (name: string) => void;
}> = ({ diagram, onSelectTable }) => {
  const layout = useMemo(() => {
    const tables = diagram?.tables || [];
    const colsPerRow = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(tables.length || 1))));
    const cardW = 220;
    const gapX = 72;
    const gapY = 48;
    const pad = 28;
    const positions = new Map<string, { x: number; y: number; h: number }>();
    let maxW = 640;
    let maxH = 380;

    const rowHeights: number[] = [];
    tables.forEach((t, i) => {
      const r = Math.floor(i / colsPerRow);
      const h = 32 + Math.min(10, t.columns?.length || 1) * 20;
      rowHeights[r] = Math.max(rowHeights[r] || 0, h);
    });

    tables.forEach((t, i) => {
      const r = Math.floor(i / colsPerRow);
      const c = i % colsPerRow;
      let y = pad;
      for (let k = 0; k < r; k++) y += rowHeights[k] + gapY;
      const x = pad + c * (cardW + gapX);
      const h = 32 + Math.min(10, t.columns?.length || 1) * 20;
      positions.set(t.name.toLowerCase(), { x, y, h });
      maxW = Math.max(maxW, x + cardW + pad);
      maxH = Math.max(maxH, y + h + pad);
    });
    return { positions, cardW, maxW, maxH };
  }, [diagram]);

  if (!diagram || !diagram.tables.length) {
    return <div className="empty-state-compact">暂无可绘制的实体关系表</div>;
  }

  return (
    <div data-testid="db-er-diagram-view" style={{ flex: 1, overflow: 'auto', background: 'var(--bg-editor)' }}>
      <svg width={layout.maxW} height={layout.maxH} style={{ display: 'block', minWidth: '100%' }}>
        <defs>
          <marker id="mb-er-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
            <path d="M0,0 L8,3 L0,6 Z" fill="var(--accent-text)" />
          </marker>
        </defs>
        {(diagram.relations || []).map((rel, idx) => {
          const from = layout.positions.get(rel.fromTable.toLowerCase());
          const to = layout.positions.get(rel.toTable.toLowerCase());
          if (!from || !to) return null;
          const x1 = from.x + layout.cardW;
          const y1 = from.y + 42;
          const x2 = to.x;
          const y2 = to.y + 42;
          const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
          const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
          return (
            <g key={`${rel.name}-${idx}`}>
              <path
                d={d}
                fill="none"
                stroke={rel.inferred ? 'var(--cyan)' : 'var(--accent-text)'}
                strokeWidth="1.5"
                strokeDasharray={rel.inferred ? '5 4' : undefined}
                markerEnd="url(#mb-er-arrow)"
                opacity="0.82"
              />
            </g>
          );
        })}
        {diagram.tables.map((t) => {
          const pos = layout.positions.get(t.name.toLowerCase())!;
          const shownCols = (t.columns || []).slice(0, 10);
          return (
            <g key={t.name} transform={`translate(${pos.x}, ${pos.y})`} style={{ cursor: 'pointer' }} onClick={() => onSelectTable(t.name)}>
              <rect width={layout.cardW} height={pos.h} rx={7} fill="var(--bg-panel)" stroke="var(--border-strong)" strokeWidth="1.2" />
              <rect width={layout.cardW} height={26} rx={7} fill="var(--bg-panel-alt)" />
              <rect y={20} width={layout.cardW} height={6} fill="var(--bg-panel-alt)" />
              <text x={10} y={17} fill="var(--text-bright)" fontSize="11.5" fontWeight="600" fontFamily="var(--font-mono)">
                {t.name}
              </text>
              {shownCols.map((col, ci) => (
                <g key={col.name} transform={`translate(0, ${28 + ci * 20})`}>
                  <text x={10} y={14} fill={col.primaryKey ? 'var(--yellow)' : 'var(--text-primary)'} fontSize="10.5" fontFamily="var(--font-mono)">
                    {col.primaryKey ? 'PK ' : ''}{col.name}
                  </text>
                  <text x={layout.cardW - 8} y={14} textAnchor="end" fill="var(--text-muted)" fontSize="9.5" fontFamily="var(--font-mono)">
                    {col.type}
                  </text>
                </g>
              ))}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

// ==================== VISUAL EXPLAIN PLAN VIEW ====================
export const ExplainPlanView: React.FC<{
  report: {
    query: string;
    columns: string[];
    rows: string[][];
    steps: Array<{ table?: string; type?: string; key?: string; rows?: string; extra?: string; detail?: string; severity: string }>;
    hints: string[];
  } | null;
}> = ({ report }) => {
  if (!report) {
    return <div className="empty-state-compact">点击工具栏「执行计划」分析当前 SQL</div>;
  }
  return (
    <div data-testid="db-explain-view" style={{ flex: 1, overflow: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {report.hints.map((h, i) => {
          const isWarn = h.includes('检测到');
          return (
            <div key={i} style={{ padding: '6px 10px', borderRadius: 6, fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 6, background: isWarn ? 'rgba(221,176,86,0.12)' : 'var(--green-soft)', color: isWarn ? 'var(--yellow)' : 'var(--green-bright)' }}>
              {isWarn ? <AlertTriangle size={12.5} /> : <CheckCircle2 size={12.5} />}
              <span>{h}</span>
            </div>
          );
        })}
      </div>
      <table className="data-table">
        <thead>
          <tr>
            <th>风险</th>
            {report.columns.map((c) => <th key={c}>{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {report.rows.map((r, ri) => {
            const sev = report.steps[ri]?.severity || 'ok';
            return (
              <tr key={ri}>
                <td>
                  <span className={`pill ${sev === 'critical' ? 'pill-red' : sev === 'warn' ? 'pill-orange' : 'pill-green'}`}>
                    {sev === 'critical' ? '高' : sev === 'warn' ? '中' : '低'}
                  </span>
                </td>
                {r.map((cell, ci) => <td key={ci} className="mono">{cell}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

// ==================== SERVER MONITOR (PROCESSLIST / VARIABLES) ====================
export const ServerMonitorModal: React.FC<{
  connectionId: string;
  connName: string;
  onClose: () => void;
}> = ({ connectionId, connName, onClose }) => {
  const [tab, setTab] = useState<'processes' | 'variables'>('processes');
  const [filter, setFilter] = useState('');
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (f = filter) => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api<any>(`/api/db/server-monitor?id=${encodeURIComponent(connectionId)}&filter=${encodeURIComponent(f)}`);
      setData(r);
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  React.useEffect(() => { load(''); }, [connectionId]);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const killPid = async (pid: number) => {
    try {
      await api('/api/db/kill-session', { method: 'POST', body: JSON.stringify({ connectionId, pid, queryOnly: false }) });
      setMsg(`已终止会话 ${pid}`);
      load();
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-server-monitor-modal" style={{ width: 780, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
            <Activity size={14} color="var(--cyan)" /> 服务监控 — {connName}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => load()} disabled={busy}><RefreshCw size={11.5} className={busy ? 'spin' : ''} /> 刷新</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭"><X size={14} /></button>
          </div>
        </div>
        <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg-panel-alt)' }}>
          <div className="segmented">
            <button type="button" className={`seg-btn ${tab === 'processes' ? 'active' : ''}`} data-testid="db-monitor-tab-proc" onClick={() => setTab('processes')}>
              活跃会话 ({data?.processes?.length || 0})
            </button>
            <button type="button" className={`seg-btn ${tab === 'variables' ? 'active' : ''}`} data-testid="db-monitor-tab-vars" onClick={() => setTab('variables')}>
              服务变量 ({data?.variables?.length || 0})
            </button>
          </div>
          {tab === 'variables' && (
            <input
              className="input mono"
              data-testid="db-monitor-var-filter"
              style={{ width: 200 }}
              placeholder="过滤变量名..."
              value={filter}
              onChange={(e) => { setFilter(e.target.value); load(e.target.value); }}
            />
          )}
          {data?.version && <span className="pill mono" style={{ marginLeft: 'auto' }}>{data.version}</span>}
        </div>
        <div className="modal-body" style={{ padding: 0, maxHeight: '60vh', overflow: 'auto' }}>
          {tab === 'processes' ? (
            data?.processes?.length ? (
              <table className="data-table">
                <thead><tr><th>PID</th><th>用户</th><th>主机</th><th>库</th><th>命令</th><th>耗时</th><th>SQL</th><th /></tr></thead>
                <tbody>
                  {data.processes.map((p: any) => (
                    <tr key={p.id}>
                      <td className="mono">{p.id}</td>
                      <td className="mono">{p.user}</td>
                      <td className="mono">{p.host}</td>
                      <td className="mono">{p.db}</td>
                      <td>{p.command}</td>
                      <td className="mono">{p.time}s</td>
                      <td className="mono" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.info}</td>
                      <td>
                        <button type="button" className="btn btn-danger btn-sm" style={{ height: 22, padding: '0 6px' }} onClick={() => killPid(p.id)}>
                          终止
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div className="empty-state-compact">当前无活跃会话记录</div>
          ) : (
            <table className="data-table">
              <thead><tr><th>变量名</th><th>当前值</th></tr></thead>
              <tbody>
                {(data?.variables || []).map((kv: any) => (
                  <tr key={kv.name}>
                    <td className="mono" style={{ fontWeight: 500 }}>{kv.name}</td>
                    <td className="mono" style={{ color: 'var(--cyan)' }}>{kv.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {msg && <div style={{ padding: '6px 14px', fontSize: 11.5, color: 'var(--accent-text)', borderTop: '1px solid var(--border)' }}>{msg}</div>}
      </div>
    </div>
  );
};

// ==================== SQL DUMP & SCRIPT IMPORT MODAL ====================
export const SqlDumpImportModal: React.FC<{
  connectionId: string;
  onClose: () => void;
  onImported: () => void;
  onOpenInEditor?: (filename: string, content: string, language: string) => void;
}> = ({ connectionId, onClose, onImported, onOpenInEditor }) => {
  const [tab, setTab] = useState<'dump' | 'import'>('dump');
  const [includeData, setIncludeData] = useState(true);
  const [dropIfExists, setDropIfExists] = useState(true);
  const [dumpSql, setDumpSql] = useState('');
  const [importScript, setImportScript] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const runDump = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api<{ sql: string }>('/api/db/dump', {
        method: 'POST',
        body: JSON.stringify({ connectionId, includeData, dropIfExists }),
      });
      setDumpSql(r.sql || '');
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api<{ executed: number; affectedRows: number }>('/api/db/import-sql', {
        method: 'POST',
        body: JSON.stringify({ connectionId, script: importScript }),
      });
      setMsg(`已执行 ${r.executed} 条语句（影响 ${r.affectedRows} 行）`);
      onImported();
    } catch (e: any) {
      setMsg(`导入失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-dump-modal" style={{ width: 720, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ fontWeight: 600 }}>SQL 导出与脚本导入</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭"><X size={14} /></button>
        </div>
        <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, background: 'var(--bg-panel-alt)' }}>
          <div className="segmented">
            <button type="button" className={`seg-btn ${tab === 'dump' ? 'active' : ''}`} data-testid="db-dump-tab-export" onClick={() => setTab('dump')}><Download size={11.5} /> 导出 SQL</button>
            <button type="button" className={`seg-btn ${tab === 'import' ? 'active' : ''}`} data-testid="db-dump-tab-import" onClick={() => setTab('import')}><Upload size={11.5} /> 执行脚本</button>
          </div>
          {tab === 'dump' && (
            <>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}><input type="checkbox" checked={includeData} onChange={(e) => setIncludeData(e.target.checked)} /> 含数据</label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}><input type="checkbox" checked={dropIfExists} onChange={(e) => setDropIfExists(e.target.checked)} /> DROP IF EXISTS</label>
              <button type="button" className="btn btn-primary btn-sm" data-testid="db-dump-run-btn" style={{ marginLeft: 'auto' }} disabled={busy} onClick={runDump}>生成 Dump</button>
            </>
          )}
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {tab === 'dump' ? (
            <>
              <textarea className="textarea mono" data-testid="db-dump-output" rows={14} readOnly value={dumpSql} placeholder="点击「生成 Dump」输出 SQL" />
              {dumpSql && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(dumpSql)}><Copy size={12} /> 复制</button>
                  {onOpenInEditor && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => { onOpenInEditor('dump.sql', dumpSql, 'sql'); onClose(); }}>
                      在编辑器打开
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <textarea className="textarea mono" data-testid="db-import-textarea" rows={12} value={importScript} onChange={(e) => setImportScript(e.target.value)} placeholder="粘贴多条 SQL 语句（支持 -- / /* */ 注释与分号）..." />
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-primary btn-sm" data-testid="db-import-exec-btn" disabled={busy || !importScript.trim()} onClick={runImport}>
                  执行导入
                </button>
              </div>
            </>
          )}
          {msg && <div style={{ fontSize: 11.5, color: msg.startsWith('导入失败') ? 'var(--red)' : 'var(--green-bright)' }}>{msg}</div>}
        </div>
      </div>
    </div>
  );
};

// Re-export Key icon helper usage indicator
export const _keyIconRef = Key;
