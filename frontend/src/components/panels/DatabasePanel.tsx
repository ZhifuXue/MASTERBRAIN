import React, { useEffect, useRef, useState } from 'react';
import {
  Database, Plus, Trash2, Play, RefreshCw, Download, Table2, Key,
  FileCode, Sparkles, Upload, Check, Columns, Eye, Radar, Code2,
  Bookmark, GitCompare, Search, Copy, Edit3
} from 'lucide-react';
import { api } from '../../api/client';
import { initMonaco, monaco, monacoThemeForApp, updateSQLSchemaCompletions } from '../../editor/monacoSetup';
import { SavedQuery } from '../../types';
import { fmtShortcut } from '../../utils/platform';
import { useDialog } from '../modals/DialogContext';

interface DatabasePanelProps {
  workspaceRoot: string;
  refreshKey?: number;
  theme?: string;
  fontSize?: number;
  pendingSql?: { id: number; sql: string } | null;
  onPendingSqlHandled?: () => void;
  onActiveConnectionChange?: (id: string, name: string, schema: any) => void;
  onOpenGeneratedCode?: (filename: string, content: string, language: string) => void;
  onSendToCompare?: (leftText: string, title: string) => void;
  onAISqlRequest?: (schemaSummary: string, naturalPrompt: string) => Promise<string>;
}

const DB_ENGINES = [
  { id: 'mysql', label: 'MySQL', badge: '推荐 #1', defaultPort: 3306, defaultUser: 'root', defaultDb: '', defaultName: 'Local MySQL', color: '#4ea1ff' },
  { id: 'redis', label: 'Redis', badge: 'KV 缓存', defaultPort: 6379, defaultUser: '', defaultDb: '0', defaultName: 'Local Redis', color: '#ff6477' },
  { id: 'elasticsearch', label: 'Elasticsearch', badge: 'ES 检索', defaultPort: 9200, defaultUser: '', defaultDb: '', defaultName: 'Local Elasticsearch', color: '#38d39f' },
  { id: 'postgres', label: 'PostgreSQL', badge: 'PG', defaultPort: 5432, defaultUser: 'postgres', defaultDb: '', defaultName: 'Local PostgreSQL', color: '#7ea6ff' },
  { id: 'sqlite', label: 'SQLite', badge: '本地文件', defaultPort: 0, defaultUser: '', defaultDb: '', defaultName: 'Local SQLite', color: '#f5b95f' },
] as const;

const CODE_TARGETS = [
  { id: 'java-jpa', label: 'Java JPA + Lombok' },
  { id: 'java-record', label: 'Java 21 Record' },
  { id: 'python-sqlalchemy', label: 'Python SQLAlchemy 2.0' },
  { id: 'python-pydantic', label: 'Python Pydantic v2' },
  { id: 'go-struct', label: 'Go Struct (json/db)' },
  { id: 'typescript', label: 'TypeScript Interface' },
];

