import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Database, Plus, Trash2, Play, RefreshCw, Download, Table2, Key,
  FileCode, Sparkles, Upload, Check, Columns, Eye, Radar, Code2,
  Bookmark, GitCompare, Search, Copy, Edit3, Layers, ArrowUp, ArrowDown,
  ChevronLeft, ChevronRight, X, PlusCircle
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
  { id: 'java-mybatis-plus', label: 'MyBatis-Plus' },
  { id: 'mybatis-xml', label: 'MyBatis XML' },
  { id: 'java-jpa', label: 'Java JPA' },
  { id: 'java-record', label: 'Java 21 Record' },
  { id: 'python-sqlalchemy', label: 'SQLAlchemy 2.0' },
  { id: 'python-pydantic', label: 'Pydantic v2' },
  { id: 'go-struct', label: 'Go Struct' },
  { id: 'typescript', label: 'TypeScript' },
];

interface ConsoleTab {
  id: string;
  title: string;
  sql: string;
}

interface TableMeta {
  schema: string;
  name: string;
  engine?: string;
  collation?: string;
  comment?: string;
  approxRows: number;
  dataBytes: number;
  indexBytes: number;
  columns: Array<{
    name: string;
    type: string;
    nullable: boolean;
    primaryKey: boolean;
    defaultVal?: string;
    comment?: string;
    extra?: string;
  }>;
  indexes: Array<{
    name: string;
    unique: boolean;
    primary: boolean;
    type?: string;
    columns: string[];
  }>;
  foreignKeys: Array<{
    name: string;
    column: string;
    refTable: string;
    refColumn: string;
  }>;
}

function fmtBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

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
  const [availableDbs, setAvailableDbs] = useState<string[]>([]);
  const [schemaTree, setSchemaTree] = useState<any>(null);
  const [tableFilter, setTableFilter] = useState('');
  const [selectedTable, setSelectedTable] = useState<{ schema: string; name: string; type?: string } | null>(null);
  const [columnsMap, setColumnsMap] = useState<Record<string, any[]>>({});
  const [viewMode, setViewMode] = useState<'data' | 'structure'>('data');
  const [tableMeta, setTableMeta] = useState<TableMeta | null>(null);
  const [tableCtxMenu, setTableCtxMenu] = useState<{ x: number; y: number; schema: string; name: string; type?: string } | null>(null);

  // Multi-tab SQL Consoles
  const [consoles, setConsoles] = useState<ConsoleTab[]>([{ id: 'c-1', title: 'Console 1', sql: 'SELECT 1 AS ok;' }]);
  const [activeConsoleId, setActiveConsoleId] = useState('c-1');
  const activeConsole = consoles.find((c) => c.id === activeConsoleId) || consoles[0];
  const sql = activeConsole?.sql ?? 'SELECT 1 AS ok;';
  const setSql = (val: string) => {
    setConsoles((prev) => prev.map((c) => (c.id === activeConsoleId ? { ...c, sql: val } : c)));
  };

  const [result, setResult] = useState<any>(null);
  const [rowFilter, setRowFilter] = useState('');
  const [sortState, setSortState] = useState<{ colIdx: number; dir: 'asc' | 'desc' } | null>(null);
  const [pageOffset, setPageOffset] = useState(0);
  const [pageSize] = useState(100);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [ddlModal, setDdlModal] = useState<{ title: string; ddl: string } | null>(null);
  const [exportModal, setExportModal] = useState<{ title: string; content: string } | null>(null);
  const [scanModal, setScanModal] = useState<{ items: Array<{ source: string; config: any }> } | null>(null);
  const [rowFormModal, setRowFormModal] = useState<{
    mode: 'insert' | 'clone';
    schema: string;
    table: string;
    values: Record<string, string>;
    nulls: Record<string, boolean>;
  } | null>(null);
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

  useEffect(() => {
    if (!tableCtxMenu) return;
    const close = () => setTableCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setTableCtxMenu(null); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [tableCtxMenu]);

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

  const openEditConnection = (cur: any) => {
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

  const applyParsedUrlClient = (rawInput: string) => {
    const raw = rawInput
      .replace(/&amp;/gi, '&')
      .replace(/\\:/g, ':')
      .replace(/\\=/g, '=')
      .trim();
    if (!raw) {
      setUrlParseMsg('');
      return;
    }

    // Immediate optimistic client parse for standard single-line URLs (while backend handles YAML/XML/p6spy/replication/failover/placeholders)
    const unquoted = raw.replace(/^(?:spring\.datasource(?:\.[\w.-]+)?\.url|jdbc-url|jdbcUrl|url)\s*[:=]\s*/i, '').replace(/^["']|["']$/g, '').replace(/\$\{[A-Za-z0-9_.\-]+:-?([^}]*)\}/g, '$1');
    const dsnMatch = unquoted.match(/^([^:@]*)(?::([^@]*))?@tcp\(([^):]+)(?::(\d+))?\)\/([^?]*)/);
    if (dsnMatch && !raw.includes('\n')) {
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
    } else if (!raw.includes('\n')) {
      const work = unquoted
        .replace(/^jdbc:/i, '')
        .replace(/^(?:p6spy|log4jdbc|tracing|aws-wrapper|shardingsphere|otel):/i, '')
        .replace(/^(mysql|mariadb):(?:replication|loadbalance|failover|aurora):\/\//i, '$1://');
      if (/^sqlite3?:/i.test(work)) {
        const p = work.replace(/^sqlite3?:(?:\/\/)?/i, '').split('?')[0];
        setForm((prev) => ({
          ...prev,
          driver: 'sqlite',
          database: p,
          name: `SQLite · ${p.split(/[\\/]/).pop() || 'db'}`,
        }));
        setUrlParseMsg('✓ 已自动解析 SQLite 路径');
      } else {
        try {
          const normalized = /^[a-z0-9+.-]+:\/\//i.test(work)
            ? work
            : (work.includes(':3306') || work.includes('/') ? `mysql://${work}` : '');
          if (normalized) {
            const firstHostNorm = normalized.replace(/(^[^/]+:\/\/(?:[^@/]*@)?)([^,/]+),[^/?]+/, '$1$2');
            const u = new URL(firstHostNorm);
            const proto = u.protocol.replace(':', '').split('+')[0].toLowerCase();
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
            if (driver === 'redis' && !database) database = u.searchParams.get('db') || '0';
            const username = decodeURIComponent(u.username || u.searchParams.get('user') || u.searchParams.get('username') || (driver === 'mysql' ? 'root' : ''));
            const password = decodeURIComponent(u.password || u.searchParams.get('password') || u.searchParams.get('pwd') || '');
            const labelMap: Record<string, string> = { mysql: 'MySQL', redis: 'Redis', elasticsearch: 'Elasticsearch', postgres: 'Postgres' };
            const label = labelMap[driver] || driver.toUpperCase();
            setForm((prev) => ({
              ...prev,
              driver,
              host,
              port,
              database,
              username,
              password: password || prev.password,
              sslMode: u.searchParams.get('sslmode') || sslMode,
              name: driver === 'redis' ? `Redis · ${host}:${port}/db${database || '0'}` : (database ? `${label} · ${database}@${host}` : `${label} · ${host}:${port}`),
            }));
            setUrlParseMsg(`✓ 已自动填充 ${label} 连接信息`);
          }
        } catch {}
      }
    }

    // Authoritative backend parser handles multi-line YAML/properties/XML blocks, passwords with '@'/':', p6spy/replication/address=, CLI strings
    api<any>('/api/db/parse-url', { method: 'POST', body: JSON.stringify({ url: rawInput }) })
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
          setUrlParseMsg(`✓ 已精准识别 ${parsed.driver.toUpperCase()} 连接配置（含占位符/多行凭据解析）`);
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
  }, [sql, activeConsoleId]);

  useEffect(() => {
    monaco.editor.setTheme(monacoThemeForApp(theme));
  }, [theme]);

  const loadDatabasesList = async (id: string) => {
    try {
      const dbs = await api<string[]>(`/api/db/databases?id=${encodeURIComponent(id)}`);
      setAvailableDbs(dbs || []);
    } catch {
      setAvailableDbs([]);
    }
  };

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
      loadDatabasesList(id);
    } catch (e: any) {
      setError(e.message);
      setSchemaTree(null);
    } finally {
      setBusy(false);
    }
  };

  const loadTableMeta = async (schema: string, name: string) => {
    if (!activeId) return;
    try {
      const m = await api<TableMeta>(`/api/db/table-meta?id=${encodeURIComponent(activeId)}&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(name)}`);
      setTableMeta(m);
      if (m?.columns) {
        setColumnsMap((prev) => ({ ...prev, [name]: m.columns }));
      }
    } catch (e: any) {
      setError(`读取表结构失败: ${e.message}`);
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
    const defaults = new Set(['SELECT 1 AS ok;', 'SCAN 0 COUNT 50', 'GET /_cat/indices?format=json']);
    if (activeId && defaults.has(sql.trim())) {
      setSql(isRedis ? 'SCAN 0 COUNT 50' : isES ? 'GET /_cat/indices?format=json' : 'SELECT 1 AS ok;');
    }
  }, [activeId, activeDriver]);

  useEffect(() => {
    if (activeId) {
      setSelectedTable(null);
      setTableMeta(null);
      setViewMode('data');
      loadSchema(activeId);
    } else {
      setAvailableDbs([]);
    }
  }, [activeId]);

  const handleSwitchDatabase = async (nextDb: string) => {
    if (!activeId) return;
    try {
      await api('/api/db/switch-database', {
        method: 'POST',
        body: JSON.stringify({ id: activeId, database: nextDb }),
      });
      await loadConnections();
      await loadSchema(activeId);
      setNotice(`已切换至数据库: ${nextDb}`);
    } catch (e: any) {
      setError(`切换数据库失败: ${e.message}`);
    }
  };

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
      setSortState(null);
      setViewMode('data');
      setHistory((prev) => [queryStr.trim(), ...prev.filter((h) => h !== queryStr.trim())].slice(0, 20));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  runQueryRef.current = runQuery;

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
      const found = await api<Array<{ source: string; config: any }>>('/api/db/autodiscover?save=true', { method: 'POST' });
      await loadConnections();
      if (found?.length) {
        setScanModal({ items: found });
        const firstId = found[0]?.config?.id;
        if (!activeId && firstId) setActiveId(firstId);
        setNotice(`✓ 已精准识别 ${found.length} 个工程数据源（按 MySQL 优先排序）`);
      } else {
        setNotice('未在工程配置文件（application*.yml / jdbc.properties / spring-*.xml / .env / docker-compose）中检测到数据库连接。');
      }
    } catch (e: any) {
      setError(`Auto-discover error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const openEntityGenerator = async (schema: string, table: string, target = 'java-mybatis-plus', packageName = 'com.example.entity') => {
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

  const inspectTable = async (schema: string, name: string, type = '', openStructure = false) => {
    setSelectedTable({ schema, name, type });
    setPageOffset(0);
    await loadTableMeta(schema, name);
    if (openStructure) {
      setViewMode('structure');
      return;
    }
    let q = `SELECT * FROM ${name} LIMIT ${pageSize};`;
    if (isRedis) {
      const qKey = /\s/.test(name) ? JSON.stringify(name) : name;
      switch (type.toUpperCase()) {
        case 'HASH': q = `HGETALL ${qKey}`; break;
        case 'LIST': q = `LRANGE ${qKey} 0 50`; break;
        case 'SET': q = `SMEMBERS ${qKey}`; break;
        case 'ZSET': q = `ZRANGE ${qKey} 0 50 WITHSCORES`; break;
        default: q = `GET ${qKey}`;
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

  const doExport = async (format: 'csv' | 'json' | 'sql' | 'markdown') => {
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

  const openVisualRowForm = (mode: 'insert' | 'clone', row?: any[]) => {
    if (!selectedTable) return;
    const cols = columnsMap[selectedTable.name] || [];
    const values: Record<string, string> = {};
    const nulls: Record<string, boolean> = {};
    cols.forEach((c: any) => {
      if (mode === 'clone' && row && result?.columns) {
        const idx = result.columns.indexOf(c.name);
        if (idx >= 0 && !c.primaryKey) {
          if (row[idx] === null || row[idx] === undefined) {
            values[c.name] = '';
            nulls[c.name] = true;
          } else {
            values[c.name] = String(row[idx]);
            nulls[c.name] = false;
          }
          return;
        }
      }
      values[c.name] = '';
      nulls[c.name] = Boolean(c.nullable && !c.defaultVal);
    });
    setRowFormModal({ mode, schema: selectedTable.schema, table: selectedTable.name, values, nulls });
  };

  const submitVisualRowForm = async () => {
    if (!rowFormModal) return;
    const cols = columnsMap[rowFormModal.table] || [];
    const payload: Record<string, any> = {};
    cols.forEach((c: any) => {
      if (rowFormModal.nulls[c.name]) {
        payload[c.name] = null;
      } else if (rowFormModal.values[c.name] !== '' || !c.primaryKey) {
        payload[c.name] = rowFormModal.values[c.name];
      }
    });
    try {
      await api('/api/db/row-edit', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, schema: rowFormModal.schema, table: rowFormModal.table, op: 'insert', values: payload }),
      });
      setRowFormModal(null);
      setNotice(`✓ 已插入新行到 ${rowFormModal.table}`);
      await runQuery(`SELECT * FROM ${rowFormModal.table} LIMIT ${pageSize} OFFSET ${pageOffset};`);
    } catch (e: any) {
      setError(`Insert failed: ${e.message}`);
    }
  };

  const saveCellEdit = async () => {
    if (!editingCell || !selectedTable || !result || isNoSQL) return;
    const cols = columnsMap[selectedTable.name] || [];
    const pkCols = cols.filter((c) => c.primaryKey).map((c) => c.name);
    const colName = result.columns[editingCell.colIdx];
    const row = displayedRows[editingCell.rowIdx];
    if (!row) return;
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
        const cols = (columnsMap[t.name] || []).map((c: any) => `${c.name} ${c.type}${c.primaryKey ? ' PK' : ''}${c.comment ? ` /*${c.comment}*/` : ''}`).join(', ');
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
        setNotice('未在本机 IntelliJ / DataGrip 全局目录或当前工程 .idea 中检测到 dataSources.xml；可点击雷达图标深度扫描工程配置文件。');
      }
    } catch (e: any) {
      setError(`导入 IntelliJ 数据库配置失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const addConsoleTab = () => {
    const nextNum = consoles.length + 1;
    const id = `c-${Date.now()}`;
    const defSql = isRedis ? 'SCAN 0 COUNT 50' : isES ? 'GET /_cat/indices?format=json' : 'SELECT 1 AS ok;';
    setConsoles((prev) => [...prev, { id, title: `Console ${nextNum}`, sql: defSql }]);
    setActiveConsoleId(id);
  };

  const closeConsoleTab = (id: string) => {
    if (consoles.length <= 1) return;
    const remaining = consoles.filter((c) => c.id !== id);
    setConsoles(remaining);
    if (activeConsoleId === id) setActiveConsoleId(remaining[0].id);
  };

  const visibleTables = (schemaTree?.tables || []).filter((t: any) =>
    !tableFilter.trim() || t.name.toLowerCase().includes(tableFilter.trim().toLowerCase()) || (t.schema || '').toLowerCase().includes(tableFilter.trim().toLowerCase())
  );

  const displayedRows = useMemo(() => {
    let rows: any[][] = result?.rows || [];
    const q = rowFilter.trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) => r.some((cell) => cell !== null && cell !== undefined && String(cell).toLowerCase().includes(q)));
    }
    if (sortState) {
      const { colIdx, dir } = sortState;
      rows = [...rows].sort((a, b) => {
        const av = a[colIdx];
        const bv = b[colIdx];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        const an = Number(av);
        const bn = Number(bv);
        const cmp = (!Number.isNaN(an) && !Number.isNaN(bn) && String(av).trim() !== '' && String(bv).trim() !== '')
          ? an - bn
          : String(av).localeCompare(String(bv));
        return dir === 'asc' ? cmp : -cmp;
      });
    }
    return rows;
  }, [result?.rows, rowFilter, sortState]);

  const toggleSort = (colIdx: number) => {
    setSortState((prev) => {
      if (!prev || prev.colIdx !== colIdx) return { colIdx, dir: 'asc' };
      if (prev.dir === 'asc') return { colIdx, dir: 'desc' };
      return null;
    });
  };

  const runPagedTableSelect = (nextOffset: number) => {
    if (!selectedTable || isNoSQL) return;
    const safeOffset = Math.max(0, nextOffset);
    setPageOffset(safeOffset);
    const q = `SELECT * FROM ${selectedTable.name} LIMIT ${pageSize} OFFSET ${safeOffset};`;
    setSql(q);
    runQuery(q);
  };

  return (
    <div style={{ display: 'flex', height: '100%', background: 'var(--bg-editor)' }}>
      {/* Left DB Explorer Sidebar */}
      <div style={{ width: 282, borderRight: '1px solid var(--border)', background: 'var(--bg-panel)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Database size={14} color="var(--orange)" /> Database</span>
          <div style={{ display: 'flex', gap: 1 }}>
            <button className="btn btn-ghost btn-sm" data-testid="db-scan-project-btn" title="深度扫描工程配置中的 MySQL / Redis / ES / PG / SQLite (yml / properties / xml / .env / compose)" onClick={autoDiscoverProjectDBs}><Radar size={13} color="var(--cyan)" /></button>
            <button className="btn btn-ghost btn-sm" data-testid="db-new-conn-btn" title="New Connection" onClick={() => openNewConnectionModal('mysql')}><Plus size={13} /></button>
            <button className="btn btn-ghost btn-sm" data-testid="db-import-jetbrains-btn" title="一键导入本机 IntelliJ IDEA / DataGrip / 当前工程 .idea 数据库配置" onClick={importIdeaDS}><Upload size={13} color="var(--green-bright)" /></button>
            <button className="btn btn-ghost btn-sm" title="刷新结构 (Refresh Schema / Keys / Indices)" onClick={() => activeId && loadSchema(activeId)}><RefreshCw size={12.5} /></button>
          </div>
        </div>

        {/* Connection selector */}
        <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span
              title={schemaTree ? 'Connected' : activeId ? 'Connecting...' : 'Disconnected'}
              style={{
                width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
                background: schemaTree ? 'var(--green-bright)' : activeId ? 'var(--orange)' : 'var(--text-muted)',
                boxShadow: schemaTree ? '0 0 7px rgba(94, 194, 110, 0.65)' : undefined,
              }}
            />
            <select className="select" data-testid="db-active-conn-select" style={{ flex: 1, minWidth: 0 }} value={activeId} onChange={(e) => setActiveId(e.target.value)}>
              <option value="">-- Select Connection --</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.driver})</option>
              ))}
            </select>
            {activeId && (
              <button className="btn btn-ghost btn-sm" data-testid="db-edit-conn-btn" title="编辑连接配置 / 补填密码" onClick={() => openEditConnection(activeConn)}>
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
          {activeConn?.source && (
            <div style={{ fontSize: 10, color: 'var(--text-muted)', paddingLeft: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`来源: ${activeConn.source}`}>
              来源: {activeConn.source}
            </div>
          )}
          {activeId && !isES && availableDbs.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, paddingLeft: 12 }}>
              <Layers size={11} color="var(--cyan)" />
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>{isRedis ? 'DB:' : '库:'}</span>
              <select
                className="select mono"
                data-testid="db-schema-switcher"
                style={{ flex: 1, minWidth: 0, height: 22, fontSize: 11 }}
                value={activeConn?.database || (isRedis ? '0' : availableDbs[0] || '')}
                onChange={(e) => handleSwitchDatabase(e.target.value)}
              >
                {availableDbs.map((dbName) => (
                  <option key={dbName} value={dbName}>{isRedis ? `db${dbName}` : dbName}</option>
                ))}
              </select>
            </div>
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
                data-testid="db-table-row"
                data-table-name={t.name}
                style={{ paddingLeft: 4 }}
                onClick={() => inspectTable(t.schema, t.name, t.type)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTableCtxMenu({
                    x: Math.max(8, Math.min(e.clientX, window.innerWidth - 250)),
                    y: Math.max(8, Math.min(e.clientY, window.innerHeight - 320)),
                    schema: t.schema,
                    name: t.name,
                    type: t.type,
                  });
                }}
              >
                <Table2
                  size={13}
                  color={isRedis ? '#ff6477' : isES ? '#38d39f' : t.type === 'VIEW' ? 'var(--accent-text)' : 'var(--cyan)'}
                />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }} title={t.schema ? `${t.schema}.${t.name}` : t.name}>
                  {t.name}
                </span>
                {isRedis && t.type && <span className="pill" style={{ fontSize: 9, padding: '0 4px', opacity: 0.85 }}>{t.type}</span>}
                {!isRedis && (
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '1px 4px' }}
                    title="生成 MyBatis-Plus / MyBatis XML / JPA / Go / Python 代码"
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
              {isES && t.schema && <div style={{ paddingLeft: 22, fontSize: 10, color: 'var(--text-muted)', marginBottom: 2 }}>{t.schema}</div>}
              {columnsMap[t.name]?.map((col: any) => (
                <div
                  key={col.name}
                  title={col.comment ? `${col.name} (${col.type}) — ${col.comment}` : `${col.name} (${col.type})`}
                  style={{ display: 'flex', alignItems: 'center', gap: 5, paddingLeft: 22, height: 20, fontSize: 11, color: 'var(--text-secondary)' }}
                >
                  {col.primaryKey ? <Key size={10} color="var(--yellow)" /> : <Columns size={10} />}
                  <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{col.name}</span>
                  <span style={{ color: 'var(--text-muted)', marginLeft: 'auto', paddingRight: 6, flexShrink: 0, fontSize: 10 }}>{col.type}</span>
                </div>
              ))}
            </div>
          ))}

          {!activeId && (
            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.55 }}>
              <div>纯原生 Go 引擎支持 <b>MySQL (推荐) · Redis · Elasticsearch · PostgreSQL · SQLite</b> — 零外部依赖。</div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => openNewConnectionModal('mysql')}><Plus size={11} /> MySQL</button>
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => openNewConnectionModal('redis')}><Plus size={11} color="#ff6477" /> Redis</button>
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => openNewConnectionModal('elasticsearch')}><Plus size={11} color="#38d39f" /> ES</button>
              </div>
              <button className="btn btn-sm" data-testid="db-empty-import-jetbrains-btn" onClick={importIdeaDS} disabled={busy}>
                <Upload size={12} color="var(--green-bright)" /> 从 IntelliJ / DataGrip 一键导入
              </button>
              <button className="btn btn-sm" onClick={autoDiscoverProjectDBs} disabled={busy}>
                <Radar size={12} color="var(--cyan)" /> 深度扫描工程 yml / properties / xml
              </button>
            </div>
          )}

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

      {/* Right Console + Structure / Result Grid */}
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
                    data-testid="db-toolbar-gen-entity-btn"
                    title={`生成 MyBatis-Plus / MyBatis XML / JPA / Go / Python (${selectedTable.name})`}
                    onClick={() => openEntityGenerator(selectedTable.schema, selectedTable.name, 'java-mybatis-plus')}
                  >
                    <Code2 size={12} color="var(--accent-text)" /> Gen Code
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    data-testid="db-toolbar-insert-btn"
                    title={`可视化表单插入新行到 ${selectedTable.name}`}
                    onClick={() => openVisualRowForm('insert')}
                  >
                    <PlusCircle size={12} color="var(--green-bright)" /> Insert
                  </button>
                </>
              )}
            </div>
          )}

          <div className="toolbar-capsule" style={{ height: 27 }}>
            <button className="btn btn-ghost btn-sm" disabled={!result?.isSelect} onClick={() => doExport('csv')}><Download size={11.5} /> CSV</button>
            <button className="btn btn-ghost btn-sm" disabled={!result?.isSelect} onClick={() => doExport('json')}><Download size={11.5} /> JSON</button>
            <button className="btn btn-ghost btn-sm" disabled={!result?.isSelect} onClick={() => doExport('markdown')}><Download size={11.5} /> MD</button>
            {!isNoSQL && <button className="btn btn-ghost btn-sm" disabled={!result?.isSelect} onClick={() => doExport('sql')}><Download size={11.5} /> SQL</button>}
          </div>

          {onAISqlRequest && (
            <div style={{ display: 'flex', gap: 4, marginLeft: 'auto', alignItems: 'center' }}>
              <input
                className="input"
                style={{ width: 195 }}
                placeholder={isRedis ? 'Ask AI for Redis...' : isES ? 'Ask AI for ES DSL...' : 'Ask AI to write SQL...'}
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

        {/* Multi-Tab SQL Console Bar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '2px 8px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', overflowX: 'auto' }}>
          {consoles.map((c) => (
            <div
              key={c.id}
              onClick={() => setActiveConsoleId(c.id)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 5, fontSize: 11, cursor: 'pointer',
                background: c.id === activeConsoleId ? 'var(--bg-editor)' : 'transparent',
                color: c.id === activeConsoleId ? 'var(--text-primary)' : 'var(--text-secondary)',
                border: c.id === activeConsoleId ? '1px solid var(--border)' : '1px solid transparent',
              }}
            >
              <span>{c.title}</span>
              {consoles.length > 1 && (
                <X size={10} onClick={(e) => { e.stopPropagation(); closeConsoleTab(c.id); }} />
              )}
            </div>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '1px 5px' }} title="新建 SQL 控制台标签页" onClick={addConsoleTab}>
            <Plus size={11} />
          </button>
        </div>

        {/* Monaco Console Editor */}
        <div style={{ height: 158, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column' }}>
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

        {/* Data vs Structure View Switcher + Result Grid Toolbar */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {(result || selectedTable) && (
            <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', fontSize: 11.5, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {selectedTable && !isNoSQL && (
                  <div className="segmented" style={{ height: 24 }}>
                    <button
                      type="button"
                      data-testid="db-view-data-tab"
                      className={`seg-btn ${viewMode === 'data' ? 'active' : ''}`}
                      onClick={() => setViewMode('data')}
                    >
                      数据 (Data)
                    </button>
                    <button
                      type="button"
                      data-testid="db-view-structure-tab"
                      className={`seg-btn ${viewMode === 'structure' ? 'active' : ''}`}
                      onClick={() => {
                        setViewMode('structure');
                        loadTableMeta(selectedTable.schema, selectedTable.name);
                      }}
                    >
                      结构与索引 (Structure)
                    </button>
                  </div>
                )}
                {result && viewMode === 'data' && (
                  <>
                    <span className="pill pill-green">{result.isSelect ? `${displayedRows.length}/${result.rowCount} row(s)` : result.message}</span>
                    <span className="pill mono">{result.durationMs}ms</span>
                    {result.truncated && <span className="pill pill-orange">truncated @ 500</span>}
                  </>
                )}
              </div>

              {viewMode === 'data' && result?.isSelect && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    className="input"
                    style={{ width: 145, height: 22, fontSize: 11, padding: '1px 6px' }}
                    placeholder="Filter rows..."
                    value={rowFilter}
                    onChange={(e) => setRowFilter(e.target.value)}
                  />
                  {selectedTable && !isNoSQL && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                      <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '1px 4px' }} disabled={pageOffset === 0} onClick={() => runPagedTableSelect(pageOffset - pageSize)}>
                        <ChevronLeft size={12} />
                      </button>
                      <span className="mono" style={{ fontSize: 10.5 }}>OFFSET {pageOffset}</span>
                      <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '1px 4px' }} disabled={(result?.rowCount || 0) < pageSize} onClick={() => runPagedTableSelect(pageOffset + pageSize)}>
                        <ChevronRight size={12} />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Structure, Comments, Indexes & Foreign Keys View */}
          {viewMode === 'structure' && selectedTable && (
            <div data-testid="db-structure-view" style={{ flex: 1, overflow: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span className="pill pill-blue">{tableMeta?.engine || activeDriver.toUpperCase()}</span>
                {tableMeta?.collation && <span className="pill mono">{tableMeta.collation}</span>}
                <span className="pill">约 {tableMeta?.approxRows ?? 0} 行</span>
                {(tableMeta?.dataBytes || 0) > 0 && <span className="pill">数据 {fmtBytes(tableMeta!.dataBytes)}</span>}
                {(tableMeta?.indexBytes || 0) > 0 && <span className="pill">索引 {fmtBytes(tableMeta!.indexBytes)}</span>}
                {tableMeta?.comment && <span style={{ color: 'var(--text-secondary)' }}>备注: {tableMeta.comment}</span>}
              </div>

              <div>
                <div style={{ fontWeight: 700, marginBottom: 6, fontSize: 12 }}>字段结构 (Columns · {tableMeta?.columns?.length || 0})</div>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>字段名</th><th>类型</th><th>主键</th><th>可空</th><th>默认值</th><th>Extra</th><th>注释 (Comment)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(tableMeta?.columns || []).map((c) => (
                      <tr key={c.name}>
                        <td className="mono" style={{ fontWeight: c.primaryKey ? 700 : 400 }}>{c.name}</td>
                        <td className="mono" style={{ color: 'var(--cyan)' }}>{c.type}</td>
                        <td>{c.primaryKey ? <Key size={11} color="var(--yellow)" /> : ''}</td>
                        <td>{c.nullable ? 'YES' : 'NO'}</td>
                        <td className="mono">{c.defaultVal || '-'}</td>
                        <td className="mono">{c.extra || '-'}</td>
                        <td style={{ color: 'var(--text-secondary)' }}>{c.comment || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <div style={{ fontWeight: 700, marginBottom: 6, fontSize: 12 }}>索引 (Indexes · {tableMeta?.indexes?.length || 0})</div>
                {tableMeta?.indexes?.length ? (
                  <table className="data-table">
                    <thead><tr><th>索引名</th><th>唯一</th><th>类型</th><th>包含字段</th></tr></thead>
                    <tbody>
                      {tableMeta.indexes.map((ix) => (
                        <tr key={ix.name}>
                          <td className="mono">{ix.name}</td>
                          <td>{ix.primary ? 'PRIMARY' : ix.unique ? 'UNIQUE' : 'NORMAL'}</td>
                          <td className="mono">{ix.type || 'BTREE'}</td>
                          <td className="mono">{ix.columns.join(', ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : <div style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>无显式索引信息。</div>}
              </div>

              {Boolean(tableMeta?.foreignKeys?.length) && (
                <div>
                  <div style={{ fontWeight: 700, marginBottom: 6, fontSize: 12 }}>外键关系 (Foreign Keys · {tableMeta!.foreignKeys.length})</div>
                  <table className="data-table">
                    <thead><tr><th>约束名</th><th>本表字段</th><th>引用表</th><th>引用字段</th></tr></thead>
                    <tbody>
                      {tableMeta!.foreignKeys.map((fk, idx) => (
                        <tr key={`${fk.name}-${idx}`}>
                          <td className="mono">{fk.name}</td>
                          <td className="mono">{fk.column}</td>
                          <td className="mono">{fk.refTable}</td>
                          <td className="mono">{fk.refColumn}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Data Result Grid */}
          {viewMode === 'data' && (
            <div style={{ flex: 1, overflow: 'auto' }}>
              {result?.isSelect && (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 38 }}>#</th>
                      {result.columns.map((c: string, i: number) => (
                        <th key={c} style={{ cursor: 'pointer', userSelect: 'none' }} onClick={() => toggleSort(i)}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            {c}
                            <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: 10 }}>{result.columnTypes?.[i]}</span>
                            {sortState?.colIdx === i && (sortState.dir === 'asc' ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
                          </span>
                        </th>
                      ))}
                      {selectedTable && !isNoSQL && <th style={{ width: 58 }}>操作</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {displayedRows.map((row: any[], rIdx: number) => (
                      <tr key={rIdx}>
                        <td style={{ color: 'var(--text-muted)' }}>{rIdx + 1}</td>
                        {row.map((val: any, cIdx: number) => {
                          const isEd = !isNoSQL && editingCell?.rowIdx === rIdx && editingCell?.colIdx === cIdx;
                          return (
                            <td key={cIdx} onDoubleClick={() => selectedTable && !isNoSQL && setEditingCell({ rowIdx: rIdx, colIdx: cIdx, value: val === null ? '' : String(val) })}>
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
                          <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <button className="btn btn-ghost btn-sm" style={{ padding: 2 }} title="克隆此行 (Clone Row)" onClick={() => openVisualRowForm('clone', row)}>
                              <Copy size={11} color="var(--cyan)" />
                            </button>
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
          )}
        </div>
      </div>

      {/* Table Right-Click Context Menu */}
      {tableCtxMenu && (
        <div
          className="context-menu"
          data-testid="db-table-context-menu"
          style={{ left: tableCtxMenu.x, top: tableCtxMenu.y, minWidth: 225 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); inspectTable(t.schema, t.name, t.type, false); }}>
            浏览前 100 行数据 (Select Top 100)
          </div>
          {!isNoSQL && (
            <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); inspectTable(t.schema, t.name, t.type, true); }}>
              查看结构 / 注释 / 索引 (Structure)
            </div>
          )}
          <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); showDDL(t.schema, t.name); }}>
            查看建表 DDL (SHOW CREATE TABLE)
          </div>
          <div className="ctx-sep" />
          {!isRedis && (
            <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); openEntityGenerator(t.schema, t.name, 'java-mybatis-plus'); }}>
              生成 MyBatis-Plus / XML / JPA 代码...
            </div>
          )}
          {!isNoSQL && (
            <>
              <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); setSql(`SELECT COUNT(*) AS cnt FROM ${t.name};`); }}>
                生成 COUNT(*) 查询模板
              </div>
              <div className="ctx-item" onClick={() => {
                const cols = (columnsMap[tableCtxMenu.name] || []).map((c: any) => c.name);
                const t = tableCtxMenu.name;
                setTableCtxMenu(null);
                setSql(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')});`);
              }}>
                生成 INSERT SQL 模板
              </div>
            </>
          )}
          <div className="ctx-sep" />
          <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(tableCtxMenu.name).catch(() => {}); setNotice(`已复制表名: ${tableCtxMenu.name}`); setTableCtxMenu(null); }}>
            复制表名 ({tableCtxMenu.name})
          </div>
          <div className="ctx-item" onClick={() => {
            const cols = (columnsMap[tableCtxMenu.name] || []).map((c: any) => c.name).join(', ');
            navigator.clipboard?.writeText(cols).catch(() => {});
            setNotice(`已复制全部字段名 (${tableCtxMenu.name})`);
            setTableCtxMenu(null);
          }}>
            复制全部字段名
          </div>
        </div>
      )}

      {/* Project Config Datasource Radar Modal */}
      {scanModal && (
        <div className="modal-backdrop" onClick={() => setScanModal(null)}>
          <div className="modal-box" data-testid="db-scan-modal" style={{ width: 640, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Radar size={14} color="var(--cyan)" /> 工程配置文件数据源扫描结果（{scanModal.items.length}）
              </span>
              <button className="btn btn-ghost btn-sm" onClick={() => setScanModal(null)}>✕</button>
            </div>
            <div style={{ padding: 12, maxHeight: '60vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {scanModal.items.map((it, idx) => (
                <div key={idx} style={{ padding: '9px 11px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="pill pill-blue">{String(it.config?.driver || '').toUpperCase()}</span>
                      <span style={{ fontWeight: 600, fontSize: 12 }}>{it.config?.name}</span>
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                      {it.config?.driver === 'sqlite'
                        ? it.config?.database
                        : `${it.config?.host}:${it.config?.port}/${it.config?.database || '(server)'}${it.config?.username ? ` · user=${it.config.username}` : ''}`}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>来源: {it.source}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    <button className="btn btn-sm" onClick={() => { setScanModal(null); openEditConnection(it.config); }}>编辑</button>
                    <button className="btn btn-primary btn-sm" onClick={() => { if (it.config?.id) setActiveId(it.config.id); setScanModal(null); }}>使用</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Visual Form Insert / Clone Row Modal */}
      {rowFormModal && (
        <div className="modal-backdrop" onClick={() => setRowFormModal(null)}>
          <div className="modal-box" data-testid="db-row-form-modal" style={{ width: 520, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span>{rowFormModal.mode === 'clone' ? '克隆数据行' : '插入新行'} — {rowFormModal.table}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setRowFormModal(null)}>✕</button>
            </div>
            <div style={{ padding: 12, maxHeight: '60vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(columnsMap[rowFormModal.table] || []).map((c: any) => (
                <div key={c.name} style={{ display: 'grid', gridTemplateColumns: '150px 1fr auto', gap: 8, alignItems: 'center' }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: 11.5, fontWeight: c.primaryKey ? 700 : 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {c.primaryKey ? '🔑 ' : ''}{c.name}
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{c.type}{c.comment ? ` · ${c.comment}` : ''}</div>
                  </div>
                  <input
                    className="input mono"
                    disabled={rowFormModal.nulls[c.name]}
                    placeholder={rowFormModal.nulls[c.name] ? 'NULL' : (c.defaultVal ? `默认: ${c.defaultVal}` : '')}
                    value={rowFormModal.values[c.name] ?? ''}
                    onChange={(e) => setRowFormModal((prev) => prev ? { ...prev, values: { ...prev.values, [c.name]: e.target.value } } : prev)}
                  />
                  <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 10.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(rowFormModal.nulls[c.name])}
                      onChange={(e) => setRowFormModal((prev) => prev ? { ...prev, nulls: { ...prev.nulls, [c.name]: e.target.checked } } : prev)}
                    />
                    NULL
                  </label>
                </div>
              ))}
            </div>
            <div style={{ padding: '10px 12px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn btn-sm" onClick={() => setRowFormModal(null)}>取消</button>
              <button className="btn btn-primary btn-sm" data-testid="db-row-form-submit-btn" onClick={submitVisualRowForm}>保存写入</button>
            </div>
          </div>
        </div>
      )}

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
                        padding: '6px 4px', borderRadius: 7,
                        border: `1px solid ${selected ? eng.color : 'var(--border)'}`,
                        background: selected ? 'rgba(59,124,246,0.14)' : 'var(--bg-panel-alt)',
                        color: 'var(--text-primary)', cursor: 'pointer',
                        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                      }}
                    >
                      <span style={{ fontSize: 11.5, fontWeight: selected ? 700 : 500, color: selected ? eng.color : 'var(--text-primary)' }}>{eng.label}</span>
                      <span style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{eng.badge}</span>
                    </button>
                  );
                })}
              </div>

              {/* 1-Click Paste MySQL / YAML / properties / XML / Redis / ES URL Box */}
              <div style={{ padding: '9px 10px', borderRadius: 8, border: '1px solid rgba(59, 124, 246, 0.38)', background: 'rgba(59, 124, 246, 0.08)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600, color: 'var(--accent-text)' }}>⚡ 粘贴连接串 / YAML 配置块一键精准解析</span>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>支持 jdbc:mysql · p6spy · replication · ${'{VAR:default}'} · 多行 YAML</span>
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
                          : '粘贴 jdbc:mysql://... 或整个 spring.datasource YAML 块'
                    }
                    value={pasteUrl}
                    onPaste={(e) => {
                      const clip = e.clipboardData.getData('text');
                      if (clip && clip.includes('\n')) {
                        e.preventDefault();
                        const compact = clip.replace(/\r?\n/g, ' ; ');
                        setPasteUrl(compact);
                        applyParsedUrlClient(clip);
                      }
                    }}
                    onChange={(e) => {
                      setPasteUrl(e.target.value);
                      applyParsedUrlClient(e.target.value);
                    }}
                  />
                  <button type="button" className="btn btn-sm" onClick={() => applyParsedUrlClient(pasteUrl)} disabled={!pasteUrl.trim()}>识别填充</button>
                </div>
                {urlParseMsg && <div style={{ fontSize: 11, color: 'var(--green-bright)' }}>{urlParseMsg}</div>}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>数据库类型 (Database Engine)</span>
                  <select className="select" data-testid="db-driver-select" value={form.driver} onChange={(e) => selectEnginePreset(e.target.value)}>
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
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{form.driver === 'elasticsearch' ? '主机 / 节点地址 (Host 或 https://...)' : '主机 (Host)'}</span>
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
                    {form.driver === 'sqlite' ? 'SQLite 文件路径 (不存在则自动创建)' : form.driver === 'redis' ? 'Redis DB 编号 (0 - 15)' : form.driver === 'elasticsearch' ? '默认索引 (可留空浏览全集群索引)' : '数据库名 (Database / Schema)'}
                  </span>
                  <input
                    className="input mono"
                    data-testid="db-database-input"
                    placeholder={form.driver === 'sqlite' ? `${workspaceRoot || '/tmp'}/app.db` : form.driver === 'redis' ? '0' : form.driver === 'elasticsearch' ? '可留空，或填如 orders / logs-*' : 'mydb (可留空连接实例)'}
                    value={form.database}
                    onChange={(e) => setForm({ ...form, database: e.target.value })}
                  />
                </label>

                {(form.driver === 'redis' || form.driver === 'elasticsearch') && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{form.driver === 'redis' ? 'TLS / SSL 模式' : '协议 / TLS'}</span>
                    <select className="select" value={form.sslMode || 'disable'} onChange={(e) => setForm({ ...form, sslMode: e.target.value })}>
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
                      {form.driver === 'redis' ? 'ACL 用户名 (Redis 6+ 选填)' : form.driver === 'elasticsearch' ? '用户名 (elastic / ApiKey / Bearer，选填)' : '用户名 (Username)'}
                    </span>
                    <input className="input mono" data-testid="db-user-input" placeholder={form.driver === 'elasticsearch' ? '无认证可留空' : form.driver === 'redis' ? '默认可留空' : ''} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{form.driver === 'elasticsearch' ? '密码 / API Key (选填)' : '密码 (Password)'}</span>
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

      {/* Schema-to-Code Entity / MyBatis Generator Modal */}
      {genModal && (
        <div className="modal-backdrop" onClick={() => setGenModal(null)}>
          <div className="modal-box" data-testid="db-gen-modal" style={{ width: 820, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Code2 size={14} color="var(--accent-text)" /> Generate Entity / MyBatis — <span className="pill pill-blue">{genModal.table}</span>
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
              <div className="segmented" style={{ flexWrap: 'wrap' }}>
                {CODE_TARGETS.map((t) => (
                  <button
                    key={t.id}
                    data-testid={`db-gen-target-${t.id}`}
                    className={`seg-btn ${genModal.target === t.id ? 'active' : ''}`}
                    onClick={() => openEntityGenerator(genModal.schema, genModal.table, t.id, genModal.packageName)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {(genModal.target.startsWith('java') || genModal.target === 'mybatis-xml' || genModal.target === 'go-struct') && (
                <input
                  className="input mono"
                  style={{ width: 170, marginLeft: 'auto', padding: '3px 8px' }}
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
