import React, { useEffect, useState } from 'react';
import {
  BarChart3, Check, Clock, Copy, FileSpreadsheet, GitCompare,
  Play, Search, Upload, X,
} from 'lucide-react';
import { api } from '../../../api/client';

export interface QueryHistoryEntry {
  id: string;
  sql: string;
  at: string;
  durationMs?: number;
  rowCount?: number;
  error?: string;
}

/* ==================== 1. CSV / JSON DATA IMPORT MODAL ==================== */
interface DataImportModalProps {
  connectionId: string;
  schema: string;
  table: string;
  onClose: () => void;
  onImported: (inserted: number) => void;
}

export const DataImportModal: React.FC<DataImportModalProps> = ({
  connectionId,
  schema,
  table,
  onClose,
  onImported,
}) => {
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [delimiter, setDelimiter] = useState(',');
  const [content, setContent] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleFileUpload = (file: File) => {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.json')) setFormat('json');
    else if (lower.endsWith('.tsv')) { setFormat('csv'); setDelimiter('\t'); }
    else setFormat('csv');
    const reader = new FileReader();
    reader.onload = () => setContent(String(reader.result || ''));
    reader.readAsText(file);
  };

  const runImport = async (dryRun: boolean) => {
    if (!content.trim()) {
      setErr('请粘贴或选择 CSV / JSON 数据内容');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const res = await api<any>('/api/db/import-data', {
        method: 'POST',
        body: JSON.stringify({
          connectionId,
          schema,
          table,
          format,
          delimiter,
          content,
          dryRun,
        }),
      });
      setPreview(res);
      if (!dryRun) {
        onImported(res.inserted || 0);
      }
    } catch (e: any) {
      setErr(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-import-data-modal" style={{ width: 700, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <FileSpreadsheet size={14} color="var(--green-bright)" /> 导入数据至 <span className="pill pill-blue">{table}</span>
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
        </div>

        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, maxHeight: '72vh', overflow: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div className="segmented">
              <button type="button" data-testid="db-import-fmt-csv" className={`seg-btn ${format === 'csv' ? 'active' : ''}`} onClick={() => setFormat('csv')}>CSV / TSV</button>
              <button type="button" data-testid="db-import-fmt-json" className={`seg-btn ${format === 'json' ? 'active' : ''}`} onClick={() => setFormat('json')}>JSON 数组</button>
            </div>
            {format === 'csv' && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
                <span style={{ color: 'var(--text-muted)' }}>分隔符</span>
                <select className="select" style={{ height: 26, fontSize: 11.5 }} value={delimiter} onChange={(e) => setDelimiter(e.target.value)}>
                  <option value=",">逗号 (,)</option>
                  <option value={'\t'}>制表符 (Tab)</option>
                  <option value=";">分号 (;)</option>
                </select>
              </label>
            )}
            <label className="btn btn-sm" style={{ marginLeft: 'auto', cursor: 'pointer' }}>
              <Upload size={12} /> 选择本地文件
              <input type="file" accept=".csv,.tsv,.json,.txt" style={{ display: 'none' }} onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0])} />
            </label>
          </div>

          <textarea
            className="input mono"
            data-testid="db-import-textarea"
            rows={7}
            style={{ width: '100%', resize: 'vertical', fontSize: 11.5, lineHeight: 1.5, padding: 8 }}
            placeholder={
              format === 'csv'
                ? 'col1,col2,col3\nval1,val2,val3\nval4,val5,val6'
                : '[\n  { "col1": "val1", "col2": 100 },\n  { "col1": "val2", "col2": 200 }\n]'
            }
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />

          {err && <div style={{ color: 'var(--red)', fontSize: 11.5, padding: '6px 9px', borderRadius: 6, background: 'var(--red-soft)' }}>{err}</div>}

          {preview && (
            <div data-testid="db-import-preview" style={{ border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden' }}>
              <div style={{ padding: '6px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', fontSize: 11.5, display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="pill pill-green">解析 {preview.totalRows} 行</span>
                {preview.inserted > 0 && <span className="pill pill-blue">已写入 {preview.inserted} 行</span>}
                {preview.skipped > 0 && <span className="pill pill-orange">跳过 {preview.skipped} 行</span>}
                <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>列: {(preview.columns || []).join(', ')}</span>
              </div>
              {preview.previewRows?.length > 0 && (
                <div style={{ maxHeight: 170, overflow: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        {(preview.columns || []).map((c: string) => <th key={c}>{c}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.previewRows.slice(0, 8).map((r: any[], idx: number) => (
                        <tr key={idx}>
                          {r.map((cell, ci) => <td key={ci} className="mono">{cell === null ? 'NULL' : String(cell)}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {preview.errors?.length > 0 && (
                <div style={{ padding: '6px 10px', color: 'var(--red)', fontSize: 11 }}>
                  {preview.errors.slice(0, 4).join(' | ')}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-sm" onClick={onClose}>取消</button>
          <button type="button" className="btn btn-sm" data-testid="db-import-preview-btn" disabled={busy || !content.trim()} onClick={() => runImport(true)}>
            预览校验
          </button>
          <button type="button" className="btn btn-primary btn-sm" data-testid="db-import-exec-btn" disabled={busy || !content.trim()} onClick={() => runImport(false)}>
            <Check size={12} /> 执行导入
          </button>
        </div>
      </div>
    </div>
  );
};

/* ==================== 2. SCHEMA DIFF & MIGRATION SQL MODAL ==================== */
interface SchemaDiffModalProps {
  connections: any[];
  defaultSourceId: string;
  defaultSourceTable?: string;
  onClose: () => void;
  onLoadMigrationSql: (sql: string) => void;
}

export const SchemaDiffModal: React.FC<SchemaDiffModalProps> = ({
  connections,
  defaultSourceId,
  defaultSourceTable = '',
  onClose,
  onLoadMigrationSql,
}) => {
  const sqlConns = connections.filter((c) => !['redis', 'elasticsearch'].includes((c.driver || '').toLowerCase()));
  const [srcConn, setSrcConn] = useState(defaultSourceId || sqlConns[0]?.id || '');
  const [dstConn, setDstConn] = useState(defaultSourceId || sqlConns[0]?.id || '');
  const [srcTables, setSrcTables] = useState<string[]>([]);
  const [dstTables, setDstTables] = useState<string[]>([]);
  const [srcTable, setSrcTable] = useState(defaultSourceTable);
  const [dstTable, setDstTable] = useState('');
  const [report, setReport] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!srcConn) return;
    api<any>(`/api/db/schema?id=${encodeURIComponent(srcConn)}`)
      .then((res) => setSrcTables((res?.tables || []).map((t: any) => t.name)))
      .catch(() => setSrcTables([]));
  }, [srcConn]);

  useEffect(() => {
    if (!dstConn) return;
    api<any>(`/api/db/schema?id=${encodeURIComponent(dstConn)}`)
      .then((res) => setDstTables((res?.tables || []).map((t: any) => t.name)))
      .catch(() => setDstTables([]));
  }, [dstConn]);

  const runDiff = async () => {
    if (!srcConn || !dstConn) return;
    setBusy(true);
    setErr('');
    try {
      const rep = await api<any>('/api/db/schema-diff', {
        method: 'POST',
        body: JSON.stringify({
          sourceConnectionId: srcConn,
          sourceTable: srcTable,
          targetConnectionId: dstConn,
          targetTable: dstTable,
        }),
      });
      setReport(rep);
    } catch (e: any) {
      setErr(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-schema-diff-modal" style={{ width: 820, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <GitCompare size={14} color="var(--cyan)" /> 表结构 / 数据库 Schema 对比与迁移 SQL
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
        </div>

        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '75vh', overflow: 'auto' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 10, alignItems: 'end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>源端 (Source / 基准结构)</span>
              <select className="select" data-testid="db-diff-src-conn" style={{ height: 28, fontSize: 11.5 }} value={srcConn} onChange={(e) => { setSrcConn(e.target.value); setSrcTable(''); }}>
                {sqlConns.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.driver})</option>)}
              </select>
              <select className="select mono" data-testid="db-diff-src-table" style={{ height: 26, fontSize: 11.5 }} value={srcTable} onChange={(e) => setSrcTable(e.target.value)}>
                <option value="">-- 整个数据库全部表 --</option>
                {srcTables.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>目标端 (Target / 待变更目标)</span>
              <select className="select" data-testid="db-diff-dst-conn" style={{ height: 28, fontSize: 11.5 }} value={dstConn} onChange={(e) => { setDstConn(e.target.value); setDstTable(''); }}>
                {sqlConns.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.driver})</option>)}
              </select>
              <select className="select mono" data-testid="db-diff-dst-table" style={{ height: 26, fontSize: 11.5 }} value={dstTable} onChange={(e) => setDstTable(e.target.value)}>
                <option value="">-- 整个数据库全部表 --</option>
                {dstTables.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>

            <button type="button" className="btn btn-primary btn-sm" data-testid="db-diff-run-btn" style={{ height: 30, padding: '0 14px' }} disabled={busy || !srcConn || !dstConn} onClick={runDiff}>
              <GitCompare size={12} /> {busy ? '对比中...' : '开始对比'}
            </button>
          </div>

          {err && <div style={{ color: 'var(--red)', fontSize: 11.5, padding: '6px 9px', borderRadius: 6, background: 'var(--red-soft)' }}>{err}</div>}

          {report && (
            <div data-testid="db-schema-diff-result" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {report.identical ? (
                  <span className="pill pill-green">✓ 结构完全一致，无需迁移</span>
                ) : (
                  <span className="pill pill-orange">发现 {report.diffs?.length || 0} 处表结构差异</span>
                )}
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {report.sourceName} → {report.targetName}
                </span>
              </div>

              {(report.diffs || []).map((d: any) => (
                <div key={d.table} style={{ padding: '8px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <span className={`pill ${d.kind === 'added' ? 'pill-green' : d.kind === 'removed' ? 'pill-red' : 'pill-orange'}`}>
                      {d.kind.toUpperCase()}
                    </span>
                    <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{d.table}</span>
                  </div>
                  {(d.columnDiffs || []).length > 0 && (
                    <table className="data-table">
                      <thead>
                        <tr><th>字段</th><th>变化</th><th>源端定义</th><th>目标端定义</th></tr>
                      </thead>
                      <tbody>
                        {d.columnDiffs.map((cd: any) => (
                          <tr key={cd.column}>
                            <td className="mono">{cd.column}</td>
                            <td>
                              <span className={`pill ${cd.kind === 'added' ? 'pill-green' : cd.kind === 'removed' ? 'pill-red' : 'pill-blue'}`}>
                                {cd.kind}
                              </span>
                            </td>
                            <td className="mono">{cd.sourceSpec || '-'}</td>
                            <td className="mono">{cd.targetSpec || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {(d.addedIndexes?.length > 0 || d.removedIndexes?.length > 0) && (
                    <div className="mono" style={{ fontSize: 11, marginTop: 6, color: 'var(--text-secondary)' }}>
                      {d.addedIndexes?.length > 0 && <div style={{ color: 'var(--green-bright)' }}>+ 索引: {d.addedIndexes.join(', ')}</div>}
                      {d.removedIndexes?.length > 0 && <div style={{ color: 'var(--red)' }}>- 索引: {d.removedIndexes.join(', ')}</div>}
                    </div>
                  )}
                </div>
              ))}

              {report.migrationSql && (
                <div style={{ border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden' }}>
                  <div style={{ padding: '5px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600 }}>自动生成的 Migration SQL</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(report.migrationSql).catch(() => {})}>
                        <Copy size={11} /> 复制 SQL
                      </button>
                      <button type="button" className="btn btn-primary btn-sm" data-testid="db-diff-open-sql-btn" onClick={() => { onLoadMigrationSql(report.migrationSql); onClose(); }}>
                        <Play size={11} /> 载入 SQL 控制台
                      </button>
                    </div>
                  </div>
                  <pre className="mono selectable" data-testid="db-diff-migration-sql" style={{ padding: 10, margin: 0, maxHeight: 200, overflow: 'auto', fontSize: 11.5, background: 'var(--bg-editor)' }}>
                    {report.migrationSql}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 3. GLOBAL CROSS-TABLE DATA SEARCH MODAL ==================== */
interface GlobalDataSearchModalProps {
  connectionId: string;
  onClose: () => void;
  onJumpToTable: (table: string, keyword: string) => void;
}

export const GlobalDataSearchModal: React.FC<GlobalDataSearchModalProps> = ({
  connectionId,
  onClose,
  onJumpToTable,
}) => {
  const [keyword, setKeyword] = useState('');
  const [hits, setHits] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const doSearch = async () => {
    if (!keyword.trim()) return;
    setBusy(true);
    setErr('');
    try {
      const res = await api<any[]>('/api/db/search-data', {
        method: 'POST',
        body: JSON.stringify({ connectionId, keyword: keyword.trim(), maxPerTable: 5 }),
      });
      setHits(res || []);
    } catch (e: any) {
      setErr(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-search-data-modal" style={{ width: 740, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <Search size={14} color="var(--accent-text)" /> 全库跨表数据检索 (Global Data Search)
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
        </div>

        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, maxHeight: '72vh', overflow: 'auto' }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              data-testid="db-search-data-input"
              autoFocus
              style={{ flex: 1, height: 30, fontSize: 12 }}
              placeholder="输入任意关键词，在当前库的所有表和字段中模糊查找..."
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') doSearch(); }}
            />
            <button type="button" className="btn btn-primary btn-sm" data-testid="db-search-data-submit" style={{ height: 30, padding: '0 14px' }} disabled={busy || !keyword.trim()} onClick={doSearch}>
              <Search size={12} /> {busy ? '检索中...' : '检索'}
            </button>
          </div>

          {err && <div style={{ color: 'var(--red)', fontSize: 11.5 }}>{err}</div>}

          {hits !== null && (
            <div data-testid="db-search-data-results" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {hits.length === 0 ? (
                <div className="empty-state-compact">未在任何表中匹配到 “{keyword}”</div>
              ) : (
                hits.map((h) => (
                  <div key={h.table} data-testid={`db-search-hit-${h.table}`} style={{ border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden' }}>
                    <div style={{ padding: '6px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{h.table}</span>
                        <span className="pill pill-green">{h.matchCount} 条命中</span>
                      </span>
                      <button type="button" className="btn btn-sm" onClick={() => { onJumpToTable(h.table, keyword.trim()); onClose(); }}>
                        打开该表
                      </button>
                    </div>
                    <div style={{ overflow: 'auto', maxHeight: 160 }}>
                      <table className="data-table">
                        <thead>
                          <tr>{(h.columns || []).map((c: string) => <th key={c}>{c}</th>)}</tr>
                        </thead>
                        <tbody>
                          {(h.sampleRows || []).map((r: any[], idx: number) => (
                            <tr key={idx}>
                              {r.map((cell, ci) => <td key={ci} className="mono">{cell === null ? 'NULL' : String(cell)}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 4. COLUMN QUICK STATISTICS MODAL ==================== */
interface ColumnStatsModalProps {
  connectionId: string;
  schema: string;
  table: string;
  column: string;
  onClose: () => void;
  onFilterByValue: (col: string, val: string) => void;
}

export const ColumnStatsModal: React.FC<ColumnStatsModalProps> = ({
  connectionId,
  schema,
  table,
  column,
  onClose,
  onFilterByValue,
}) => {
  const [stats, setStats] = useState<any>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    api<any>('/api/db/column-stats', {
      method: 'POST',
      body: JSON.stringify({ connectionId, schema, table, column }),
    })
      .then(setStats)
      .catch((e) => setErr(e.message || String(e)));
  }, [connectionId, schema, table, column]);

  const maxCount = Math.max(1, ...(stats?.topValues || []).map((t: any) => Number(t.count) || 0));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-col-stats-modal" style={{ width: 560, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <BarChart3 size={14} color="var(--cyan)" /> 字段数据分布统计 · <span className="pill pill-blue mono">{table}.{column}</span>
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
        </div>

        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {err && <div style={{ color: 'var(--red)', fontSize: 12 }}>{err}</div>}
          {!stats && !err && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>正在统计列分布...</div>}
          {stats && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                <div style={{ padding: '8px 10px', borderRadius: 7, background: 'var(--bg-surface-2)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>总行数</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-bright)' }}>{stats.totalRows}</div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 7, background: 'var(--bg-surface-2)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>非空值</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: 'var(--green-bright)' }}>{stats.nonNullCount}</div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 7, background: 'var(--bg-surface-2)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>NULL 数量</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: stats.nullCount > 0 ? 'var(--orange)' : 'var(--text-secondary)' }}>{stats.nullCount}</div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 7, background: 'var(--bg-surface-2)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>去重值 (Distinct)</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: 'var(--cyan)' }}>{stats.distinctCount}</div>
                </div>
              </div>

              {(stats.minVal || stats.maxVal) && (
                <div style={{ display: 'flex', gap: 12, fontSize: 11.5, padding: '6px 10px', borderRadius: 6, background: 'var(--bg-panel-alt)', border: '1px solid var(--border)' }}>
                  <span>Min: <b className="mono">{stats.minVal || '-'}</b></span>
                  <span>Max: <b className="mono">{stats.maxVal || '-'}</b></span>
                </div>
              )}

              <div>
                <div style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 6 }}>高频值 Top-8 分布（点击值立即筛选）</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {(stats.topValues || []).map((tv: any, idx: number) => {
                    const pct = Math.round(((Number(tv.count) || 0) / maxCount) * 100);
                    return (
                      <div
                        key={idx}
                        style={{ display: 'grid', gridTemplateColumns: '140px 1fr 56px', alignItems: 'center', gap: 8, fontSize: 11.5, cursor: 'pointer' }}
                        onClick={() => { onFilterByValue(column, tv.value); onClose(); }}
                        title="点击以此值过滤表数据"
                      >
                        <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tv.value}</span>
                        <div style={{ height: 10, borderRadius: 5, background: 'var(--bg-surface-2)', overflow: 'hidden' }}>
                          <div style={{ width: `${Math.max(4, pct)}%`, height: '100%', background: 'linear-gradient(90deg, var(--accent), var(--cyan))', borderRadius: 5 }} />
                        </div>
                        <span className="mono" style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>{tv.count}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 5. SEARCHABLE QUERY HISTORY DRAWER ==================== */
interface QueryHistoryDrawerProps {
  entries: QueryHistoryEntry[];
  onClose: () => void;
  onLoad: (sql: string) => void;
  onRun: (sql: string) => void;
  onClear: () => void;
}

export const QueryHistoryDrawer: React.FC<QueryHistoryDrawerProps> = ({
  entries,
  onClose,
  onLoad,
  onRun,
  onClear,
}) => {
  const [q, setQ] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const filtered = entries.filter((e) => !q.trim() || e.sql.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-history-drawer" style={{ width: 680, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <Clock size={14} color="var(--orange)" /> SQL 执行历史 ({entries.length})
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            {entries.length > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--red)' }} onClick={onClear}>清空</button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
          </div>
        </div>

        <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '72vh', overflow: 'auto' }}>
          <input
            className="input"
            placeholder="过滤历史 SQL..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ height: 28, fontSize: 11.5 }}
          />
          {filtered.length === 0 ? (
            <div className="empty-state-compact">暂无历史查询记录</div>
          ) : (
            filtered.map((item) => (
              <div key={item.id} style={{ padding: '8px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
                  <span className="mono">{item.at} {item.durationMs !== undefined ? `· ${item.durationMs}ms` : ''} {item.rowCount !== undefined ? `· ${item.rowCount} 行` : ''}</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" className="btn btn-sm" style={{ height: 22, padding: '0 7px' }} onClick={() => { onLoad(item.sql); onClose(); }}>载入</button>
                    <button type="button" className="btn btn-primary btn-sm" style={{ height: 22, padding: '0 7px' }} onClick={() => { onRun(item.sql); onClose(); }}><Play size={10} /> 执行</button>
                  </div>
                </div>
                <pre className="mono" style={{ margin: 0, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: item.error ? 'var(--red)' : 'var(--text-primary)' }}>
                  {item.sql}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