export const DatabasePanel: React.FC<DatabasePanelProps> = ({
  workspaceRoot,
  refreshKey = 0,
  theme = 'darcula',
  fontSize = 13,
  pendingSql,
  onPendingSqlHandled,
  onActiveConnectionChange,
  onOpenGeneratedCode,
  onSendToCompare,
  onAISqlRequest,
}) => {
  const { showPrompt, showConfirm } = useDialog();
  const [connections, setConnections] = useState<any[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [schemaTree, setSchemaTree] = useState<any>(null);
  const [tableFilter, setTableFilter] = useState('');
  const [selectedTable, setSelectedTable] = useState<{ schema: string; name: string; type?: string } | null>(null);
  const [columnsMap, setColumnsMap] = useState<Record<string, any[]>>({});
  const [sql, setSql] = useState('SELECT 1 AS ok;');
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [ddlModal, setDdlModal] = useState<{ title: string; ddl: string } | null>(null);
  const [exportModal, setExportModal] = useState<{ title: string; content: string } | null>(null);
  const [genModal, setGenModal] = useState<{
    schema: string; table: string; target: string; packageName: string;
    filename: string; language: string; code: string;
  } | null>(null);
  const [aiSqlPrompt, setAiSqlPrompt] = useState('');
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; colIdx: number; value: string } | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [pasteUrl, setPasteUrl] = useState('');
  const [urlParseMsg, setUrlParseMsg] = useState('');
  const [form, setForm] = useState({
    id: '', name: 'Local MySQL', driver: 'mysql', host: '127.0.0.1', port: 3306,
    database: '', username: 'root', password: '', sslMode: 'disable', readOnly: false,
  });
  const [testMsg, setTestMsg] = useState('');

  const selectEnginePreset = (drv: string) => {
    const spec = DB_ENGINES.find((e) => e.id === drv) || DB_ENGINES[0];
    setForm((prev) => ({
      ...prev,
      driver: spec.id,
      port: spec.defaultPort,
      username: spec.defaultUser,
      database: spec.id === 'redis' ? (prev.driver === 'redis' ? prev.database : '0') : (prev.driver === spec.id ? prev.database : spec.defaultDb),
      sslMode: spec.id === 'elasticsearch' && prev.sslMode === 'require' ? 'require' : 'disable',
      name: prev.id ? prev.name : spec.defaultName,
    }));
  };

  const openNewConnectionModal = (presetDriver = 'mysql') => {
    const spec = DB_ENGINES.find((e) => e.id === presetDriver) || DB_ENGINES[0];
    setForm({
      id: '',
      name: spec.defaultName,
      driver: spec.id,
      host: '127.0.0.1',
      port: spec.defaultPort,
      database: spec.defaultDb,
      username: spec.defaultUser,
      password: '',
      sslMode: 'disable',
      readOnly: false,
    });
    setPasteUrl('');
    setUrlParseMsg('');
    setTestMsg('');
    setShowAdd(true);
  };

  const applyParsedUrlClient = (rawInput: string) => {
    const raw = rawInput.trim();
    if (!raw) {
      setUrlParseMsg('');
      return;
    }
    // 1. Go MySQL DSN: user:pass@tcp(host:port)/dbname
    const dsnMatch = raw.match(/^([^:@]*)(?::([^@]*))?@tcp\(([^):]+)(?::(\d+))?\)\/([^?]*)/);
    if (dsnMatch) {
      const host = dsnMatch[3] || '127.0.0.1';
      const port = dsnMatch[4] ? Number(dsnMatch[4]) : 3306;
      const database = dsnMatch[5] || '';
      setForm((prev) => ({
        ...prev,
        driver: 'mysql',
        username: dsnMatch[1] || 'root',
        password: dsnMatch[2] || prev.password,
        host,
        port,
        database,
        name: database ? `MySQL · ${database}@${host}` : `MySQL · ${host}:${port}`,
      }));
      setUrlParseMsg('✓ 已自动解析 Go MySQL DSN 连接串');
      return;
    }
    // 2. JDBC or standard URI: jdbc:mysql://, mysql://, redis://, rediss://, es://, elasticsearch://, http(s)://, postgresql://, sqlite://
    const work = raw.replace(/^jdbc:/i, '');
    if (/^sqlite3?:/i.test(work)) {
      const p = work.replace(/^sqlite3?:(?:\/\/)?/i, '');
      setForm((prev) => ({
        ...prev,
        driver: 'sqlite',
        database: p,
        name: `SQLite · ${p.split(/[\\/]/).pop() || 'db'}`,
      }));
      setUrlParseMsg('✓ 已自动解析 SQLite 路径');
      return;
    }
    try {
      const normalized = /^[a-z0-9+.-]+:\/\//i.test(work)
        ? work
        : (work.includes(':3306') || work.includes('/') ? `mysql://${work}` : '');
      if (normalized) {
        const u = new URL(normalized);
        const proto = u.protocol.replace(':', '').toLowerCase();
        let driver = 'mysql';
        let defaultPort = 3306;
        let sslMode = 'disable';
        if (proto === 'redis' || proto === 'rediss') {
          driver = 'redis';
          defaultPort = 6379;
          if (proto === 'rediss') sslMode = 'require';
        } else if (proto === 'es' || proto === 'elasticsearch' || proto === 'opensearch' || proto === 'http' || proto === 'https') {
          driver = 'elasticsearch';
          defaultPort = 9200;
          if (proto === 'https') sslMode = 'require';
        } else if (proto.includes('postgres') || proto === 'pg') {
          driver = 'postgres';
          defaultPort = 5432;
        }
        const host = u.hostname || '127.0.0.1';
        const port = u.port ? Number(u.port) : defaultPort;
        let database = decodeURIComponent((u.pathname || '').replace(/^\/+/, '').split(';')[0]);
        if (driver === 'redis' && !database) {
          database = u.searchParams.get('db') || '0';
        }
        const username = decodeURIComponent(u.username || u.searchParams.get('user') || u.searchParams.get('username') || (driver === 'mysql' ? 'root' : ''));
        const password = decodeURIComponent(u.password || u.searchParams.get('password') || u.searchParams.get('pwd') || '');
        const labelMap: Record<string, string> = {
          mysql: 'MySQL',
          redis: 'Redis',
          elasticsearch: 'Elasticsearch',
          postgres: 'Postgres',
        };
        const label = labelMap[driver] || driver.toUpperCase();
        const connName = driver === 'redis'
          ? `Redis · ${host}:${port}/db${database || '0'}`
          : (database ? `${label} · ${database}@${host}` : `${label} · ${host}:${port}`);
        setForm((prev) => ({
          ...prev,
          driver,
          host,
          port,
          database,
          username,
          password: password || prev.password,
          sslMode: u.searchParams.get('sslmode') || sslMode,
          name: connName,
        }));
        setUrlParseMsg(`✓ 已自动填充 ${label} 连接信息`);
      }
    } catch {}
    // Also call backend parser asynchronously for CLI commands (`mysql -h ...`, `redis-cli -h ...`) and full JDBC edge cases
    api<any>('/api/db/parse-url', { method: 'POST', body: JSON.stringify({ url: raw }) })
      .then((parsed) => {
        if (parsed && parsed.driver) {
          setForm((prev) => ({
            ...prev,
            name: parsed.name || prev.name,
            driver: parsed.driver,
            host: parsed.host || prev.host,
            port: parsed.port || prev.port,
            database: parsed.database ?? prev.database,
            username: parsed.username ?? prev.username,
            password: parsed.password || prev.password,
            sslMode: parsed.sslMode || prev.sslMode,
          }));
          setUrlParseMsg(`✓ 已识别 ${parsed.driver.toUpperCase()} 连接串并自动填充全部字段`);
        }
      })
      .catch(() => {});
  };

  const sqlHostRef = useRef<HTMLDivElement>(null);
  const sqlEdRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const runQueryRef = useRef<(q?: string) => void>(() => {});

  const loadConnections = async () => {
    try {
      const list = await api<any[]>('/api/db/connections');
      setConnections(list || []);
      if (!activeId && list?.length) setActiveId(list[0].id);
    } catch {}
  };

  const loadSavedQueries = async () => {
    try {
      const list = await api<SavedQuery[]>('/api/db/saved-queries');
      setSavedQueries(list || []);
    } catch {}
  };

  useEffect(() => {
    loadConnections();
    loadSavedQueries();
  }, [workspaceRoot, refreshKey]);

  // Embedded DataGrip-style Monaco SQL Console with live Table/Column Autocomplete
  useEffect(() => {
    initMonaco();
    if (!sqlHostRef.current) return;
    const ed = monaco.editor.create(sqlHostRef.current, {
      value: sql,
      language: 'sql',
      theme: monacoThemeForApp(theme),
      fontSize: Math.max(12, fontSize),
      fontFamily: '"JetBrains Mono", "Fira Code", "SF Mono", Menlo, Consolas, monospace',
      minimap: { enabled: false },
      lineNumbers: 'on',
      scrollBeyondLastLine: false,
      automaticLayout: true,
      wordWrap: 'on',
      suggestOnTriggerCharacters: true,
      quickSuggestions: true,
      padding: { top: 6, bottom: 6 },
    });
    sqlEdRef.current = ed;

    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      const sel = ed.getSelection();
      const model = ed.getModel();
      const selected = sel && model && !sel.isEmpty() ? model.getValueInRange(sel) : '';
      runQueryRef.current(selected.trim() || ed.getValue());
    });

    const d = ed.onDidChangeModelContent(() => {
      setSql(ed.getValue());
    });
    return () => {
      d.dispose();
      ed.dispose();
      sqlEdRef.current = null;
    };
  }, []);

  useEffect(() => {
    const ed = sqlEdRef.current;
    if (ed && ed.getValue() !== sql) {
      ed.setValue(sql);
    }
  }, [sql]);

  useEffect(() => {
    monaco.editor.setTheme(monacoThemeForApp(theme));
  }, [theme]);

  const loadSchema = async (id: string) => {
    if (!id) return;
    setBusy(true);
    setError('');
    try {
      const tree = await api<any>(`/api/db/schema?id=${encodeURIComponent(id)}`);
      setSchemaTree(tree);
      if (tree?.columns) setColumnsMap(tree.columns);
      updateSQLSchemaCompletions(tree);
      const conn = connections.find((c) => c.id === id);
      onActiveConnectionChange?.(id, conn?.name || tree?.database || id, tree);
    } catch (e: any) {
      setError(e.message);
      setSchemaTree(null);
    } finally {
      setBusy(false);
    }
  };

  const activeConn = connections.find((c) => c.id === activeId);
  const activeDriver = (activeConn?.driver || schemaTree?.driver || 'mysql').toLowerCase();
  const isRedis = activeDriver === 'redis';
  const isES = activeDriver === 'elasticsearch';
  const isNoSQL = isRedis || isES;

  useEffect(() => {
    const ed = sqlEdRef.current;
    const model = ed?.getModel();
    if (model) {
      monaco.editor.setModelLanguage(model, isRedis ? 'plaintext' : isES ? 'json' : 'sql');
    }
    const defaults = new Set([
      'SELECT 1 AS ok;',
      'SCAN 0 COUNT 50',
      'GET /_cat/indices?format=json',
    ]);
    if (activeId && defaults.has(sql.trim())) {
      setSql(isRedis ? 'SCAN 0 COUNT 50' : isES ? 'GET /_cat/indices?format=json' : 'SELECT 1 AS ok;');
    }
  }, [activeId, activeDriver]);

  useEffect(() => {
    if (activeId) {
      setSelectedTable(null);
      loadSchema(activeId);
    }
  }, [activeId]);

  const runQuery = async (queryStr = sql) => {
    if (!activeId || !queryStr.trim()) {
      if (!activeId) setError('Select or auto-discover a database connection first.');
      return;
    }
    setError('');
    setNotice('');
    try {
      const safety = await api<{ dangerous: boolean; reason?: string }>('/api/db/check-safety', {
        method: 'POST',
        body: JSON.stringify({ query: queryStr }),
      });
      if (safety?.dangerous) {
        const ok = await showConfirm({
          title: '⚠️ Database Safety Guard',
          message: `${safety.reason}\n\nCommand / Query:\n${queryStr.slice(0, 260)}\n\n确定继续执行吗？`,
          confirmText: '确认执行',
          danger: true,
        });
        if (!ok) return;
      }
    } catch {}

    setBusy(true);
    try {
      const res = await api<any>('/api/db/query', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, query: queryStr, maxRows: 500 }),
      });
      setResult(res);
      setHistory((prev) => [queryStr.trim(), ...prev.filter((h) => h !== queryStr.trim())].slice(0, 20));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  runQueryRef.current = runQuery;

  // Execute SQL sent directly from code editors (Java/Python/SQL/MyBatis)
  useEffect(() => {
    if (pendingSql?.sql) {
      setSql(pendingSql.sql);
      if (activeId) {
        runQuery(pendingSql.sql);
      } else {
        setNotice('SQL loaded from editor — select a connection and press Execute.');
      }
      onPendingSqlHandled?.();
    }
  }, [pendingSql?.id]);

  const autoDiscoverProjectDBs = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const found = await api<any[]>('/api/db/autodiscover?save=true', { method: 'POST' });
      await loadConnections();
      if (found?.length) {
        const firstId = found[0]?.config?.id;
        if (firstId) setActiveId(firstId);
        const sources = Array.from(new Set(found.map((f) => f.source))).slice(0, 3).join(', ');
        setNotice(`Auto-discovered ${found.length} datasource(s) from ${sources}`);
      } else {
        setNotice('No Spring / .env / docker-compose / SQLite datasources detected in workspace.');
      }
    } catch (e: any) {
      setError(`Auto-discover error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const openEntityGenerator = async (schema: string, table: string, target = 'java-jpa', packageName = 'com.example.entity') => {
    setBusy(true);
    setError('');
    try {
      const gen = await api<any>('/api/db/generate-code', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, schema, table, target, packageName }),
      });
      setGenModal({
        schema,
        table,
        target: gen.target,
        packageName,
        filename: gen.filename,
        language: gen.language,
        code: gen.code,
      });
    } catch (e: any) {
      setError(`Code generation error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const inspectTable = async (schema: string, name: string, type = '') => {
    setSelectedTable({ schema, name, type });
    try {
      const cols = await api<any[]>(`/api/db/columns?id=${encodeURIComponent(activeId)}&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(name)}`);
      setColumnsMap((prev) => {
        const next = { ...prev, [name]: cols || [] };
        if (schemaTree && !isNoSQL) updateSQLSchemaCompletions({ ...schemaTree, columns: next });
        return next;
      });
    } catch {}
    let q = `SELECT * FROM ${name} LIMIT 100;`;
    if (isRedis) {
      const qKey = /\s/.test(name) ? JSON.stringify(name) : name;
      switch (type.toUpperCase()) {
        case 'HASH':
          q = `HGETALL ${qKey}`;
          break;
        case 'LIST':
          q = `LRANGE ${qKey} 0 50`;
          break;
        case 'SET':
          q = `SMEMBERS ${qKey}`;
          break;
        case 'ZSET':
          q = `ZRANGE ${qKey} 0 50 WITHSCORES`;
          break;
        default:
          q = `GET ${qKey}`;
      }
    } else if (isES) {
      q = `GET /${name}/_search\n{\n  "query": { "match_all": {} },\n  "size": 50\n}`;
    }
    setSql(q);
    await runQuery(q);
  };

  const showDDL = async (schema: string, name: string) => {
    try {
      const r = await api<{ ddl: string }>(`/api/db/ddl?id=${encodeURIComponent(activeId)}&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(name)}`);
      const titlePrefix = isRedis ? 'Redis Key' : isES ? 'ES Mapping & Settings' : 'DDL';
      setDdlModal({ title: `${titlePrefix}: ${name}`, ddl: r.ddl || '-- No DDL available' });
    } catch (e: any) {
      setError(e.message);
    }
  };

  const doExport = async (format: 'csv' | 'json' | 'sql') => {
    try {
      const r = await api<{ content: string }>('/api/db/export', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, query: sql, format, table: selectedTable?.name || 'results' }),
      });
      setExportModal({ title: `Export (${format.toUpperCase()})`, content: r.content });
    } catch (e: any) {
      setError(e.message);
    }
  };

  const saveCellEdit = async () => {
    if (!editingCell || !selectedTable || !result || isNoSQL) return;
    const cols = columnsMap[selectedTable.name] || [];
    const pkCols = cols.filter((c) => c.primaryKey).map((c) => c.name);
    const colName = result.columns[editingCell.colIdx];
    const row = result.rows[editingCell.rowIdx];
    const keys: Record<string, any> = {};
    if (pkCols.length > 0) {
      for (const pk of pkCols) {
        const idx = result.columns.indexOf(pk);
        if (idx >= 0) keys[pk] = row[idx];
      }
    } else {
      result.columns.forEach((c: string, i: number) => { keys[c] = row[i]; });
    }
    try {
      await api('/api/db/row-edit', {
        method: 'POST',
        body: JSON.stringify({
          connectionId: activeId,
          schema: selectedTable.schema,
          table: selectedTable.name,
          op: 'update',
          keys,
          values: { [colName]: editingCell.value },
        }),
      });
      setEditingCell(null);
      await runQuery(sql);
    } catch (e: any) {
      setError(`Row update failed: ${e.message}`);
    }
  };

  const handleSaveQuerySnippet = async () => {
    if (!sql.trim()) return;
    const name = await showPrompt({
      title: '保存查询片段 · Save Query Snippet',
      message: '为当前查询命令设置书签名称：',
      defaultValue: selectedTable ? `Query ${selectedTable.name}` : 'My Query',
    });
    if (!name?.trim()) return;
    try {
      const list = await api<SavedQuery[]>('/api/db/saved-queries', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), connectionId: activeId, sql: sql.trim() }),
      });
      setSavedQueries(list || []);
      setNotice(`Saved query "${name.trim()}"`);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleAISql = async () => {
    if (!onAISqlRequest || !aiSqlPrompt.trim()) return;
    setBusy(true);
    setError('');
    try {
      const tables = schemaTree?.tables || [];
      const summary = tables.map((t: any) => {
        const cols = (columnsMap[t.name] || []).map((c: any) => `${c.name} ${c.type}${c.primaryKey ? ' PK' : ''}`).join(', ');
        return `${t.type || 'Table'} ${t.name}(${cols})`;
      }).join('\n');
      const generated = await onAISqlRequest(summary, aiSqlPrompt);
      const match = generated.match(/```(?:sql|json|redis)?\s*([\s\S]*?)```/i);
      setSql((match ? match[1] : generated).trim());
      setAiSqlPrompt('');
    } catch (e: any) {
      setError(`AI Query error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const importIdeaDS = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{
        discovered: number;
        imported: number;
        updated: number;
        sources: string[];
        secretHintCount: number;
        connections: any[];
      }>('/api/db/import-jetbrains', { method: 'POST' });
      const list = res?.connections || [];
      setConnections(list);
      if (!activeId && list.length > 0) setActiveId(list[0].id);
      if ((res?.discovered || 0) > 0 || (res?.imported || 0) > 0) {
        const srcText = res.sources?.length ? `（来源: ${res.sources.slice(0, 3).join(' · ')}）` : '';
        const secHint = res.secretHintCount > 0 ? `；其中 ${res.secretHintCount} 个由系统钥匙串托管密码，点右侧编辑图标补填密码即可直连` : '';
        setNotice(`✓ 已同步 ${res.discovered} 个 IntelliJ / DataGrip 数据库配置（新增 ${res.imported} · 更新 ${res.updated}）${srcText}${secHint}`);
      } else {
        setNotice('未在本机 IntelliJ / DataGrip 全局目录或当前工程 .idea 中检测到 dataSources.xml；可尝试上方雷达图标扫描 application.yml / .env。');
      }
    } catch (e: any) {
      setError(`导入 IntelliJ 数据库配置失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const openEditActiveConnection = () => {
    const cur = connections.find((c) => c.id === activeId);
    if (!cur) return;
    const spec = DB_ENGINES.find((e) => e.id === cur.driver) || DB_ENGINES[0];
    setForm({
      id: cur.id || '',
      name: cur.name || '',
      driver: cur.driver || 'mysql',
      host: cur.host || '127.0.0.1',
      port: cur.port || spec.defaultPort,
      database: cur.database || '',
      username: cur.username || '',
      password: cur.password || '',
      sslMode: cur.sslMode || 'disable',
      readOnly: Boolean(cur.readOnly),
    });
    setPasteUrl('');
    setUrlParseMsg('');
    setTestMsg('');
    setShowAdd(true);
  };

  const visibleTables = (schemaTree?.tables || []).filter((t: any) =>
    !tableFilter.trim() || t.name.toLowerCase().includes(tableFilter.trim().toLowerCase())
  );

  return (
    <div style={{ display: 'flex', height: '100%', background: 'var(--bg-editor)' }}>
      {/* Left DB Explorer Sidebar */}
      <div style={{ width: 274, borderRight: '1px solid var(--border)', background: 'var(--bg-panel)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Database size={14} color="var(--orange)" /> Database</span>
          <div style={{ display: 'flex', gap: 1 }}>
            <button className="btn btn-ghost btn-sm" title="自动扫描当前工程 MySQL / Redis / ES / PG / SQLite (application.yml / .env / docker-compose)" onClick={autoDiscoverProjectDBs}><Radar size={13} color="var(--cyan)" /></button>
            <button className="btn btn-ghost btn-sm" data-testid="db-new-conn-btn" title="New Connection" onClick={() => openNewConnectionModal('mysql')}><Plus size={13} /></button>
            <button className="btn btn-ghost btn-sm" data-testid="db-import-jetbrains-btn" title="一键导入本机 IntelliJ IDEA / DataGrip / 当前工程 .idea 数据库配置" onClick={importIdeaDS}><Upload size={13} color="var(--green-bright)" /></button>
            <button className="btn btn-ghost btn-sm" title="刷新结构 (Refresh Schema / Keys / Indices)" onClick={() => activeId && loadSchema(activeId)}><RefreshCw size={12.5} /></button>
          </div>
        </div>

        {/* Connection selector */}
        <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 5 }}>
          <span
            title={schemaTree ? 'Connected' : activeId ? 'Connecting...' : 'Disconnected'}
            style={{
              width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
              background: schemaTree ? 'var(--green-bright)' : activeId ? 'var(--orange)' : 'var(--text-muted)',
              boxShadow: schemaTree ? '0 0 7px rgba(94, 194, 110, 0.65)' : undefined,
            }}
          />
          <select className="select" style={{ flex: 1, minWidth: 0 }} value={activeId} onChange={(e) => setActiveId(e.target.value)}>
            <option value="">-- Select Connection --</option>
            {connections.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.driver})</option>
            ))}
          </select>
          {activeId && (
            <button
              className="btn btn-ghost btn-sm"
              data-testid="db-edit-conn-btn"
              title="编辑连接配置 / 补填密码"
              onClick={openEditActiveConnection}
            >
              <Edit3 size={12} color="var(--accent-text)" />
            </button>
          )}
          {activeId && (
            <button className="btn btn-ghost btn-sm" title="Delete Connection" onClick={async () => {
              const ok = await showConfirm({
                title: '删除数据库连接',
                message: '确定移除当前数据库连接配置吗？',
                confirmText: '删除连接',
                danger: true,
              });
              if (!ok) return;
              await api(`/api/db/connections?id=${encodeURIComponent(activeId)}`, { method: 'DELETE' });
              setActiveId('');
              setSchemaTree(null);
              loadConnections();
            }}><Trash2 size={12} color="var(--red)" /></button>
          )}
        </div>

        {/* Quick Table / Key / Index Filter */}
        {schemaTree?.tables?.length > 0 && (
          <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 5 }}>
            <Search size={12} color="var(--text-muted)" />
            <input
              style={{ flex: 1, background: 'transparent', border: 'none', outline: 'none', color: 'var(--text-primary)', fontSize: 12 }}
              placeholder={isRedis ? 'Filter keys...' : isES ? 'Filter indices...' : 'Filter tables...'}
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
            />
            <span className="pill">{visibleTables.length}</span>
          </div>
        )}

        {/* Tables / Keys / Indices Tree */}
        <div className="panel-body" style={{ padding: 6 }}>
          {visibleTables.map((t: any) => (
            <div key={`${t.schema}.${t.name}`} style={{ marginBottom: 4 }}>
              <div
                className={`tree-row ${selectedTable?.name === t.name ? 'selected' : ''}`}
                style={{ paddingLeft: 4 }}
                onClick={() => inspectTable(t.schema, t.name, t.type)}
              >
                <Table2
                  size={13}
                  color={
                    isRedis ? '#ff6477'
                      : isES ? '#38d39f'
                        : t.type === 'VIEW' ? 'var(--accent-text)' : 'var(--cyan)'
                  }
                />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }} title={isES ? `${t.name} (${t.schema})` : t.name}>
                  {t.name}
                </span>
                {isRedis && t.type && (
                  <span className="pill" style={{ fontSize: 9, padding: '0 4px', opacity: 0.85 }}>{t.type}</span>
                )}
                {!isRedis && (
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '1px 4px' }}
                    title="Generate Entity / Model (Java / Python / Go / TS)"
                    onClick={(e) => { e.stopPropagation(); openEntityGenerator(t.schema, t.name); }}
                  >
                    <Code2 size={11.5} color="var(--accent-text)" />
                  </button>
                )}
                <button
                  className="btn btn-ghost btn-sm"
                  style={{ padding: '1px 4px' }}
                  title={isRedis ? 'Inspect Key Value & TTL' : isES ? 'View Mapping & Settings' : 'View DDL'}
                  onClick={(e) => { e.stopPropagation(); showDDL(t.schema, t.name); }}
                >
                  <FileCode size={11} />
                </button>
              </div>
              {isES && t.schema && (
                <div style={{ paddingLeft: 22, fontSize: 10, color: 'var(--text-muted)', marginBottom: 2 }}>
                  {t.schema}
                </div>
              )}
              {columnsMap[t.name]?.map((col: any) => (
                <div key={col.name} style={{ display: 'flex', alignItems: 'center', gap: 5, paddingLeft: 22, height: 20, fontSize: 11, color: 'var(--text-secondary)' }}>
                  {col.primaryKey ? <Key size={10} color="var(--yellow)" /> : <Columns size={10} />}
                  <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{col.name}</span>
                  <span style={{ color: 'var(--text-muted)', marginLeft: 'auto', paddingRight: 6, flexShrink: 0 }}>{col.type}</span>
                </div>
              ))}
            </div>
          ))}

          {!activeId && (
            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.55 }}>
              <div>纯原生 Go 引擎支持 <b>MySQL (推荐) · Redis · Elasticsearch · PostgreSQL · SQLite</b> — 零外部依赖。</div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => openNewConnectionModal('mysql')}>
                  <Plus size={11} /> MySQL
                </button>
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => openNewConnectionModal('redis')}>
                  <Plus size={11} color="#ff6477" /> Redis
                </button>
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => openNewConnectionModal('elasticsearch')}>
                  <Plus size={11} color="#38d39f" /> ES
                </button>
              </div>
              <button
                className="btn btn-sm"
                data-testid="db-empty-import-jetbrains-btn"
                onClick={importIdeaDS}
                disabled={busy}
              >
                <Upload size={12} color="var(--green-bright)" /> 从 IntelliJ / DataGrip 一键导入
              </button>
              <button className="btn btn-sm" onClick={autoDiscoverProjectDBs} disabled={busy}>
                <Radar size={12} color="var(--cyan)" /> 自动扫描工程 yml / .env / compose
              </button>
            </div>
          )}

          {/* Saved Queries Section */}
          {savedQueries.length > 0 && (
            <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', padding: '0 8px 4px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Saved Queries ({savedQueries.length})
              </div>
              {savedQueries.map((sq) => (
                <div key={sq.id} className="tree-row" style={{ height: 24, paddingLeft: 6 }} onClick={() => setSql(sq.sql)}>
                  <Bookmark size={11} color="var(--orange)" />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 11.5 }}>{sq.name}</span>
                  <button className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={async (e) => {
                    e.stopPropagation();
                    const next = await api<SavedQuery[]>(`/api/db/saved-queries?id=${encodeURIComponent(sq.id)}`, { method: 'DELETE' });
                    setSavedQueries(next || []);
                  }}><Trash2 size={10.5} color="var(--text-muted)" /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right Console + Result Grid */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {/* Console Toolbar */}
        <div style={{ padding: '6px 10px', background: 'var(--bg-toolbar)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button className="btn btn-primary btn-sm" disabled={!activeId || busy} onClick={() => runQuery()}>
            <Play size={12} /> Execute ({fmtShortcut('⌘↵')})
          </button>

          {isRedis ? (
            <div className="toolbar-capsule" style={{ height: 27 }}>
              <button className="btn btn-ghost btn-sm mono" disabled={!activeId || busy} onClick={() => { setSql('SCAN 0 COUNT 50'); runQuery('SCAN 0 COUNT 50'); }}>SCAN</button>
              <button className="btn btn-ghost btn-sm mono" disabled={!activeId || busy} onClick={() => { setSql('INFO'); runQuery('INFO'); }}>INFO</button>
              <button className="btn btn-ghost btn-sm mono" disabled={!activeId || busy} onClick={() => { setSql('DBSIZE'); runQuery('DBSIZE'); }}>DBSIZE</button>
              <button className="btn btn-ghost btn-sm mono" disabled={!activeId || busy} onClick={() => { setSql('KEYS *'); runQuery('KEYS *'); }}>KEYS *</button>
              <button className="btn btn-ghost btn-sm" disabled={!sql.trim()} title="Bookmark command" onClick={handleSaveQuerySnippet}><Bookmark size={11.5} /> Save</button>
            </div>
          ) : isES ? (
            <div className="toolbar-capsule" style={{ height: 27 }}>
              <button className="btn btn-ghost btn-sm mono" disabled={!activeId || busy} onClick={() => { const q = 'GET /_cat/indices?format=json'; setSql(q); runQuery(q); }}>_cat/indices</button>
              <button className="btn btn-ghost btn-sm mono" disabled={!activeId || busy} onClick={() => { const q = 'GET /_cluster/health'; setSql(q); runQuery(q); }}>_cluster/health</button>
              <button className="btn btn-ghost btn-sm mono" disabled={!activeId || busy} onClick={() => { const idx = selectedTable?.name || activeConn?.database || '_all'; const q = `GET /${idx}/_search\n{\n  "query": { "match_all": {} },\n  "size": 50\n}`; setSql(q); runQuery(q); }}>match_all</button>
              <button className="btn btn-ghost btn-sm" disabled={!sql.trim()} title="Bookmark ES query" onClick={handleSaveQuerySnippet}><Bookmark size={11.5} /> Save</button>
            </div>
          ) : (
            <div className="toolbar-capsule" style={{ height: 27 }}>
              <button
                className="btn btn-ghost btn-sm"
                disabled={!activeId || busy || !sql.trim()}
                title="Show Query Execution Plan (EXPLAIN)"
                onClick={() => {
                  const drv = (schemaTree?.driver || '').toLowerCase();
                  const prefix = drv.includes('sqlite') ? 'EXPLAIN QUERY PLAN ' : 'EXPLAIN ';
                  runQuery(prefix + sql.trim().replace(/^EXPLAIN(\s+QUERY\s+PLAN)?\s+/i, ''));
                }}
              >
                <Eye size={12} /> Explain
              </button>
              <button
                className="btn btn-ghost btn-sm"
                disabled={!sql.trim()}
                title="Pretty-format SQL"
                onClick={async () => {
                  try {
                    const r = await api<{ content: string }>('/api/fs/format', { method: 'POST', body: JSON.stringify({ language: 'sql', content: sql }) });
                    setSql(r.content);
                  } catch {}
                }}
              >
                Format
              </button>
              <button className="btn btn-ghost btn-sm" disabled={!sql.trim()} title="Bookmark this SQL query" onClick={handleSaveQuerySnippet}>
                <Bookmark size={11.5} /> Save
              </button>
              {selectedTable && (
                <>
                  <button
                    className="btn btn-ghost btn-sm"
                    title={`Generate Java / Python / Go / TS Entity for ${selectedTable.name}`}
                    onClick={() => openEntityGenerator(selectedTable.schema, selectedTable.name)}
                  >
                    <Code2 size={12} color="var(--accent-text)" /> Gen Entity
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    title={`Insert new row into ${selectedTable.name}`}
                    onClick={async () => {
                      const cols = columnsMap[selectedTable.name] || [];
                      const colNames = cols.map((c: any) => c.name);
                      const raw = await showPrompt({
                        title: `插入新行 · Insert into ${selectedTable.name}`,
                        message: `请以 JSON 对象格式输入列值（字段: ${colNames.join(', ')}）：`,
                        defaultValue: '{}',
                        multiline: true,
                        confirmText: '插入数据',
                      });
                      if (!raw) return;
                      try {
                        const values = JSON.parse(raw);
                        await api('/api/db/row-edit', {
                          method: 'POST',
                          body: JSON.stringify({ connectionId: activeId, schema: selectedTable.schema, table: selectedTable.name, op: 'insert', values }),
                        });
                        await runQuery(`SELECT * FROM ${selectedTable.name} LIMIT 100;`);
                      } catch (e: any) {
                        setError(`Insert failed: ${e.message}`);
                      }
                    }}
                  >
                    <Plus size={12} /> Insert
                  </button>
                </>
              )}
            </div>
          )}

          <div className="toolbar-capsule" style={{ height: 27 }}>
            <button className="btn btn-ghost btn-sm" disabled={!result?.isSelect} onClick={() => doExport('csv')}><Download size={11.5} /> CSV</button>
            <button className="btn btn-ghost btn-sm" disabled={!result?.isSelect} onClick={() => doExport('json')}><Download size={11.5} /> JSON</button>
            {!isNoSQL && (
              <button className="btn btn-ghost btn-sm" disabled={!result?.isSelect} onClick={() => doExport('sql')}><Download size={11.5} /> SQL</button>
            )}
          </div>
          {onAISqlRequest && (
            <div style={{ display: 'flex', gap: 4, marginLeft: 'auto', alignItems: 'center' }}>
              <input
                className="input"
                style={{ width: 210 }}
                placeholder={isRedis ? 'Ask AI for Redis commands...' : isES ? 'Ask AI for ES DSL query...' : 'Ask AI to write SQL from schema...'}
                value={aiSqlPrompt}
                onChange={(e) => setAiSqlPrompt(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAISql()}
              />
              <button className="btn btn-sm" disabled={busy || !aiSqlPrompt.trim()} onClick={handleAISql}>
                <Sparkles size={12} color="var(--accent-text)" /> {isES ? 'AI ES' : isRedis ? 'AI Redis' : 'AI SQL'}
              </button>
            </div>
          )}
        </div>

        {/* Monaco Console Editor */}
        <div style={{ height: 168, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column' }}>
          <div ref={sqlHostRef} style={{ flex: 1, minHeight: 0 }} />
          {history.length > 0 && (
            <div style={{ display: 'flex', gap: 4, padding: '3px 8px', background: 'var(--bg-panel-alt)', borderTop: '1px solid var(--border)', overflowX: 'auto' }}>
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)', alignSelf: 'center' }}>History:</span>
              {history.slice(0, 6).map((h, i) => (
                <button key={i} className="btn btn-ghost btn-sm mono" style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 11 }} onClick={() => setSql(h)}>
                  {h}
                </button>
              ))}
            </div>
          )}
        </div>

        {notice && <div style={{ padding: '5px 10px', background: 'var(--green-soft)', color: 'var(--green-bright)', fontSize: 11.5, borderBottom: '1px solid var(--border)' }}>{notice}</div>}
        {error && <div style={{ padding: '6px 10px', background: 'var(--red-soft)', color: 'var(--red)', fontSize: 12, borderBottom: '1px solid var(--border)' }}>{error}</div>}

        {/* Query Result Grid */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {result && (
            <div style={{ padding: '5px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', fontSize: 11.5, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span className="pill pill-green">
                  {result.isSelect ? `${result.rowCount} row(s)` : result.message}
                </span>
                <span className="pill mono">{result.durationMs}ms</span>
                {result.message && result.isSelect && (
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{result.message}</span>
                )}
                {result.truncated && <span className="pill pill-orange">truncated @ 500</span>}
              </div>
              {selectedTable && result.isSelect && !isNoSQL && (
                <span style={{ color: 'var(--cyan)', fontSize: 11 }}>Double-click any cell to UPDATE · Click trash to DELETE</span>
              )}
            </div>
          )}
          <div style={{ flex: 1, overflow: 'auto' }}>
            {result?.isSelect && (
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 38 }}>#</th>
                    {result.columns.map((c: string, i: number) => (
                      <th key={c}>{c} <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: 10 }}>{result.columnTypes?.[i]}</span></th>
                    ))}
                    {selectedTable && !isNoSQL && <th style={{ width: 34 }}></th>}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row: any[], rIdx: number) => (
                    <tr key={rIdx}>
                      <td style={{ color: 'var(--text-muted)' }}>{rIdx + 1}</td>
                      {row.map((val: any, cIdx: number) => {
                        const isEd = !isNoSQL && editingCell?.rowIdx === rIdx && editingCell?.colIdx === cIdx;
                        return (
                          <td
                            key={cIdx}
                            onDoubleClick={() => selectedTable && !isNoSQL && setEditingCell({ rowIdx: rIdx, colIdx: cIdx, value: val === null ? '' : String(val) })}
                          >
                            {isEd ? (
                              <div style={{ display: 'flex', gap: 4 }}>
                                <input
                                  className="input mono"
                                  style={{ padding: '1px 4px', width: '100%' }}
                                  autoFocus
                                  value={editingCell.value}
                                  onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') saveCellEdit();
                                    if (e.key === 'Escape') setEditingCell(null);
                                  }}
                                />
                                <button className="btn btn-primary btn-sm" onClick={saveCellEdit}><Check size={11} /></button>
                              </div>
                            ) : (
                              val === null ? <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>NULL</span> : String(val)
                            )}
                          </td>
                        );
                      })}
                      {selectedTable && !isNoSQL && (
                        <td style={{ textAlign: 'center' }}>
                          <button
                            className="btn btn-ghost btn-sm"
                            style={{ padding: 2 }}
                            title="Delete Row"
                            onClick={async () => {
                              const ok = await showConfirm({
                                title: '删除数据行 · Delete Row',
                                message: '确定从数据库表中删除该行记录吗？',
                                confirmText: '删除记录',
                                danger: true,
                              });
                              if (!ok) return;
                              const cols = columnsMap[selectedTable.name] || [];
                              const pkCols = cols.filter((c: any) => c.primaryKey).map((c: any) => c.name);
                              const keys: Record<string, any> = {};
                              if (pkCols.length > 0) {
                                pkCols.forEach((pk: string) => { const idx = result.columns.indexOf(pk); if (idx >= 0) keys[pk] = row[idx]; });
                              } else {
                                result.columns.forEach((c: string, i: number) => { keys[c] = row[i]; });
                              }
                              try {
                                await api('/api/db/row-edit', {
                                  method: 'POST',
                                  body: JSON.stringify({ connectionId: activeId, schema: selectedTable.schema, table: selectedTable.name, op: 'delete', keys }),
                                });
                                await runQuery(sql);
                              } catch (e: any) {
                                setError(`Delete failed: ${e.message}`);
                              }
                            }}
                          >
                            <Trash2 size={11} color="var(--red)" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Add / Edit Connection Modal */}
      {showAdd && (
        <div className="modal-backdrop" onClick={() => setShowAdd(false)}>
          <div className="modal-box" style={{ width: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Database size={13.5} color="var(--accent-text)" /> {form.id ? '编辑数据库连接 (Edit Connection)' : '新建数据库连接 (New Database Connection)'}
              </span>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowAdd(false)}>✕</button>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Quick Engine Selector Strip — MySQL #1! */}
              <div data-testid="db-engine-pills" style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 5 }}>
                {DB_ENGINES.map((eng) => {
                  const selected = form.driver === eng.id;
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      data-testid={`db-engine-pill-${eng.id}`}
                      onClick={() => selectEnginePreset(eng.id)}
                      style={{
                        padding: '6px 4px',
                        borderRadius: 7,
                        border: `1px solid ${selected ? eng.color : 'var(--border)'}`,
                        background: selected ? 'rgba(59,124,246,0.14)' : 'var(--bg-panel-alt)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 2,
                      }}
                    >
                      <span style={{ fontSize: 11.5, fontWeight: selected ? 700 : 500, color: selected ? eng.color : 'var(--text-primary)' }}>
                        {eng.label}
                      </span>
                      <span style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{eng.badge}</span>
                    </button>
                  );
                })}
              </div>

              {/* 1-Click Paste MySQL / Redis / ES / JDBC / DSN URL Box */}
              <div
                style={{
                  padding: '9px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(59, 124, 246, 0.38)',
                  background: 'rgba(59, 124, 246, 0.08)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600, color: 'var(--accent-text)' }}>
                    ⚡ 粘贴连接串一键自动填充
                  </span>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>MySQL · Redis · ES (http/https/es://) · PG · SQLite</span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input mono"
                    data-testid="db-paste-url-input"
                    style={{ flex: 1, fontSize: 11.5 }}
                    placeholder={
                      form.driver === 'redis'
                        ? '例如: redis://:password@127.0.0.1:6379/0 或 redis-cli -h 127.0.0.1 -p 6379 -a pass'
                        : form.driver === 'elasticsearch'
                          ? '例如: es://elastic:pass@127.0.0.1:9200 或 https://elastic:pass@host:9200'
                          : '例如: jdbc:mysql://root:123456@127.0.0.1:3306/mydb?useSSL=false'
                    }
                    value={pasteUrl}
                    onChange={(e) => {
                      setPasteUrl(e.target.value);
                      applyParsedUrlClient(e.target.value);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => applyParsedUrlClient(pasteUrl)}
                    disabled={!pasteUrl.trim()}
                  >
                    识别填充
                  </button>
                </div>
                {urlParseMsg && (
                  <div style={{ fontSize: 11, color: 'var(--green-bright)' }}>{urlParseMsg}</div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>数据库类型 (Database Engine)</span>
                  <select
                    className="select"
                    data-testid="db-driver-select"
                    value={form.driver}
                    onChange={(e) => selectEnginePreset(e.target.value)}
                  >
                    <option value="mysql">MySQL / MariaDB (推荐 #1)</option>
                    <option value="redis">Redis (KV / 缓存)</option>
                    <option value="elasticsearch">Elasticsearch / OpenSearch (ES)</option>
                    <option value="postgres">PostgreSQL</option>
                    <option value="sqlite">SQLite 3 (本地文件)</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>连接名称 (Connection Name)</span>
                  <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </label>
              </div>

              {form.driver !== 'sqlite' && (
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      {form.driver === 'elasticsearch' ? '主机 / 节点地址 (Host 或 https://...)' : '主机 (Host)'}
                    </span>
                    <input className="input mono" data-testid="db-host-input" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>端口 (Port)</span>
                    <input className="input mono" data-testid="db-port-input" type="number" value={form.port} onChange={(e) => setForm({ ...form, port: Number(e.target.value) })} />
                  </label>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: (form.driver === 'redis' || form.driver === 'elasticsearch') ? '1.3fr 1fr' : '1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    {form.driver === 'sqlite'
                      ? 'SQLite 文件路径 (不存在则自动创建)'
                      : form.driver === 'redis'
                        ? 'Redis DB 编号 (0 - 15)'
                        : form.driver === 'elasticsearch'
                          ? '默认索引 (可留空浏览全集群索引)'
                          : '数据库名 (Database / Schema)'}
                  </span>
                  <input
                    className="input mono"
                    data-testid="db-database-input"
                    placeholder={
                      form.driver === 'sqlite'
                        ? `${workspaceRoot || '/tmp'}/app.db`
                        : form.driver === 'redis'
                          ? '0'
                          : form.driver === 'elasticsearch'
                            ? '可留空，或填如 orders / logs-*'
                            : 'mydb (可留空连接实例)'
                    }
                    value={form.database}
                    onChange={(e) => setForm({ ...form, database: e.target.value })}
                  />
                </label>

                {(form.driver === 'redis' || form.driver === 'elasticsearch') && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      {form.driver === 'redis' ? 'TLS / SSL 模式' : '协议 / TLS'}
                    </span>
                    <select
                      className="select"
                      value={form.sslMode || 'disable'}
                      onChange={(e) => setForm({ ...form, sslMode: e.target.value })}
                    >
                      <option value="disable">{form.driver === 'elasticsearch' ? 'HTTP (明文)' : '普通 TCP'}</option>
                      <option value="require">{form.driver === 'elasticsearch' ? 'HTTPS (兼容自签名证书)' : 'TLS / rediss://'}</option>
                      <option value="verify-full">{form.driver === 'elasticsearch' ? 'HTTPS (严格校验证书)' : 'TLS (严格校验)'}</option>
                    </select>
                  </label>
                )}
              </div>

              {form.driver !== 'sqlite' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      {form.driver === 'redis'
                        ? 'ACL 用户名 (Redis 6+ 选填)'
                        : form.driver === 'elasticsearch'
                          ? '用户名 (elastic / ApiKey / Bearer，选填)'
                          : '用户名 (Username)'}
                    </span>
                    <input
                      className="input mono"
                      data-testid="db-user-input"
                      placeholder={form.driver === 'elasticsearch' ? '无认证可留空' : form.driver === 'redis' ? '默认可留空' : ''}
                      value={form.username}
                      onChange={(e) => setForm({ ...form, username: e.target.value })}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      {form.driver === 'elasticsearch' ? '密码 / API Key (选填)' : '密码 (Password)'}
                    </span>
                    <input className="input mono" data-testid="db-pass-input" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                  </label>
                </div>
              )}

              {testMsg && <div style={{ fontSize: 11.5, color: testMsg.startsWith('Error') ? 'var(--red)' : 'var(--green-bright)' }}>{testMsg}</div>}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={form.readOnly} onChange={(e) => setForm({ ...form, readOnly: e.target.checked })} /> 只读保护 (Read-Only)
                </label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn" onClick={async () => {
                    try {
                      const r = await api<{ version: string }>('/api/db/test', { method: 'POST', body: JSON.stringify(form) });
                      setTestMsg(`Connected: ${r.version}`);
                    } catch (e: any) {
                      setTestMsg(`Error: ${e.message}`);
                    }
                  }}>测试连接 (Test)</button>
                  <button className="btn btn-primary" onClick={async () => {
                    const saved = await api<any>('/api/db/connections', { method: 'POST', body: JSON.stringify(form) });
                    await loadConnections();
                    setActiveId(saved.id);
                    setShowAdd(false);
                  }}>保存并连接 (Save &amp; Connect)</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Schema-to-Code Entity Generator Modal */}
      {genModal && (
        <div className="modal-backdrop" onClick={() => setGenModal(null)}>
          <div className="modal-box" style={{ width: 760 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Code2 size={14} color="var(--accent-text)" /> Generate Entity / Model — <span className="pill pill-blue">{genModal.table}</span>
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn btn-sm" onClick={() => { navigator.clipboard.writeText(genModal.code); setNotice(`Copied ${genModal.filename}`); }}>
                  <Copy size={12} /> Copy
                </button>
                {onOpenGeneratedCode && (
                  <button className="btn btn-primary btn-sm" onClick={() => { onOpenGeneratedCode(genModal.filename, genModal.code, genModal.language); setGenModal(null); }}>
                    Open in Editor
                  </button>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => setGenModal(null)}>✕</button>
              </div>
            </div>
            <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-toolbar)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <div className="segmented">
                {CODE_TARGETS.map((t) => (
                  <button
                    key={t.id}
                    className={`seg-btn ${genModal.target === t.id ? 'active' : ''}`}
                    onClick={() => openEntityGenerator(genModal.schema, genModal.table, t.id, genModal.packageName)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {(genModal.target.startsWith('java') || genModal.target === 'go-struct') && (
                <input
                  className="input mono"
                  style={{ width: 180, marginLeft: 'auto', padding: '3px 8px' }}
                  placeholder="Package name"
                  value={genModal.packageName}
                  onChange={(e) => setGenModal({ ...genModal, packageName: e.target.value })}
                  onBlur={() => openEntityGenerator(genModal.schema, genModal.table, genModal.target, genModal.packageName)}
                />
              )}
            </div>
            <pre className="mono selectable" style={{ padding: 14, overflow: 'auto', maxHeight: '62vh', fontSize: 12.5, lineHeight: 1.55, margin: 0, background: 'var(--bg-editor)' }}>
              {genModal.code}
            </pre>
          </div>
        </div>
      )}

      {/* DDL / Export Modal */}
      {(ddlModal || exportModal) && (
        <div className="modal-backdrop" onClick={() => { setDdlModal(null); setExportModal(null); }}>
          <div className="modal-box" style={{ width: 680 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span>{ddlModal?.title || exportModal?.title}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {ddlModal && onSendToCompare && (
                  <button className="btn btn-sm" onClick={() => { onSendToCompare(ddlModal.ddl, ddlModal.title); setDdlModal(null); }}>
                    <GitCompare size={12} color="var(--cyan)" /> Compare DDL
                  </button>
                )}
                <button className="btn btn-sm" onClick={() => navigator.clipboard.writeText(ddlModal?.ddl || exportModal?.content || '')}>Copy</button>
                <button className="btn btn-ghost btn-sm" onClick={() => { setDdlModal(null); setExportModal(null); }}>Close</button>
              </div>
            </div>
            <pre className="mono selectable" style={{ padding: 14, overflow: 'auto', maxHeight: '65vh', fontSize: 12, margin: 0, background: 'var(--bg-editor)' }}>
              {ddlModal?.ddl || exportModal?.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
