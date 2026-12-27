import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowUp, BarChart3, Bookmark, Check, ChevronDown, ChevronLeft,
  ChevronRight, ChevronUp, Clock, Code2, Columns, Copy, Database, Dice5, Download, Edit3, Eye,
  FileCode, FileSpreadsheet, GitCompare, Key, Layers, LayoutList, PanelRight, Play, Plus, PlusCircle,
  Radar, RefreshCw, RotateCcw, Search, Sparkles, Table2, Trash2, Upload, X,
} from 'lucide-react';
import { api } from '../../api/client';
import { initMonaco, monaco, monacoThemeForApp, updateSQLSchemaCompletions } from '../../editor/monacoSetup';
import { SavedQuery } from '../../types';
import { fmtShortcut } from '../../utils/platform';
import { useDialog } from '../modals/DialogContext';
import { ConnectionFormState, DB_ENGINES, DbConnectionModal } from './db/DbConnectionModal';
import {
  ERDiagramView, ExplainPlanView, RowInspectorDrawer, ServerMonitorModal,
  SqlDumpImportModal, TableDesignerModal,
} from './db/DbProViews';
import {
  ColumnStatsModal, DataImportModal, GlobalDataSearchModal, QueryHistoryDrawer,
  QueryHistoryEntry, SchemaDiffModal,
} from './db/DbExtraModals';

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

function envColor(envTag?: string): string {
  switch ((envTag || '').toLowerCase()) {
    case 'prod': return 'var(--red)';
    case 'stage': return 'var(--orange)';
    case 'test': return 'var(--green-bright)';
    case 'dev': return 'var(--accent-text)';
    default: return '';
  }
}

function emptyConnForm(presetDriver = 'mysql'): ConnectionFormState {
  const spec = DB_ENGINES.find((e) => e.id === presetDriver) || DB_ENGINES[0];
  return {
    id: '',
    name: spec.defaultName,
    driver: spec.id,
    host: '127.0.0.1',
    port: spec.defaultPort,
    database: spec.defaultDb,
    username: spec.defaultUser,
    password: '',
    sslMode: 'disable',
    sslCaPath: '',
    sslCertPath: '',
    sslKeyPath: '',
    timezone: '',
    charset: spec.id === 'mysql' ? 'utf8mb4' : '',
    timeoutSec: 10,
    params: '',
    envTag: '',
    sshEnabled: false,
    sshHost: '',
    sshPort: 22,
    sshUser: '',
    sshKeyPath: '',
    readOnly: false,
  };
}

export const DatabasePanel: React.FC<DatabasePanelProps> = React.memo(({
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
  const [dbObjects, setDbObjects] = useState<{ views: string[]; routines: string[]; triggers: string[] }>({ views: [], routines: [], triggers: [] });
  const [objTab, setObjTab] = useState<'tables' | 'views' | 'routines' | 'triggers'>('tables');
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [tableFilter, setTableFilter] = useState('');
  const [selectedTable, setSelectedTable] = useState<{ schema: string; name: string; type?: string } | null>(null);
  const [columnsMap, setColumnsMap] = useState<Record<string, any[]>>({});
  const [viewMode, setViewMode] = useState<'data' | 'structure' | 'er' | 'explain'>('data');
  const [tableMeta, setTableMeta] = useState<TableMeta | null>(null);
  const [erDiagram, setErDiagram] = useState<any>(null);
  const [explainReport, setExplainReport] = useState<any>(null);
  const [tableCtxMenu, setTableCtxMenu] = useState<{ x: number; y: number; schema: string; name: string; type?: string } | null>(null);
  const [cellCtxMenu, setCellCtxMenu] = useState<{ x: number; y: number; rowIdx: number; colIdx: number } | null>(null);
  const [colCtxMenu, setColCtxMenu] = useState<{ x: number; y: number; schema: string; table: string; col: any } | null>(null);
  const [consoleTabCtxMenu, setConsoleTabCtxMenu] = useState<{ x: number; y: number; tab: ConsoleTab } | null>(null);

  // Manual Transaction state
  const [manualTx, setManualTx] = useState(false);
  const [inTx, setInTx] = useState(false);

  // Multi-tab SQL Consoles
  const [consoles, setConsoles] = useState<ConsoleTab[]>([{ id: 'c-1', title: 'Console 1', sql: 'SELECT 1 AS ok;' }]);
  const [activeConsoleId, setActiveConsoleId] = useState('c-1');
  const activeConsole = consoles.find((c) => c.id === activeConsoleId) || consoles[0];
  const activeConsoleIdRef = useRef(activeConsoleId);
  activeConsoleIdRef.current = activeConsoleId;
  const sql = activeConsole?.sql ?? 'SELECT 1 AS ok;';
  const setSql = (val: string) => {
    const targetId = activeConsoleIdRef.current;
    setConsoles((prev) => prev.map((c) => (c.id === targetId ? { ...c, sql: val } : c)));
  };

  // Query Results (supports multi-statement result tabs + Execution Log)
  const [result, setResult] = useState<any>(null);
  const [activeResultTab, setActiveResultTab] = useState<number | 'log'>(0);
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);
  const [showInspector, setShowInspector] = useState(false);
  const [whereClause, setWhereClause] = useState('');
  const [rowFilter, setRowFilter] = useState('');
  const [sortState, setSortState] = useState<{ colIdx: number; dir: 'asc' | 'desc' } | null>(null);
  const [pageOffset, setPageOffset] = useState(0);
  const [pageSize, setPageSize] = useState(100);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyEntries, setHistoryEntries] = useState<QueryHistoryEntry[]>([]);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);

  // Pro Workbench Layout & Data Grid UX
  const [sidebarWidth, setSidebarWidth] = useState(276);
  const [sqlHeight, setSqlHeight] = useState(152);
  const [consoleCollapsed, setConsoleCollapsed] = useState(false);
  const [selectedRowSet, setSelectedRowSet] = useState<Set<number>>(new Set());
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(new Set());
  const [showColPicker, setShowColPicker] = useState(false);
  const [transposeView, setTransposeView] = useState(false);

  // Modals & Drawers
  const [ddlModal, setDdlModal] = useState<{ title: string; ddl: string } | null>(null);
  const [exportModal, setExportModal] = useState<{ title: string; content: string; format?: string } | null>(null);
  const [scanModal, setScanModal] = useState<{ items: Array<{ source: string; config: any }> } | null>(null);
  const [showDesigner, setShowDesigner] = useState<{ mode: 'create' | 'alter'; table?: string } | null>(null);
  const [showMonitor, setShowMonitor] = useState(false);
  const [showDump, setShowDump] = useState(false);
  const [importDataModal, setImportDataModal] = useState<{ schema: string; table: string } | null>(null);
  const [schemaDiffModal, setSchemaDiffModal] = useState<{ table?: string } | null>(null);
  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [colStatsTarget, setColStatsTarget] = useState<{ schema: string; table: string; column: string } | null>(null);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showCreateIndex, setShowCreateIndex] = useState(false);
  const [newIndexForm, setNewIndexForm] = useState<{ name: string; columns: string[]; unique: boolean }>({ name: '', columns: [], unique: false });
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
  const [connInitialForm, setConnInitialForm] = useState<ConnectionFormState>(emptyConnForm('mysql'));

  useEffect(() => {
    const onGlobalClose = (ev: Event) => {
      const src = (ev as CustomEvent)?.detail?.source;
      if (src !== 'db') {
        setTableCtxMenu(null);
        setCellCtxMenu(null);
        setColCtxMenu(null);
        setConsoleTabCtxMenu(null);
        setShowColPicker(false);
      }
    };
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => window.removeEventListener('mb:close-menus', onGlobalClose);
  }, []);

  useEffect(() => {
    if (!tableCtxMenu && !cellCtxMenu && !colCtxMenu && !consoleTabCtxMenu && !showColPicker) return;
    window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'db' } }));
    const close = () => {
      setTableCtxMenu(null);
      setCellCtxMenu(null);
      setColCtxMenu(null);
      setConsoleTabCtxMenu(null);
      setShowColPicker(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [tableCtxMenu, cellCtxMenu, colCtxMenu, consoleTabCtxMenu, showColPicker]);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editingCell) { setEditingCell(null); return; }
      if (showAdd) { setShowAdd(false); return; }
      if (showDesigner) { setShowDesigner(null); return; }
      if (showMonitor) { setShowMonitor(false); return; }
      if (showDump) { setShowDump(false); return; }
      if (importDataModal) { setImportDataModal(null); return; }
      if (schemaDiffModal) { setSchemaDiffModal(null); return; }
      if (showGlobalSearch) { setShowGlobalSearch(false); return; }
      if (colStatsTarget) { setColStatsTarget(null); return; }
      if (showHistoryDrawer) { setShowHistoryDrawer(false); return; }
      if (scanModal) { setScanModal(null); return; }
      if (rowFormModal) { setRowFormModal(null); return; }
      if (genModal) { setGenModal(null); return; }
      if (ddlModal || exportModal) { setDdlModal(null); setExportModal(null); return; }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [editingCell, showAdd, showDesigner, showMonitor, showDump, importDataModal, schemaDiffModal, showGlobalSearch, colStatsTarget, showHistoryDrawer, scanModal, rowFormModal, genModal, ddlModal, exportModal]);

  const openNewConnectionModal = (presetDriver = 'mysql') => {
    setConnInitialForm(emptyConnForm(presetDriver));
    setShowAdd(true);
  };

  const openEditConnection = (cur: any) => {
    if (!cur) return;
    const spec = DB_ENGINES.find((e) => e.id === cur.driver) || DB_ENGINES[0];
    setConnInitialForm({
      id: cur.id || '',
      name: cur.name || '',
      driver: cur.driver || 'mysql',
      host: cur.host || '127.0.0.1',
      port: cur.port || spec.defaultPort,
      database: cur.database || '',
      username: cur.username || '',
      password: cur.password || '',
      sslMode: cur.sslMode || 'disable',
      sslCaPath: cur.sslCaPath || '',
      sslCertPath: cur.sslCertPath || '',
      sslKeyPath: cur.sslKeyPath || '',
      timezone: cur.timezone || '',
      charset: cur.charset || '',
      timeoutSec: cur.timeoutSec || 10,
      params: cur.params || '',
      envTag: cur.envTag || '',
      sshEnabled: Boolean(cur.sshEnabled),
      sshHost: cur.sshHost || '',
      sshPort: cur.sshPort || 22,
      sshUser: cur.sshUser || '',
      sshKeyPath: cur.sshKeyPath || '',
      readOnly: Boolean(cur.readOnly),
    });
    setShowAdd(true);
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
    const hostEl = sqlHostRef.current as any;
    hostEl.__setSql = (val: string) => {
      ed.setValue(val);
    };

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
      delete hostEl.__setSql;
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

  const activeConn = connections.find((c) => c.id === activeId);
  const activeDriver = (activeConn?.driver || schemaTree?.driver || 'mysql').toLowerCase();
  const isRedis = activeDriver === 'redis';
  const isES = activeDriver === 'elasticsearch';
  const isNoSQL = isRedis || isES;

  const loadDatabasesList = async (id: string) => {
    try {
      const dbs = await api<string[]>(`/api/db/databases?id=${encodeURIComponent(id)}`);
      setAvailableDbs(dbs || []);
    } catch {
      setAvailableDbs([]);
    }
  };

  const loadObjectsList = async (id: string, drv: string) => {
    if (drv === 'redis' || drv === 'elasticsearch') {
      setDbObjects({ views: [], routines: [], triggers: [] });
      return;
    }
    try {
      const rep = await api<{ views: string[]; routines: string[]; triggers: string[] }>(`/api/db/objects?id=${encodeURIComponent(id)}`);
      setDbObjects({
        views: rep?.views || [],
        routines: rep?.routines || [],
        triggers: rep?.triggers || [],
      });
    } catch {
      setDbObjects({ views: [], routines: [], triggers: [] });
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
      loadObjectsList(id, (conn?.driver || tree?.driver || '').toLowerCase());
      api<{ inTransaction: boolean }>(`/api/db/tx?id=${encodeURIComponent(id)}`)
        .then((t) => setInTx(Boolean(t?.inTransaction)))
        .catch(() => {});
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

  const toggleTableColumns = async (schema: string, name: string) => {
    const next = !expandedTables[name];
    setExpandedTables((prev) => ({ ...prev, [name]: next }));
    if (next && !columnsMap[name]?.length && activeId) {
      try {
        const cols = await api<any[]>(`/api/db/columns?id=${encodeURIComponent(activeId)}&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(name)}`);
        if (cols) setColumnsMap((prev) => ({ ...prev, [name]: cols }));
      } catch {}
    }
  };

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
      setExpandedTables({});
      setObjTab('tables');
      setViewMode('data');
      setWhereClause('');
      setSelectedRowIdx(null);
      loadSchema(activeId);
    } else {
      setAvailableDbs([]);
      setDbObjects({ views: [], routines: [], triggers: [] });
      setInTx(false);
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
      setNotice(`已切换至 ${nextDb}`);
    } catch (e: any) {
      setError(`切换数据库失败: ${e.message}`);
    }
  };

  const handleTxAction = async (action: 'begin' | 'commit' | 'rollback') => {
    if (!activeId) return;
    try {
      const r = await api<{ inTransaction: boolean }>('/api/db/tx', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, action }),
      });
      setInTx(Boolean(r?.inTransaction));
      setNotice(action === 'begin' ? '已开启手动事务' : action === 'commit' ? '事务已提交' : '事务已回滚');
      if (action === 'rollback' && selectedTable && !isNoSQL) {
        await runQuery(buildTableSelect(selectedTable.name, whereClause, pageOffset));
      }
    } catch (e: any) {
      setError(`事务操作失败: ${e.message}`);
    }
  };

  const toggleManualTxMode = async () => {
    if (!activeId || isNoSQL) return;
    if (!manualTx) {
      setManualTx(true);
      await handleTxAction('begin');
    } else {
      if (inTx) {
        const ok = await showConfirm({
          title: '切回自动提交',
          message: '当前存在未提交事务，切回前将回滚未提交变更，是否继续？',
          confirmText: '回滚并切换',
          danger: true,
        });
        if (!ok) return;
        await handleTxAction('rollback');
      }
      setManualTx(false);
    }
  };

  const runQuery = async (customSQL?: string) => {
    const queryStr = customSQL !== undefined ? customSQL : (sqlEdRef.current ? sqlEdRef.current.getValue() : sql);
    if (!activeId || !queryStr.trim()) {
      if (!activeId) setError('请先选择或创建数据库连接');
      return;
    }
    setError('');
    setNotice('');
    try {
      const safety = await api<{ dangerous: boolean; reason?: string }>('/api/db/check-safety', {
        method: 'POST',
        body: JSON.stringify({ query: queryStr, connectionId: activeId, envTag: activeConn?.envTag || '' }),
      });
      if (safety?.dangerous) {
        const ok = await showConfirm({
          title: '安全确认',
          message: `${safety.reason}\n\n${queryStr.slice(0, 260)}`,
          confirmText: '确认执行',
          danger: true,
        });
        if (!ok) return;
      }
    } catch {}

    setBusy(true);
    try {
      if (manualTx && !isNoSQL && !inTx) {
        await api('/api/db/tx', { method: 'POST', body: JSON.stringify({ connectionId: activeId, action: 'begin' }) });
        setInTx(true);
      }
      const res = await api<any>('/api/db/query', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, query: queryStr, maxRows: 500 }),
      });
      setResult(res);
      setInTx(Boolean(res?.inTransaction));
      if (res?.results?.length > 1) {
        const firstSelect = res.results.findIndex((r: any) => r.isSelect);
        setActiveResultTab(firstSelect >= 0 ? firstSelect : 0);
      } else {
        setActiveResultTab(0);
      }
      setSortState(null);
      setSelectedRowIdx(null);
      setSelectedRowSet(new Set());
      setViewMode('data');
      const trimmedQ = queryStr.trim();
      setHistory((prev) => [trimmedQ, ...prev.filter((h) => h !== trimmedQ)].slice(0, 20));
      setHistoryEntries((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          sql: trimmedQ,
          at: new Date().toLocaleTimeString(),
          durationMs: res?.durationMs,
          rowCount: res?.rowCount,
        },
        ...prev,
      ].slice(0, 80));
    } catch (e: any) {
      setError(e.message);
      setHistoryEntries((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          sql: queryStr.trim(),
          at: new Date().toLocaleTimeString(),
          error: e.message,
        },
        ...prev,
      ].slice(0, 80));
    } finally {
      setBusy(false);
    }
  };
  runQueryRef.current = runQuery;

  const runCurrentStatementAtCursor = () => {
    const ed = sqlEdRef.current;
    if (!ed) return runQuery();
    const sel = ed.getSelection();
    const model = ed.getModel();
    if (sel && model && !sel.isEmpty()) {
      return runQuery(model.getValueInRange(sel));
    }
    const text = ed.getValue();
    const pos = ed.getPosition();
    if (!model || !pos) return runQuery(text);
    const offset = model.getOffsetAt(pos);
    const before = text.lastIndexOf(';', Math.max(0, offset - 1));
    const after = text.indexOf(';', offset);
    const stmt = text.slice(before >= 0 ? before + 1 : 0, after >= 0 ? after : text.length).trim();
    return runQuery(stmt || text);
  };

  const buildTableSelect = (tableName: string, where = '', offset = 0, limitOverride?: number) => {
    const w = where.trim() ? ` WHERE ${where.trim()}` : '';
    return `SELECT * FROM ${tableName}${w} LIMIT ${limitOverride ?? pageSize} OFFSET ${offset};`;
  };

  useEffect(() => {
    if (pendingSql?.sql) {
      setSql(pendingSql.sql);
      if (activeId) {
        runQuery(pendingSql.sql);
      } else {
        setNotice('已载入 SQL，请先选择数据库连接');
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
        setNotice(`已识别 ${found.length} 个工程数据源`);
      } else {
        setNotice('未在工程配置中检测到数据库连接');
      }
    } catch (e: any) {
      setError(`扫描失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const openExplainView = async () => {
    if (!activeId || !sql.trim() || isNoSQL) return;
    setBusy(true);
    setError('');
    try {
      const rep = await api<any>('/api/db/explain', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, query: sql }),
      });
      setExplainReport(rep);
      setViewMode('explain');
    } catch (e: any) {
      setError(`EXPLAIN 失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const openERDiagramView = async () => {
    if (!activeId || isNoSQL) return;
    setBusy(true);
    setError('');
    try {
      const diag = await api<any>(`/api/db/er-diagram?id=${encodeURIComponent(activeId)}`);
      setErDiagram(diag);
      setViewMode('er');
    } catch (e: any) {
      setError(`ER 图加载失败: ${e.message}`);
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
      setError(`代码生成失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const inspectTable = async (schema: string, name: string, type = '', openStructure = false) => {
    setSelectedTable({ schema, name, type });
    setPageOffset(0);
    setWhereClause('');
    await loadTableMeta(schema, name);
    if (openStructure) {
      setViewMode('structure');
      return;
    }
    let q = buildTableSelect(name, '', 0);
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
      const titlePrefix = isRedis ? 'Redis Key' : isES ? 'ES Mapping' : 'DDL';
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
      setExportModal({ title: `Export (${format.toUpperCase()})`, content: r.content, format });
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleGenerateMock = async () => {
    if (!activeId || !selectedTable || isNoSQL) return;
    const raw = await showPrompt({
      title: '生成测试数据',
      message: `向表 ${selectedTable.name} 插入模拟记录数量（1-500）：`,
      defaultValue: '10',
      confirmText: '生成写入',
    });
    const count = Math.max(1, Math.min(500, Number(raw) || 0));
    if (!raw || !count) return;
    setBusy(true);
    try {
      const r = await api<{ inserted: number }>('/api/db/generate-mock', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, schema: selectedTable.schema, table: selectedTable.name, count }),
      });
      setNotice(`已生成 ${r.inserted} 条测试数据`);
      await runQuery(buildTableSelect(selectedTable.name, whereClause, pageOffset));
    } catch (e: any) {
      setError(`生成失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const openVisualRowForm = (mode: 'insert' | 'clone', row?: any[]) => {
    if (!selectedTable) return;
    const cols = columnsMap[selectedTable.name] || [];
    const values: Record<string, string> = {};
    const nulls: Record<string, boolean> = {};
    const curCols = activeResultObj?.columns || [];
    cols.forEach((c: any) => {
      if (mode === 'clone' && row && curCols.length) {
        const idx = curCols.indexOf(c.name);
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
      setNotice(`已插入新行至 ${rowFormModal.table}`);
      await runQuery(buildTableSelect(rowFormModal.table, whereClause, pageOffset));
    } catch (e: any) {
      setError(`插入失败: ${e.message}`);
    }
  };

  const buildRowKeys = (row: any[]) => {
    if (!selectedTable || !activeResultObj) return {};
    const cols = columnsMap[selectedTable.name] || [];
    const pkCols = cols.filter((c) => c.primaryKey).map((c) => c.name);
    const keys: Record<string, any> = {};
    if (pkCols.length > 0) {
      pkCols.forEach((pk) => {
        const idx = activeResultObj.columns.indexOf(pk);
        if (idx >= 0) keys[pk] = row[idx];
      });
    } else {
      activeResultObj.columns.forEach((c: string, i: number) => { keys[c] = row[i]; });
    }
    return keys;
  };

  const updateCellValue = async (rowIdx: number, colIdx: number, nextVal: any) => {
    if (!selectedTable || !activeResultObj || isNoSQL) return;
    const row = displayedRows[rowIdx];
    if (!row) return;
    const colName = activeResultObj.columns[colIdx];
    try {
      await api('/api/db/row-edit', {
        method: 'POST',
        body: JSON.stringify({
          connectionId: activeId,
          schema: selectedTable.schema,
          table: selectedTable.name,
          op: 'update',
          keys: buildRowKeys(row),
          values: { [colName]: nextVal },
        }),
      });
      setEditingCell(null);
      await runQuery(sql);
    } catch (e: any) {
      setError(`更新失败: ${e.message}`);
    }
  };

  const deleteRowConfirmed = async (row: any[]) => {
    if (!selectedTable || !activeResultObj) return;
    const ok = await showConfirm({
      title: '删除数据行',
      message: '确定删除该行记录吗？',
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/db/row-edit', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, schema: selectedTable.schema, table: selectedTable.name, op: 'delete', keys: buildRowKeys(row) }),
      });
      await runQuery(sql);
    } catch (e: any) {
      setError(`删除失败: ${e.message}`);
    }
  };

  const handleSaveQuerySnippet = async () => {
    if (!sql.trim()) return;
    const name = await showPrompt({
      title: '保存查询书签',
      message: '书签名称：',
      defaultValue: selectedTable ? `Query ${selectedTable.name}` : 'My Query',
    });
    if (!name?.trim()) return;
    try {
      const list = await api<SavedQuery[]>('/api/db/saved-queries', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), connectionId: activeId, sql: sql.trim() }),
      });
      setSavedQueries(list || []);
      setNotice(`已保存书签「${name.trim()}」`);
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
      setError(`AI 生成失败: ${e.message}`);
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
        discovered: number; imported: number; updated: number;
        sources: string[]; secretHintCount: number; connections: any[];
      }>('/api/db/import-jetbrains', { method: 'POST' });
      const list = res?.connections || [];
      setConnections(list);
      if (!activeId && list.length > 0) setActiveId(list[0].id);
      if ((res?.discovered || 0) > 0 || (res?.imported || 0) > 0) {
        setNotice(`已同步 ${res.discovered} 个 JetBrains 数据源（新增 ${res.imported} · 更新 ${res.updated}）`);
      } else {
        setNotice('未检测到 dataSources.xml');
      }
    } catch (e: any) {
      setError(`导入失败: ${e.message}`);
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

  const multiResults: any[] = result?.results?.length > 1 ? result.results : [];
  const activeResultObj = multiResults.length > 0
    ? (typeof activeResultTab === 'number' ? multiResults[activeResultTab] || result : null)
    : result;

  const visibleTables = (schemaTree?.tables || []).filter((t: any) =>
    t.type !== 'VIEW' && (!tableFilter.trim() || t.name.toLowerCase().includes(tableFilter.trim().toLowerCase()))
  );
  const visibleViews = (dbObjects.views.length > 0
    ? dbObjects.views
    : (schemaTree?.tables || []).filter((t: any) => t.type === 'VIEW').map((t: any) => t.name)
  ).filter((n: string) => !tableFilter.trim() || n.toLowerCase().includes(tableFilter.trim().toLowerCase()));
  const visibleRoutines = dbObjects.routines.filter((n) => !tableFilter.trim() || n.toLowerCase().includes(tableFilter.trim().toLowerCase()));
  const visibleTriggers = dbObjects.triggers.filter((n) => !tableFilter.trim() || n.toLowerCase().includes(tableFilter.trim().toLowerCase()));

  const displayedRows = useMemo(() => {
    let rows: any[][] = activeResultObj?.rows || [];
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
  }, [activeResultObj?.rows, rowFilter, sortState]);

  const toggleSort = (colIdx: number) => {
    setSortState((prev) => {
      if (!prev || prev.colIdx !== colIdx) return { colIdx, dir: 'asc' };
      if (prev.dir === 'asc') return { colIdx, dir: 'desc' };
      return null;
    });
  };

  const runPagedTableSelect = (nextOffset: number, nextWhere = whereClause, nextLimit = pageSize) => {
    if (!selectedTable || isNoSQL) return;
    const safeOffset = Math.max(0, nextOffset);
    setPageOffset(safeOffset);
    const q = buildTableSelect(selectedTable.name, nextWhere, safeOffset, nextLimit);
    setSql(q);
    runQuery(q);
  };

  const copyRowJSON = (row: any[]) => {
    const obj: Record<string, any> = {};
    (activeResultObj?.columns || []).forEach((c: string, i: number) => { obj[c] = row[i]; });
    navigator.clipboard?.writeText(JSON.stringify(obj, null, 2)).catch(() => {});
    setNotice('已复制 JSON');
  };

  const formatSqlLiteral = (v: any) => {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    return `'${String(v).replace(/'/g, "''")}'`;
  };

  const copyRowInsert = (row: any[]) => {
    const cols: string[] = activeResultObj?.columns || [];
    const tbl = selectedTable?.name || 'table_name';
    const vals = cols.map((_, i) => formatSqlLiteral(row[i]));
    navigator.clipboard?.writeText(`INSERT INTO ${tbl} (${cols.join(', ')}) VALUES (${vals.join(', ')});`).catch(() => {});
    setNotice('已复制 INSERT SQL');
  };

  const execTableOp = async (payload: Record<string, any>, reloadTable?: string) => {
    setBusy(true);
    setError('');
    try {
      const res = await api<{ ok: boolean; sql: string; message: string }>('/api/db/table-ops', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, ...payload }),
      });
      setNotice(res.message || 'DDL 操作已执行');
      await loadSchema(activeId);
      if (reloadTable && selectedTable) {
        await loadTableMeta(selectedTable.schema, reloadTable);
      }
      return res;
    } catch (e: any) {
      setError(`操作失败: ${e.message}`);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleRenameTable = async (schema: string, name: string) => {
    const newName = await showPrompt({
      title: `重命名表 · ${name}`,
      message: '请输入新表名：',
      defaultValue: name,
      confirmText: '执行重命名',
    });
    if (!newName?.trim() || newName.trim() === name) return;
    const res = await execTableOp({ op: 'rename', schema, table: name, newName: newName.trim() });
    if (res && selectedTable?.name === name) {
      setSelectedTable({ ...selectedTable, name: newName.trim() });
    }
  };

  const handleDuplicateTable = async (schema: string, name: string, withData: boolean) => {
    const newName = await showPrompt({
      title: withData ? `复制表（含数据）· ${name}` : `复制表结构 · ${name}`,
      message: '请输入目标新表名：',
      defaultValue: `${name}_copy`,
      confirmText: '执行复制',
    });
    if (!newName?.trim()) return;
    await execTableOp({ op: 'duplicate', schema, table: name, newName: newName.trim(), withData });
  };

  const handleTruncateTable = async (schema: string, name: string) => {
    const ok = await showConfirm({
      title: `清空表数据 (TRUNCATE) · ${name}`,
      message: `确定清空表 ${name} 的全部数据吗？此操作不可逆！`,
      confirmText: '确认清空',
      danger: true,
    });
    if (!ok) return;
    const res = await execTableOp({ op: 'truncate', schema, table: name });
    if (res && selectedTable?.name === name) {
      await runQuery(buildTableSelect(name, '', 0));
    }
  };

  const handleDropTable = async (schema: string, name: string) => {
    const ok = await showConfirm({
      title: `删除数据表 (DROP TABLE) · ${name}`,
      message: `确定永久删除数据表 ${name} 及其全部数据与索引吗？`,
      confirmText: '永久删除',
      danger: true,
    });
    if (!ok) return;
    const res = await execTableOp({ op: 'drop', schema, table: name });
    if (res && selectedTable?.name === name) {
      setSelectedTable(null);
      setResult(null);
      setTableMeta(null);
    }
  };

  const handleCreateDatabase = async () => {
    const dbName = await showPrompt({
      title: '新建数据库 (CREATE DATABASE)',
      message: '请输入新数据库名称：',
      defaultValue: '',
      confirmText: '创建数据库',
    });
    if (!dbName?.trim()) return;
    const res = await execTableOp({ op: 'create-database', databaseName: dbName.trim(), charset: activeDriver === 'mysql' ? 'utf8mb4' : '' });
    if (res && activeId) {
      loadDatabasesList(activeId);
    }
  };

  const ensureColumnsForTable = async (schema: string, tableName: string): Promise<string[]> => {
    const cached = columnsMap[tableName];
    if (cached && cached.length > 0) return cached.map((c: any) => c.name);
    if (!activeId) return [];
    try {
      const cols = await api<any[]>(`/api/db/columns?id=${encodeURIComponent(activeId)}&schema=${encodeURIComponent(schema || '')}&table=${encodeURIComponent(tableName)}`);
      if (Array.isArray(cols) && cols.length > 0) {
        setColumnsMap((prev) => ({ ...prev, [tableName]: cols }));
        return cols.map((c: any) => c.name);
      }
    } catch {}
    return [];
  };

  const handleCreateIndex = async () => {
    if (!selectedTable || !newIndexForm.name.trim() || newIndexForm.columns.length === 0) return;
    const res = await execTableOp(
      {
        op: 'create-index',
        schema: selectedTable.schema,
        table: selectedTable.name,
        indexName: newIndexForm.name.trim(),
        columns: newIndexForm.columns,
        unique: newIndexForm.unique,
      },
      selectedTable.name,
    );
    if (res) {
      setShowCreateIndex(false);
      setNewIndexForm({ name: '', columns: [], unique: false });
    }
  };

  const handleDropIndex = async (indexName: string) => {
    if (!selectedTable) return;
    const ok = await showConfirm({
      title: `删除索引 · ${indexName}`,
      message: `确定删除表 ${selectedTable.name} 的索引 ${indexName} 吗？`,
      confirmText: '删除索引',
      danger: true,
    });
    if (!ok) return;
    await execTableOp(
      { op: 'drop-index', schema: selectedTable.schema, table: selectedTable.name, indexName },
      selectedTable.name,
    );
  };

  const toggleSelectRow = (rIdx: number) => {
    setSelectedRowSet((prev) => {
      const next = new Set(prev);
      if (next.has(rIdx)) next.delete(rIdx);
      else next.add(rIdx);
      return next;
    });
  };

  const toggleSelectAllRows = () => {
    if (selectedRowSet.size >= displayedRows.length && displayedRows.length > 0) {
      setSelectedRowSet(new Set());
    } else {
      setSelectedRowSet(new Set(displayedRows.map((_, i) => i)));
    }
  };

  const getSelectedRowsList = () => Array.from(selectedRowSet).sort((a, b) => a - b).map((i) => displayedRows[i]).filter(Boolean);

  const copyColumnInClause = (colIdx: number, rowsToUse?: any[][]) => {
    const cols: string[] = activeResultObj?.columns || [];
    const colName = cols[colIdx];
    const source = rowsToUse && rowsToUse.length > 0 ? rowsToUse : displayedRows;
    const uniqVals = Array.from(new Set(source.map((r) => formatSqlLiteral(r[colIdx]))));
    const text = `${colName} IN (${uniqVals.join(', ')})`;
    navigator.clipboard?.writeText(text).catch(() => {});
    setNotice(`已复制 ${colName} IN (${uniqVals.length} 项)`);
    return text;
  };

  const copySelectedAsInsert = () => {
    const cols: string[] = activeResultObj?.columns || [];
    const tbl = selectedTable?.name || 'table_name';
    const lines = getSelectedRowsList().map((row) => `INSERT INTO ${tbl} (${cols.join(', ')}) VALUES (${cols.map((_, i) => formatSqlLiteral(row[i])).join(', ')});`);
    navigator.clipboard?.writeText(lines.join('\n')).catch(() => {});
    setNotice(`已复制 ${lines.length} 条 INSERT SQL`);
  };

  const copySelectedAsJson = () => {
    const cols: string[] = activeResultObj?.columns || [];
    const arr = getSelectedRowsList().map((row) => {
      const o: Record<string, any> = {};
      cols.forEach((c, i) => { o[c] = row[i]; });
      return o;
    });
    navigator.clipboard?.writeText(JSON.stringify(arr, null, 2)).catch(() => {});
    setNotice(`已复制 ${arr.length} 行 JSON`);
  };

  const copySelectedAsCsv = () => {
    const cols: string[] = activeResultObj?.columns || [];
    const esc = (v: any) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [cols.map(esc).join(','), ...getSelectedRowsList().map((r) => r.map(esc).join(','))];
    navigator.clipboard?.writeText(lines.join('\n')).catch(() => {});
    setNotice(`已复制 ${lines.length - 1} 行 CSV`);
  };

  const handleBatchDeleteSelected = async () => {
    if (!selectedTable || !activeResultObj || selectedRowSet.size === 0) return;
    const rowsToDelete = getSelectedRowsList();
    const ok = await showConfirm({
      title: `批量删除 ${rowsToDelete.length} 行`,
      message: `确定从表 ${selectedTable.name} 中永久删除所选的 ${rowsToDelete.length} 条记录吗？`,
      confirmText: `删除 ${rowsToDelete.length} 行`,
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const operations = rowsToDelete.map((row) => ({
        connectionId: activeId,
        schema: selectedTable.schema,
        table: selectedTable.name,
        op: 'delete',
        keys: buildRowKeys(row),
      }));
      const res = await api<{ ok: boolean; affected: number }>('/api/db/batch-edit', {
        method: 'POST',
        body: JSON.stringify({ connectionId: activeId, operations }),
      });
      setSelectedRowSet(new Set());
      setNotice(`已批量删除 ${res.affected ?? rowsToDelete.length} 行`);
      await runQuery(sql);
    } catch (e: any) {
      setError(`批量删除失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const downloadExportFile = () => {
    if (!exportModal) return;
    const ext = exportModal.format === 'markdown' ? 'md' : (exportModal.format || 'txt');
    const blob = new Blob([exportModal.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedTable?.name || 'query-result'}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(`已下载 ${a.download}`);
  };

  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => setSidebarWidth(Math.max(210, Math.min(460, startW + (ev.clientX - startX))));
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startSqlResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = sqlHeight;
    const onMove = (ev: MouseEvent) => setSqlHeight(Math.max(72, Math.min(460, startH + (ev.clientY - startY))));
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const visibleColIndices: number[] = useMemo(() => {
    const cols: string[] = activeResultObj?.columns || [];
    return cols.map((_, idx) => idx).filter((idx) => !hiddenCols.has(cols[idx]));
  }, [activeResultObj?.columns, hiddenCols]);

  const curEnvCol = envColor(activeConn?.envTag);

  return (
    <div style={{ display: 'flex', height: '100%', background: 'var(--bg-editor)' }}>
      {/* Left DB Explorer Sidebar (Resizable) */}
      <div style={{ width: sidebarWidth, background: 'var(--bg-panel)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Database size={13.5} color="var(--orange)" /> Database
          </span>
          <div style={{ display: 'flex', gap: 1 }}>
            <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} data-testid="db-scan-project-btn" title="扫描工程配置数据源" onClick={autoDiscoverProjectDBs}><Radar size={12.5} color="var(--cyan)" /></button>
            <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} data-testid="db-new-conn-btn" title="新建连接" onClick={() => openNewConnectionModal('mysql')}><Plus size={13} /></button>
            {activeId && !isNoSQL && (
              <>
                <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} data-testid="db-new-table-btn" title="新建数据表" onClick={() => setShowDesigner({ mode: 'create' })}><PlusCircle size={12.5} color="var(--green-bright)" /></button>
                <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} data-testid="db-server-monitor-btn" title="服务监控 (ProcessList / Variables)" onClick={() => setShowMonitor(true)}><Activity size={12.5} color="var(--accent-text)" /></button>
                <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} data-testid="db-dump-btn" title="SQL 导出 / 脚本导入" onClick={() => setShowDump(true)}><Download size={12.5} /></button>
              </>
            )}
            <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} data-testid="db-import-jetbrains-btn" title="导入 IntelliJ / DataGrip 数据源" onClick={importIdeaDS}><Upload size={12.5} color="var(--green-bright)" /></button>
            <button className="btn btn-ghost btn-sm" data-testid="db-refresh-btn" style={{ padding: '0 4px' }} title="刷新" onClick={() => { loadConnections(); if (activeId) loadSchema(activeId); }}><RefreshCw size={12} /></button>
          </div>
        </div>

        {/* Connection + Schema Switcher */}
        <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span
              title={activeConn?.envTag ? `环境: ${activeConn.envTag.toUpperCase()}` : schemaTree ? '已连接' : '未连接'}
              style={{
                width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
                background: curEnvCol || (schemaTree ? 'var(--green-bright)' : activeId ? 'var(--orange)' : 'var(--text-muted)'),
              }}
            />
            <select className="select" data-testid="db-active-conn-select" style={{ flex: 1, minWidth: 0, height: 26, fontSize: 11.5 }} value={activeId} onChange={(e) => setActiveId(e.target.value)}>
              <option value="">-- 选择连接 --</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.driver})</option>
              ))}
            </select>
            {activeId && (
              <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} data-testid="db-edit-conn-btn" title="编辑连接" onClick={() => openEditConnection(activeConn)}>
                <Edit3 size={12} color="var(--accent-text)" />
              </button>
            )}
            {activeId && (
              <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} title="删除连接" onClick={async () => {
                const ok = await showConfirm({
                  title: '删除数据库连接',
                  message: '确定移除当前连接配置吗？',
                  confirmText: '删除',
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
            <div style={{ fontSize: 10, color: 'var(--text-muted)', paddingLeft: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={activeConn.source}>
              {activeConn.source}
            </div>
          )}
          {activeId && !isES && availableDbs.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, paddingLeft: 12 }}>
              <Layers size={11} color="var(--cyan)" />
              <select
                className="select mono"
                data-testid="db-schema-switcher"
                style={{ flex: 1, minWidth: 0, height: 24, fontSize: 11 }}
                value={activeConn?.database || (isRedis ? '0' : availableDbs[0] || '')}
                onChange={(e) => handleSwitchDatabase(e.target.value)}
              >
                {availableDbs.map((dbName) => (
                  <option key={dbName} value={dbName}>{isRedis ? `db${dbName}` : dbName}</option>
                ))}
              </select>
              {!isNoSQL && activeDriver !== 'sqlite' && (
                <button type="button" className="btn btn-ghost btn-sm" data-testid="db-new-db-btn" style={{ height: 22, padding: '0 4px' }} title="新建数据库 (CREATE DATABASE)" onClick={handleCreateDatabase}>
                  <Plus size={11.5} color="var(--green-bright)" />
                </button>
              )}
            </div>
          )}
          {activeId && !isNoSQL && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4, paddingTop: 2 }}>
              <button type="button" className="btn btn-sm" data-testid="db-global-search-btn" style={{ height: 22, padding: '0 4px', fontSize: 10.5, justifyContent: 'center' }} onClick={() => setShowGlobalSearch(true)} title="全库跨表检索任意关键字">
                <Search size={10.5} color="var(--accent-text)" /> 全库查数
              </button>
              <button type="button" className="btn btn-sm" data-testid="db-schema-diff-btn" style={{ height: 22, padding: '0 4px', fontSize: 10.5, justifyContent: 'center' }} onClick={() => setSchemaDiffModal({ table: selectedTable?.name || '' })} title="跨表/跨库结构对比并生成迁移 SQL">
                <GitCompare size={10.5} color="var(--cyan)" /> 结构对比
              </button>
              <button type="button" className="btn btn-sm" data-testid="db-history-btn" style={{ height: 22, padding: '0 4px', fontSize: 10.5, justifyContent: 'center' }} onClick={() => setShowHistoryDrawer(true)} title="查看与检索 SQL 执行历史">
                <Clock size={10.5} color="var(--orange)" /> 历史{historyEntries.length > 0 ? ` (${historyEntries.length})` : ''}
              </button>
            </div>
          )}
        </div>

        {/* Categorized Object Tabs (SQL engines) */}
        {activeId && !isNoSQL && (
          <div style={{ padding: '5px 8px', borderBottom: '1px solid var(--border)' }}>
            <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
              <button type="button" data-testid="db-obj-tab-tables" className={`seg-btn ${objTab === 'tables' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '0 2px', fontSize: 10.5 }} onClick={() => setObjTab('tables')}>表</button>
              <button type="button" data-testid="db-obj-tab-views" className={`seg-btn ${objTab === 'views' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '0 2px', fontSize: 10.5 }} onClick={() => setObjTab('views')}>视图</button>
              <button type="button" data-testid="db-obj-tab-routines" className={`seg-btn ${objTab === 'routines' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '0 2px', fontSize: 10.5 }} onClick={() => setObjTab('routines')}>过程</button>
              <button type="button" data-testid="db-obj-tab-triggers" className={`seg-btn ${objTab === 'triggers' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '0 2px', fontSize: 10.5 }} onClick={() => setObjTab('triggers')}>触发</button>
            </div>
          </div>
        )}

        {/* Filter Input */}
        {activeId && (schemaTree?.tables?.length > 0 || visibleViews.length > 0 || visibleRoutines.length > 0 || visibleTriggers.length > 0) && (
          <div style={{ padding: '5px 8px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 5 }}>
            <Search size={12} color="var(--text-muted)" />
            <input
              style={{ flex: 1, background: 'transparent', border: 'none', outline: 'none', color: 'var(--text-primary)', fontSize: 11.5 }}
              placeholder={isRedis ? '过滤 Key...' : isES ? '过滤索引...' : '过滤对象...'}
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
            />
          </div>
        )}

        {/* Explorer Tree */}
        <div className="panel-body" style={{ padding: 6 }}>
          {activeId && (isNoSQL || objTab === 'tables') && visibleTables.map((t: any) => {
            const isExp = Boolean(expandedTables[t.name]);
            return (
              <div key={`${t.schema}.${t.name}`} style={{ marginBottom: 1 }}>
                <div
                  className={`tree-row ${selectedTable?.name === t.name ? 'selected' : ''}`}
                  data-testid="db-table-row"
                  data-table-name={t.name}
                  style={{ paddingLeft: 2, height: 26 }}
                  onClick={() => inspectTable(t.schema, t.name, t.type)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setColCtxMenu(null);
                    setConsoleTabCtxMenu(null);
                    setTableCtxMenu({
                      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 240)),
                      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 330)),
                      schema: t.schema,
                      name: t.name,
                      type: t.type,
                    });
                  }}
                >
                  {!isNoSQL ? (
                    <button
                      type="button"
                      data-testid="db-table-expand-btn"
                      data-table-name={t.name}
                      style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', padding: '2px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                      onClick={(e) => { e.stopPropagation(); toggleTableColumns(t.schema, t.name); }}
                      title={isExp ? '收起字段' : '展开字段'}
                    >
                      {isExp ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                  ) : <span style={{ width: 6 }} />}
                  <Table2 size={12.5} color={isRedis ? '#ff6477' : isES ? '#38d39f' : 'var(--cyan)'} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12 }}>{t.name}</span>
                  {isRedis && t.type && <span className="pill" style={{ fontSize: 9, padding: '0 4px' }}>{t.type}</span>}
                  {!isRedis && (
                    <button className="btn btn-ghost btn-sm" style={{ height: 20, padding: '0 3px' }} title="生成代码" onClick={(e) => { e.stopPropagation(); openEntityGenerator(t.schema, t.name); }}>
                      <Code2 size={11} color="var(--accent-text)" />
                    </button>
                  )}
                  <button className="btn btn-ghost btn-sm" style={{ height: 20, padding: '0 3px' }} title="DDL" onClick={(e) => { e.stopPropagation(); showDDL(t.schema, t.name); }}>
                    <FileCode size={11} />
                  </button>
                </div>
                {isExp && columnsMap[t.name]?.map((col: any) => (
                  <div
                    key={col.name}
                    className="tree-row"
                    data-testid="db-column-row"
                    title={col.comment ? `${col.name} (${col.type}) — ${col.comment}` : `${col.name} (${col.type})`}
                    style={{ display: 'flex', alignItems: 'center', gap: 5, paddingLeft: 26, height: 21, fontSize: 11, color: 'var(--text-secondary)' }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setTableCtxMenu(null);
                      setCellCtxMenu(null);
                      setColCtxMenu({
                        x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                        y: Math.max(8, Math.min(e.clientY, window.innerHeight - 210)),
                        schema: t.schema,
                        table: t.name,
                        col,
                      });
                    }}
                  >
                    {col.primaryKey ? <Key size={10} color="var(--yellow)" /> : <Columns size={10} />}
                    <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{col.name}</span>
                    <span className="mono" style={{ color: 'var(--text-muted)', marginLeft: 'auto', paddingRight: 6, fontSize: 10 }}>{col.type}</span>
                  </div>
                ))}
              </div>
            );
          })}

          {activeId && !isNoSQL && objTab === 'views' && (
            visibleViews.length > 0 ? visibleViews.map((name: string) => (
              <div key={name} className="tree-row" data-testid="db-object-row" style={{ height: 26, paddingLeft: 8 }} onClick={() => inspectTable('', name, 'VIEW')}>
                <Eye size={12} color="var(--accent-text)" />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
              </div>
            )) : <div className="empty-state-compact">无视图</div>
          )}

          {activeId && !isNoSQL && objTab === 'routines' && (
            visibleRoutines.length > 0 ? visibleRoutines.map((name) => (
              <div key={name} className="tree-row" data-testid="db-object-row" style={{ height: 26, paddingLeft: 8 }} onClick={() => setSql(`SHOW CREATE PROCEDURE ${name};`)}>
                <FileCode size={12} color="var(--orange)" />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
              </div>
            )) : <div className="empty-state-compact">无存储过程</div>
          )}

          {activeId && !isNoSQL && objTab === 'triggers' && (
            visibleTriggers.length > 0 ? visibleTriggers.map((name) => (
              <div key={name} className="tree-row" data-testid="db-object-row" style={{ height: 26, paddingLeft: 8 }} onClick={() => showDDL('', name)}>
                <Activity size={12} color="var(--green-bright)" />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
              </div>
            )) : <div className="empty-state-compact">无触发器</div>
          )}

          {!activeId && (
            <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
                <button className="btn btn-primary btn-sm" style={{ justifyContent: 'center' }} onClick={() => openNewConnectionModal('mysql')}>MySQL</button>
                <button className="btn btn-sm" style={{ justifyContent: 'center' }} onClick={() => openNewConnectionModal('redis')}>Redis</button>
                <button className="btn btn-sm" style={{ justifyContent: 'center' }} onClick={() => openNewConnectionModal('elasticsearch')}>ES</button>
              </div>
              <button className="btn btn-sm" data-testid="db-empty-import-jetbrains-btn" style={{ justifyContent: 'flex-start' }} onClick={importIdeaDS} disabled={busy}>
                <Upload size={12} color="var(--green-bright)" /> 导入 JetBrains 数据源
              </button>
              <button className="btn btn-sm" style={{ justifyContent: 'flex-start' }} onClick={autoDiscoverProjectDBs} disabled={busy}>
                <Radar size={12} color="var(--cyan)" /> 扫描工程配置
              </button>
            </div>
          )}

          {savedQueries.length > 0 && (
            <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', padding: '0 8px 4px' }}>
                书签 ({savedQueries.length})
              </div>
              {savedQueries.map((sq) => (
                <div key={sq.id} className="tree-row" data-testid="db-saved-query-row" style={{ height: 24, paddingLeft: 6 }} onClick={() => setSql(sq.sql)}>
                  <Bookmark size={11} color="var(--orange)" />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 11.5 }}>{sq.name}</span>
                  <button className="btn btn-ghost btn-sm" style={{ height: 18, padding: '0 2px' }} onClick={async (e) => {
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
      <div
        onMouseDown={startSidebarResize}
        title="拖动调整左侧数据库树宽度"
        style={{ width: 4, cursor: 'col-resize', background: 'var(--border)', flexShrink: 0 }}
      />

      {/* Right Console + Result Grid / Structure / ER / Explain */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {/* Crisp Single-Row Non-Wrapping Console Toolbar */}
        <div className="db-toolbar-row" data-testid="db-console-toolbar">
          <button className="btn btn-primary btn-sm" style={{ height: 22, padding: '0 8px' }} data-testid="db-exec-btn" title={`执行 SQL (${fmtShortcut('⌘↵')})`} disabled={!activeId || busy} onClick={() => runQuery()}>
            <Play size={11} /> 执行
          </button>

          {!isNoSQL && (
            <button className="btn btn-sm" style={{ height: 22, padding: '0 7px' }} data-testid="db-exec-current-btn" disabled={!activeId || busy} onClick={runCurrentStatementAtCursor} title="执行光标所在语句">
              当前句
            </button>
          )}

          {isRedis ? (
            <div className="toolbar-capsule" style={{ height: 22 }}>
              <button className="btn btn-ghost btn-sm mono" style={{ height: 18 }} disabled={!activeId || busy} onClick={() => { setSql('SCAN 0 COUNT 50'); runQuery('SCAN 0 COUNT 50'); }}>SCAN</button>
              <button className="btn btn-ghost btn-sm mono" style={{ height: 18 }} disabled={!activeId || busy} onClick={() => { setSql('INFO'); runQuery('INFO'); }}>INFO</button>
              <button className="btn btn-ghost btn-sm mono" style={{ height: 18 }} disabled={!activeId || busy} onClick={() => { setSql('DBSIZE'); runQuery('DBSIZE'); }}>DBSIZE</button>
              <button className="btn btn-ghost btn-sm" style={{ height: 18 }} disabled={!sql.trim()} onClick={handleSaveQuerySnippet}><Bookmark size={11} /></button>
            </div>
          ) : isES ? (
            <div className="toolbar-capsule" style={{ height: 22 }}>
              <button className="btn btn-ghost btn-sm mono" style={{ height: 18 }} disabled={!activeId || busy} onClick={() => { const q = 'GET /_cat/indices?format=json'; setSql(q); runQuery(q); }}>indices</button>
              <button className="btn btn-ghost btn-sm mono" style={{ height: 18 }} disabled={!activeId || busy} onClick={() => { const q = 'GET /_cluster/health'; setSql(q); runQuery(q); }}>health</button>
              <button className="btn btn-ghost btn-sm" style={{ height: 18 }} disabled={!sql.trim()} onClick={handleSaveQuerySnippet}><Bookmark size={11} /></button>
            </div>
          ) : (
            <>
              <div className="toolbar-capsule" style={{ height: 22 }}>
                <button type="button" className={`btn btn-ghost btn-sm ${manualTx ? 'active' : ''}`} data-testid="db-tx-mode-btn" style={{ height: 18, padding: '0 6px', color: manualTx ? 'var(--orange)' : undefined }} disabled={!activeId} onClick={toggleManualTxMode}>
                  {manualTx ? '手动事务' : '自动提交'}
                </button>
                {manualTx && (
                  <>
                    <button type="button" className="btn btn-ghost btn-sm" data-testid="db-tx-commit-btn" style={{ height: 18, padding: '0 5px', color: 'var(--green-bright)' }} disabled={!inTx} onClick={() => handleTxAction('commit')}>提交</button>
                    <button type="button" className="btn btn-ghost btn-sm" data-testid="db-tx-rollback-btn" style={{ height: 18, padding: '0 5px', color: 'var(--red)' }} disabled={!inTx} onClick={() => handleTxAction('rollback')}><RotateCcw size={10} /> 回滚</button>
                  </>
                )}
              </div>

              <div className="toolbar-capsule" style={{ height: 22 }}>
                <button className="btn btn-ghost btn-sm" data-testid="db-explain-btn" style={{ height: 18, padding: '0 6px' }} disabled={!activeId || busy || !sql.trim()} onClick={openExplainView}><Eye size={11} /> 计划</button>
                <button className="btn btn-ghost btn-sm" data-testid="db-format-sql-btn" style={{ height: 18, padding: '0 6px' }} disabled={!sql.trim()} onClick={async () => {
                  try {
                    const r = await api<{ content: string }>('/api/fs/format', { method: 'POST', body: JSON.stringify({ language: 'sql', content: sql }) });
                    setSql(r.content);
                  } catch {}
                }}>格式化</button>
                <button className="btn btn-ghost btn-sm" data-testid="db-save-snippet-btn" style={{ height: 18, padding: '0 5px' }} disabled={!sql.trim()} onClick={handleSaveQuerySnippet} title="保存书签"><Bookmark size={11} /></button>
              </div>

              {selectedTable && (
                <div className="toolbar-capsule" style={{ height: 22 }}>
                  <button className="btn btn-ghost btn-sm" data-testid="db-toolbar-gen-entity-btn" style={{ height: 18, padding: '0 6px' }} onClick={() => openEntityGenerator(selectedTable.schema, selectedTable.name, 'java-mybatis-plus')}>
                    <Code2 size={11} color="var(--accent-text)" /> 代码
                  </button>
                  <button className="btn btn-ghost btn-sm" data-testid="db-toolbar-insert-btn" style={{ height: 18, padding: '0 6px' }} onClick={() => openVisualRowForm('insert')}>
                    <PlusCircle size={11} color="var(--green-bright)" /> 新增
                  </button>
                  <button className="btn btn-ghost btn-sm" data-testid="db-mock-data-btn" style={{ height: 18, padding: '0 6px' }} onClick={handleGenerateMock} title="生成模拟测试数据">
                    <Dice5 size={11} color="var(--cyan)" /> 造数
                  </button>
                </div>
              )}
            </>
          )}

          <div className="toolbar-capsule" style={{ height: 22 }}>
            <button className="btn btn-ghost btn-sm" data-testid="db-export-csv-btn" style={{ height: 18, padding: '0 5px' }} disabled={!activeResultObj?.isSelect} onClick={() => doExport('csv')}>CSV</button>
            <button className="btn btn-ghost btn-sm" data-testid="db-export-json-btn" style={{ height: 18, padding: '0 5px' }} disabled={!activeResultObj?.isSelect} onClick={() => doExport('json')}>JSON</button>
            <button className="btn btn-ghost btn-sm" data-testid="db-export-md-btn" style={{ height: 18, padding: '0 5px' }} disabled={!activeResultObj?.isSelect} onClick={() => doExport('markdown')}>MD</button>
            {!isNoSQL && <button className="btn btn-ghost btn-sm" data-testid="db-export-sql-btn" style={{ height: 18, padding: '0 5px' }} disabled={!activeResultObj?.isSelect} onClick={() => doExport('sql')}>SQL</button>}
          </div>

          {onAISqlRequest && (
            <div style={{ display: 'flex', gap: 4, marginLeft: 'auto', alignItems: 'center', flexShrink: 0 }}>
              <input
                className="input"
                style={{ width: 112, height: 22, fontSize: 11 }}
                placeholder={isRedis ? 'AI 命令...' : isES ? 'AI ES DSL...' : 'AI 写 SQL...'}
                value={aiSqlPrompt}
                onChange={(e) => setAiSqlPrompt(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAISql()}
              />
              <button className="btn btn-sm" disabled={busy || !aiSqlPrompt.trim()} onClick={handleAISql}>
                <Sparkles size={11} color="var(--accent-text)" />
              </button>
            </div>
          )}
        </div>

        {/* Multi-Tab SQL Console Bar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '2px 8px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', overflowX: 'auto', flexShrink: 0 }}>
          {consoles.map((c) => (
            <div
              key={c.id}
              data-testid="db-console-tab"
              onClick={() => setActiveConsoleId(c.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setTableCtxMenu(null);
                setCellCtxMenu(null);
                setColCtxMenu(null);
                setConsoleTabCtxMenu({
                  x: Math.max(8, Math.min(e.clientX, window.innerWidth - 200)),
                  y: Math.max(8, Math.min(e.clientY, window.innerHeight - 200)),
                  tab: c,
                });
              }}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 5, fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap',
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
          <button type="button" className="btn btn-ghost btn-sm" data-testid="db-add-console-btn" style={{ height: 20, padding: '0 5px' }} title="新建控制台" onClick={addConsoleTab}>
            <Plus size={11} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="db-toggle-editor-btn"
            style={{ marginLeft: 'auto', height: 20, padding: '0 6px', fontSize: 10.5 }}
            onClick={() => setConsoleCollapsed((v) => !v)}
            title={consoleCollapsed ? '展开 SQL 编辑器' : '收起 SQL 编辑器，全屏浏览结果集'}
          >
            {consoleCollapsed ? <ChevronDown size={11} /> : <ChevronUp size={11} />}
            <span>{consoleCollapsed ? '展开 SQL' : '收起 SQL'}</span>
          </button>
        </div>

        {/* Resizable Monaco Console Editor (stays mounted when collapsed so editor state is preserved) */}
        <div
          data-testid="db-sql-console-wrap"
          style={{
            height: sqlHeight,
            display: consoleCollapsed ? 'none' : 'flex',
            flexDirection: 'column',
            flexShrink: 0,
          }}
        >
          <div ref={sqlHostRef} data-testid="db-sql-editor-host" style={{ flex: 1, minHeight: 0 }} />
          {history.length > 0 && (
            <div style={{ display: 'flex', gap: 4, padding: '2px 8px', background: 'var(--bg-panel-alt)', borderTop: '1px solid var(--border)', overflowX: 'auto' }}>
              {history.slice(0, 6).map((h, i) => (
                <button key={i} className="btn btn-ghost btn-sm mono" style={{ height: 20, maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 10.5 }} onClick={() => setSql(h)}>
                  {h}
                </button>
              ))}
            </div>
          )}
        </div>
        {!consoleCollapsed && (
          <div
            data-testid="db-sql-resizer"
            onMouseDown={startSqlResize}
            title="拖动调整 SQL 控制台与结果表高度比例"
            style={{ height: 5, cursor: 'row-resize', background: 'var(--border)', flexShrink: 0 }}
          />
        )}

        {notice && <div data-testid="db-notice-bar" style={{ padding: '4px 10px', background: 'var(--green-soft)', color: 'var(--green-bright)', fontSize: 11.5, borderBottom: '1px solid var(--border)', flexShrink: 0 }}>{notice}</div>}
        {error && <div data-testid="db-error-bar" style={{ padding: '5px 10px', background: 'var(--red-soft)', color: 'var(--red)', fontSize: 11.5, borderBottom: '1px solid var(--border)', flexShrink: 0 }}>{error}</div>}

        {/* View Switcher + WHERE / Filter / Pagination / Row Inspector Bar */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {(result || selectedTable || viewMode === 'er' || viewMode === 'explain') && (
            <div style={{ padding: '4px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', fontSize: 11, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexShrink: 0, overflowX: 'auto' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {!isNoSQL && (
                  <div className="segmented">
                    <button type="button" data-testid="db-view-data-tab" className={`seg-btn ${viewMode === 'data' ? 'active' : ''}`} onClick={() => setViewMode('data')}>数据</button>
                    <button
                      type="button"
                      data-testid="db-view-structure-tab"
                      className={`seg-btn ${viewMode === 'structure' ? 'active' : ''}`}
                      disabled={!selectedTable}
                      onClick={() => {
                        setViewMode('structure');
                        if (selectedTable) loadTableMeta(selectedTable.schema, selectedTable.name);
                      }}
                    >
                      结构与索引
                    </button>
                    <button type="button" data-testid="db-view-er-tab" className={`seg-btn ${viewMode === 'er' ? 'active' : ''}`} onClick={openERDiagramView}>ER 图</button>
                    <button type="button" data-testid="db-view-explain-tab" className={`seg-btn ${viewMode === 'explain' ? 'active' : ''}`} onClick={() => explainReport ? setViewMode('explain') : openExplainView()}>执行计划</button>
                  </div>
                )}

                {multiResults.length > 0 && viewMode === 'data' && (
                  <div className="segmented">
                    {multiResults.map((mr, i) => (
                      <button
                        key={i}
                        type="button"
                        data-testid={`db-result-set-tab-${i}`}
                        className={`seg-btn ${activeResultTab === i ? 'active' : ''}`}
                        onClick={() => { setActiveResultTab(i); setSelectedRowIdx(null); }}
                      >
                        {mr.isSelect ? `结果 ${i + 1} (${mr.rowCount})` : `语句 ${i + 1}`}
                      </button>
                    ))}
                    <button
                      type="button"
                      data-testid="db-result-log-tab"
                      className={`seg-btn ${activeResultTab === 'log' ? 'active' : ''}`}
                      onClick={() => setActiveResultTab('log')}
                    >
                      日志
                    </button>
                  </div>
                )}

                {activeResultObj && viewMode === 'data' && (
                  <>
                    <span className="pill pill-green">{activeResultObj.isSelect ? `${displayedRows.length}/${activeResultObj.rowCount} 行` : activeResultObj.message}</span>
                    <span className="pill mono">{activeResultObj.durationMs}ms</span>
                    {inTx && <span className="pill pill-orange">未提交事务</span>}
                  </>
                )}
              </div>

              {viewMode === 'data' && activeResultObj?.isSelect && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, position: 'relative' }}>
                  {selectedTable && !isNoSQL && (
                    <>
                      <input
                        className="input mono"
                        data-testid="db-where-input"
                        style={{ width: 140, height: 24, fontSize: 11 }}
                        placeholder="WHERE 条件..."
                        value={whereClause}
                        onChange={(e) => setWhereClause(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') runPagedTableSelect(0, whereClause); }}
                      />
                      <button type="button" className="btn btn-sm" data-testid="db-where-apply-btn" style={{ height: 24, padding: '0 6px', fontSize: 10.5 }} onClick={() => runPagedTableSelect(0, whereClause)}>筛选</button>
                    </>
                  )}
                  <input
                    className="input"
                    data-testid="db-row-filter-input"
                    style={{ width: 100, height: 24, fontSize: 11 }}
                    placeholder="过滤当前页..."
                    value={rowFilter}
                    onChange={(e) => setRowFilter(e.target.value)}
                  />
                  {selectedTable && !isNoSQL && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                      <select
                        className="select mono"
                        data-testid="db-page-size-select"
                        style={{ height: 24, fontSize: 10.5, padding: '0 4px', width: 64 }}
                        title="每页显示条数"
                        value={pageSize}
                        onChange={(e) => {
                          const nextLim = Number(e.target.value) || 100;
                          setPageSize(nextLim);
                          runPagedTableSelect(0, whereClause, nextLim);
                        }}
                      >
                        <option value={50}>50/页</option>
                        <option value={100}>100/页</option>
                        <option value={200}>200/页</option>
                        <option value={500}>500/页</option>
                        <option value={1000}>1000/页</option>
                      </select>
                      <button type="button" className="btn btn-ghost btn-sm" style={{ height: 24, padding: '0 3px' }} disabled={pageOffset === 0} onClick={() => runPagedTableSelect(pageOffset - pageSize)}><ChevronLeft size={12} /></button>
                      <span className="mono" style={{ fontSize: 10.5 }}>{pageOffset}</span>
                      <button type="button" className="btn btn-ghost btn-sm" style={{ height: 24, padding: '0 3px' }} disabled={(activeResultObj?.rowCount || 0) < pageSize} onClick={() => runPagedTableSelect(pageOffset + pageSize)}><ChevronRight size={12} /></button>
                    </div>
                  )}
                  <button
                    type="button"
                    data-testid="db-col-vis-btn"
                    className={`btn btn-ghost btn-sm ${hiddenCols.size > 0 || showColPicker ? 'active' : ''}`}
                    style={{ height: 24, padding: '0 5px', fontSize: 10.5 }}
                    title="显示/隐藏结果列"
                    onClick={(e) => { e.stopPropagation(); setShowColPicker((v) => !v); }}
                  >
                    <Columns size={12} />{hiddenCols.size > 0 ? `-${hiddenCols.size}` : ''}
                  </button>
                  <button
                    type="button"
                    data-testid="db-transpose-btn"
                    className={`btn btn-ghost btn-sm ${transposeView ? 'active' : ''}`}
                    style={{ height: 24, padding: '0 5px', ...(transposeView ? { color: 'var(--cyan)', background: 'var(--bg-active-soft)' } : {}) }}
                    title="切换转置视图（宽表按列纵向卡片浏览）"
                    onClick={() => setTransposeView((v) => !v)}
                  >
                    <LayoutList size={12.5} />
                  </button>
                  <button
                    type="button"
                    data-testid="db-row-inspector-toggle"
                    className={`btn btn-ghost btn-sm ${showInspector ? 'active' : ''}`}
                    style={{ height: 24, padding: '0 5px' }}
                    title="行详情 / JSON 查看器"
                    onClick={() => {
                      setShowInspector((v) => !v);
                      if (selectedRowIdx === null && displayedRows.length > 0) setSelectedRowIdx(0);
                    }}
                  >
                    <PanelRight size={12.5} />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Column Visibility Dropdown */}
          {showColPicker && activeResultObj?.columns?.length > 0 && (
            <div
              className="popover"
              data-testid="db-col-vis-popover"
              style={{
                position: 'fixed',
                right: 36,
                top: 260,
                width: 220,
                maxHeight: 280,
                overflowY: 'auto',
                padding: 8,
                zIndex: 9200,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 600, paddingBottom: 4, borderBottom: '1px solid var(--border)' }}>
                <span>列显示控制</span>
                <button type="button" className="btn btn-ghost btn-sm" style={{ height: 18, fontSize: 10 }} onClick={() => setHiddenCols(new Set())}>全部显示</button>
              </div>
              {activeResultObj.columns.map((col: string) => (
                <label key={col} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={!hiddenCols.has(col)}
                    onChange={(e) => {
                      setHiddenCols((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.delete(col);
                        else next.add(col);
                        return next;
                      });
                    }}
                  />
                  <span className="mono">{col}</span>
                </label>
              ))}
            </div>
          )}

          {/* Multi-Row Selection Floating Batch Action Bar */}
          {viewMode === 'data' && selectedRowSet.size > 0 && activeResultObj?.isSelect && (
            <div
              data-testid="db-batch-bar"
              style={{
                padding: '4px 10px',
                background: 'var(--accent-soft)',
                borderBottom: '1px solid var(--border-strong)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                flexShrink: 0,
                flexWrap: 'wrap',
              }}
            >
              <span className="pill pill-blue" style={{ fontWeight: 700 }}>已选 {selectedRowSet.size} 行</span>
              <button type="button" className="btn btn-sm" data-testid="db-batch-copy-in" style={{ height: 22, padding: '0 7px', fontSize: 11 }} onClick={() => copyColumnInClause(0, getSelectedRowsList())}>
                复制首列 IN (...)
              </button>
              <button type="button" className="btn btn-sm" data-testid="db-batch-copy-insert" style={{ height: 22, padding: '0 7px', fontSize: 11 }} onClick={copySelectedAsInsert}>
                复制 INSERT
              </button>
              <button type="button" className="btn btn-sm" data-testid="db-batch-copy-json" style={{ height: 22, padding: '0 7px', fontSize: 11 }} onClick={copySelectedAsJson}>
                复制 JSON
              </button>
              <button type="button" className="btn btn-sm" style={{ height: 22, padding: '0 7px', fontSize: 11 }} onClick={copySelectedAsCsv}>
                复制 CSV
              </button>
              {selectedTable && !isNoSQL && (
                <button type="button" className="btn btn-danger btn-sm" data-testid="db-batch-delete-btn" style={{ height: 22, padding: '0 8px', fontSize: 11 }} disabled={busy} onClick={handleBatchDeleteSelected}>
                  <Trash2 size={11} /> 批量删除 ({selectedRowSet.size})
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto', height: 22, fontSize: 11 }} onClick={() => setSelectedRowSet(new Set())}>
                取消勾选
              </button>
            </div>
          )}

          {/* Structure View + Inline Index Manager */}
          {viewMode === 'structure' && selectedTable && (
            <div data-testid="db-structure-view" style={{ flex: 1, overflow: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span className="pill pill-blue">{tableMeta?.engine || activeDriver.toUpperCase()}</span>
                {tableMeta?.collation && <span className="pill mono">{tableMeta.collation}</span>}
                <span className="pill">约 {tableMeta?.approxRows ?? 0} 行</span>
                {(tableMeta?.dataBytes || 0) > 0 && <span className="pill">数据 {fmtBytes(tableMeta!.dataBytes)}</span>}
                {(tableMeta?.indexBytes || 0) > 0 && <span className="pill">索引 {fmtBytes(tableMeta!.indexBytes)}</span>}
                {tableMeta?.comment && <span style={{ color: 'var(--text-secondary)' }}>{tableMeta.comment}</span>}
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={() => setImportDataModal({ schema: selectedTable.schema, table: selectedTable.name })}>
                    <FileSpreadsheet size={11.5} color="var(--green-bright)" /> 导入 CSV/JSON
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setSchemaDiffModal({ table: selectedTable.name })}>
                    <GitCompare size={11.5} color="var(--cyan)" /> 结构对比
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setShowDesigner({ mode: 'alter', table: selectedTable.name })}>
                    修改表结构
                  </button>
                </div>
              </div>
              <div>
                <div style={{ fontWeight: 600, marginBottom: 6, fontSize: 12 }}>字段 ({tableMeta?.columns?.length || 0})</div>
                <table className="data-table">
                  <thead>
                    <tr><th>字段名</th><th>类型</th><th>主键</th><th>可空</th><th>默认值</th><th>Extra</th><th>注释</th><th style={{ width: 62 }}>统计</th></tr>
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
                        <td>
                          <button type="button" className="btn btn-ghost btn-sm" style={{ height: 20, padding: '0 4px' }} title="统计该列分布" onClick={() => setColStatsTarget({ schema: selectedTable.schema, table: selectedTable.name, column: c.name })}>
                            <BarChart3 size={11} color="var(--cyan)" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontWeight: 600, fontSize: 12 }}>索引 ({tableMeta?.indexes?.length || 0})</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="db-create-index-btn"
                    style={{ height: 24, fontSize: 11 }}
                    onClick={() => {
                      const fallbackCols = tableMeta?.columns?.length ? tableMeta.columns : (columnsMap[selectedTable.name] || []);
                      const firstCol = fallbackCols[0]?.name || '';
                      setNewIndexForm({
                        name: `idx_${selectedTable.name}_${firstCol || 'col'}`,
                        columns: firstCol ? [firstCol] : [],
                        unique: false,
                      });
                      setShowCreateIndex((v) => !v);
                    }}
                  >
                    <Plus size={11} /> 新建索引
                  </button>
                </div>

                {showCreateIndex && (
                  <div
                    data-testid="db-create-index-form"
                    style={{
                      padding: 10,
                      marginBottom: 8,
                      borderRadius: 7,
                      border: '1px solid var(--border-strong)',
                      background: 'var(--bg-panel-alt)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <input
                        className="input mono"
                        data-testid="db-new-index-name"
                        style={{ width: 220, height: 26, fontSize: 11.5 }}
                        placeholder="索引名，如 idx_users_email"
                        value={newIndexForm.name}
                        onChange={(e) => setNewIndexForm((p) => ({ ...p, name: e.target.value }))}
                      />
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          data-testid="db-new-index-unique"
                          checked={newIndexForm.unique}
                          onChange={(e) => setNewIndexForm((p) => ({ ...p, unique: e.target.checked }))}
                        />
                        <span>UNIQUE 唯一索引</span>
                      </label>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-testid="db-new-index-submit"
                        style={{ marginLeft: 'auto', height: 26 }}
                        disabled={busy || !newIndexForm.name.trim() || newIndexForm.columns.length === 0}
                        onClick={handleCreateIndex}
                      >
                        <Check size={11} /> 创建索引
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {(tableMeta?.columns || []).map((col) => {
                        const checked = newIndexForm.columns.includes(col.name);
                        return (
                          <label
                            key={col.name}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '2px 7px',
                              borderRadius: 5,
                              fontSize: 11,
                              cursor: 'pointer',
                              border: checked ? '1px solid var(--accent)' : '1px solid var(--border)',
                              background: checked ? 'var(--accent-soft)' : 'var(--bg-surface)',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setNewIndexForm((p) => ({
                                  ...p,
                                  columns: e.target.checked
                                    ? [...p.columns, col.name]
                                    : p.columns.filter((c) => c !== col.name),
                                }));
                              }}
                            />
                            <span className="mono">{col.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {tableMeta?.indexes?.length ? (
                  <table className="data-table">
                    <thead><tr><th>索引名</th><th>唯一</th><th>类型</th><th>包含字段</th><th style={{ width: 64 }}>操作</th></tr></thead>
                    <tbody>
                      {tableMeta.indexes.map((ix) => (
                        <tr key={ix.name} data-testid={`db-index-row-${ix.name}`}>
                          <td className="mono">{ix.name}</td>
                          <td>{ix.primary ? 'PRIMARY' : ix.unique ? 'UNIQUE' : 'NORMAL'}</td>
                          <td className="mono">{ix.type || 'BTREE'}</td>
                          <td className="mono">{ix.columns.join(', ')}</td>
                          <td>
                            {!ix.primary && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                data-testid={`db-drop-index-btn-${ix.name}`}
                                style={{ height: 20, padding: '0 4px', color: 'var(--red)' }}
                                title={`删除索引 ${ix.name}`}
                                onClick={() => handleDropIndex(ix.name)}
                              >
                                <Trash2 size={11} />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : <div className="empty-state-compact">无索引</div>}
              </div>
              {Boolean(tableMeta?.foreignKeys?.length) && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 6, fontSize: 12 }}>外键 ({tableMeta!.foreignKeys.length})</div>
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

          {viewMode === 'er' && (
            <ERDiagramView
              diagram={erDiagram}
              onSelectTable={(tName) => inspectTable('', tName, 'TABLE', false)}
            />
          )}

          {viewMode === 'explain' && <ExplainPlanView report={explainReport} />}

          {/* Data Result Grid (Standard + Transpose View) + Optional Row Inspector Drawer */}
          {viewMode === 'data' && (
            <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
              <div style={{ flex: 1, overflow: 'auto' }}>
                {activeResultTab === 'log' && multiResults.length > 0 ? (
                  <div data-testid="db-result-log-view" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {multiResults.map((mr, i) => (
                      <div key={i} style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', fontSize: 11.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                          <span className="pill pill-blue">语句 {i + 1}</span>
                          <span className="mono" style={{ color: 'var(--text-muted)' }}>{mr.isSelect ? `${mr.rowCount} 行` : `${mr.affectedRows} 受影响`} · {mr.durationMs}ms</span>
                        </div>
                        <div className="mono" style={{ color: 'var(--text-secondary)' }}>{mr.statementSql}</div>
                      </div>
                    ))}
                  </div>
                ) : activeResultObj?.isSelect && transposeView ? (
                  /* Transposed Wide-Table Card/Matrix View */
                  <table className="data-table" data-testid="db-transpose-view">
                    <thead>
                      <tr>
                        <th style={{ width: 170 }}>字段 (Column)</th>
                        {displayedRows.slice(0, 40).map((_, rIdx) => (
                          <th key={rIdx} style={{ minWidth: 130 }}>Row #{rIdx + 1}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleColIndices.map((cIdx) => {
                        const cName = activeResultObj.columns[cIdx];
                        return (
                          <tr key={cName}>
                            <td className="mono" style={{ fontWeight: 600, background: 'var(--bg-panel-alt)' }}>{cName}</td>
                            {displayedRows.slice(0, 40).map((row, rIdx) => {
                              const val = row[cIdx];
                              return (
                                <td key={rIdx} className="mono">
                                  {val === null ? <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>NULL</span> : String(val)}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : activeResultObj?.isSelect ? (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th style={{ width: 28, textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            data-testid="db-select-all-rows"
                            checked={displayedRows.length > 0 && selectedRowSet.size >= displayedRows.length}
                            onChange={toggleSelectAllRows}
                            title="全选 / 取消全选当前页"
                          />
                        </th>
                        <th style={{ width: 34 }}>#</th>
                        {visibleColIndices.map((i) => {
                          const c = activeResultObj.columns[i];
                          return (
                            <th key={c} data-testid={`db-col-header-${c}`} style={{ cursor: 'pointer', userSelect: 'none' }} onClick={() => toggleSort(i)}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                {c}
                                <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: 10 }}>{activeResultObj.columnTypes?.[i]}</span>
                                {sortState?.colIdx === i && (sortState.dir === 'asc' ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
                                {selectedTable && !isNoSQL && (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    data-testid={`db-col-stats-trigger-${c}`}
                                    style={{ height: 16, padding: '0 2px', opacity: 0.72 }}
                                    title={`快速统计列 ${c} 分布`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setColStatsTarget({ schema: selectedTable.schema, table: selectedTable.name, column: c });
                                    }}
                                  >
                                    <BarChart3 size={10} color="var(--cyan)" />
                                  </button>
                                )}
                              </span>
                            </th>
                          );
                        })}
                        {selectedTable && !isNoSQL && <th style={{ width: 58 }}>操作</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {displayedRows.map((row: any[], rIdx: number) => (
                        <tr
                          key={rIdx}
                          onClick={() => setSelectedRowIdx(rIdx)}
                          style={{ background: selectedRowSet.has(rIdx) ? 'var(--accent-soft)' : selectedRowIdx === rIdx ? 'var(--bg-active-soft)' : undefined }}
                        >
                          <td style={{ textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              data-testid={`db-row-check-${rIdx}`}
                              checked={selectedRowSet.has(rIdx)}
                              onChange={() => toggleSelectRow(rIdx)}
                            />
                          </td>
                          <td style={{ color: 'var(--text-muted)' }}>{rIdx + 1}</td>
                          {visibleColIndices.map((cIdx) => {
                            const val = row[cIdx];
                            const isEd = !isNoSQL && editingCell?.rowIdx === rIdx && editingCell?.colIdx === cIdx;
                            return (
                              <td
                                key={cIdx}
                                data-testid={`db-cell-${rIdx}-${cIdx}`}
                                onDoubleClick={() => selectedTable && !isNoSQL && setEditingCell({ rowIdx: rIdx, colIdx: cIdx, value: val === null ? '' : String(val) })}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setSelectedRowIdx(rIdx);
                                  setCellCtxMenu({
                                    x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                                    y: Math.max(8, Math.min(e.clientY, window.innerHeight - 300)),
                                    rowIdx: rIdx,
                                    colIdx: cIdx,
                                  });
                                }}
                              >
                                {isEd ? (
                                  <div style={{ display: 'flex', gap: 4 }}>
                                    <input
                                      className="input mono"
                                      style={{ height: 22, padding: '1px 4px', width: '100%' }}
                                      autoFocus
                                      value={editingCell.value}
                                      onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') updateCellValue(editingCell.rowIdx, editingCell.colIdx, editingCell.value);
                                        if (e.key === 'Escape') setEditingCell(null);
                                      }}
                                    />
                                    <button className="btn btn-primary btn-sm" style={{ height: 22, padding: '0 4px' }} onClick={() => updateCellValue(editingCell.rowIdx, editingCell.colIdx, editingCell.value)}><Check size={11} /></button>
                                  </div>
                                ) : (
                                  val === null ? <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>NULL</span> : String(val)
                                )}
                              </td>
                            );
                          })}
                          {selectedTable && !isNoSQL && (
                            <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                              <button className="btn btn-ghost btn-sm" style={{ height: 20, padding: '0 2px' }} title="克隆此行" onClick={(e) => { e.stopPropagation(); openVisualRowForm('clone', row); }}>
                                <Copy size={11} color="var(--cyan)" />
                              </button>
                              <button className="btn btn-ghost btn-sm" style={{ height: 20, padding: '0 2px' }} title="删除此行" onClick={(e) => { e.stopPropagation(); deleteRowConfirmed(row); }}>
                                <Trash2 size={11} color="var(--red)" />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="db-studio-empty" data-testid="db-studio-empty">
                    {!activeId ? (
                      <>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, textAlign: 'center' }}>
                          <div style={{ width: 40, height: 40, borderRadius: 11, background: 'var(--bg-panel)', border: '1px solid var(--border-strong)', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 6px 18px rgba(0,0,0,0.28)' }}>
                            <Database size={18} color="var(--cyan)" />
                          </div>
                          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-bright)' }}>Database Studio</div>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(122px, 1fr))', gap: 8, width: '100%', maxWidth: 460 }}>
                          <button type="button" className="db-engine-card" onClick={() => openNewConnectionModal('mysql')}>
                            <Database size={15} color="#38bdf8" style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>MySQL</div>
                              <div style={{ fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>JDBC / DSN</div>
                            </div>
                          </button>
                          <button type="button" className="db-engine-card" onClick={() => openNewConnectionModal('postgres')}>
                            <Database size={15} color="#818cf8" style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>PostgreSQL</div>
                              <div style={{ fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Native Go</div>
                            </div>
                          </button>
                          <button type="button" className="db-engine-card" onClick={() => openNewConnectionModal('sqlite')}>
                            <Database size={15} color="#34d399" style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>SQLite</div>
                              <div style={{ fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Local File</div>
                            </div>
                          </button>
                          <button type="button" className="db-engine-card" onClick={() => openNewConnectionModal('redis')}>
                            <Database size={15} color="#fb7185" style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>Redis</div>
                              <div style={{ fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Key / CLI</div>
                            </div>
                          </button>
                          <button type="button" className="db-engine-card" onClick={() => openNewConnectionModal('elasticsearch')}>
                            <Database size={15} color="#f59e0b" style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>Elasticsearch</div>
                              <div style={{ fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>REST DSL</div>
                            </div>
                          </button>
                          <button type="button" className="db-engine-card" onClick={importIdeaDS}>
                            <Upload size={15} color="var(--green-bright)" style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>DataGrip</div>
                              <div style={{ fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>一键导入</div>
                            </div>
                          </button>
                        </div>
                      </>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, color: 'var(--text-muted)', fontSize: 12 }}>
                        <Play size={18} color="var(--accent-text)" style={{ opacity: 0.7 }} />
                        <span>点击左侧数据表即刻浏览，或按 <span className="kbd">{fmtShortcut('⌘↵')}</span> 执行上方 SQL</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {showInspector && activeResultObj?.isSelect && selectedRowIdx !== null && displayedRows[selectedRowIdx] && (
                <RowInspectorDrawer
                  columns={activeResultObj.columns}
                  columnTypes={activeResultObj.columnTypes}
                  row={displayedRows[selectedRowIdx]}
                  onClose={() => setShowInspector(false)}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Table Right-Click Context Menu (DataGrip / Navicat Complete Lifecycle) */}
      {tableCtxMenu && (
        <div
          className="context-menu"
          data-testid="db-table-context-menu"
          style={{ left: tableCtxMenu.x, top: Math.max(8, Math.min(tableCtxMenu.y, window.innerHeight - 440)), minWidth: 232, maxHeight: '78vh', overflowY: 'auto' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); inspectTable(t.schema, t.name, t.type, false); }}>浏览数据 (Top {pageSize})</div>
          {!isNoSQL && (
            <>
              <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); inspectTable(t.schema, t.name, t.type, true); }}>查看结构与索引</div>
              <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); setShowDesigner({ mode: 'alter', table: t.name }); }}>修改表结构 (Alter Table)</div>
              <div className="ctx-item" data-testid="db-ctx-import-data" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); setImportDataModal({ schema: t.schema, table: t.name }); }}>导入 CSV / JSON 数据...</div>
              <div className="ctx-item" data-testid="db-ctx-schema-diff" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); setSchemaDiffModal({ table: t.name }); }}>表结构对比 (Schema Diff)...</div>
            </>
          )}
          <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); showDDL(t.schema, t.name); }}>查看建表 DDL</div>
          <div className="ctx-sep" />
          {!isRedis && (
            <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); openEntityGenerator(t.schema, t.name, 'java-mybatis-plus'); }}>生成 MyBatis-Plus / XML / JPA...</div>
          )}
          {!isNoSQL && (
            <>
              <div className="ctx-item" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); setSql(`SELECT COUNT(*) AS cnt FROM ${t.name};`); }}>生成 COUNT(*)</div>
              <div className="ctx-item" onClick={async () => {
                const { schema, name } = tableCtxMenu;
                setTableCtxMenu(null);
                const cols = await ensureColumnsForTable(schema, name);
                setSql(`SELECT ${cols.length ? cols.join(', ') : '*'} FROM ${name} LIMIT 100;`);
              }}>生成 SELECT 模板</div>
              <div className="ctx-item" onClick={async () => {
                const { schema, name } = tableCtxMenu;
                setTableCtxMenu(null);
                const cols = await ensureColumnsForTable(schema, name);
                setSql(`INSERT INTO ${name} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')});`);
              }}>生成 INSERT 模板</div>
              <div className="ctx-item" onClick={async () => {
                const { schema, name } = tableCtxMenu;
                setTableCtxMenu(null);
                const cols = await ensureColumnsForTable(schema, name);
                setSql(`UPDATE ${name} SET ${cols.slice(1).map((c: string) => `${c} = ?`).join(', ') || 'col = ?'} WHERE ${cols[0] || 'id'} = ?;`);
              }}>生成 UPDATE 模板</div>
              <div className="ctx-sep" />
              <div className="ctx-item" data-testid="db-ctx-rename-table" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); handleRenameTable(t.schema, t.name); }}>重命名表 (Rename)...</div>
              <div className="ctx-item" data-testid="db-ctx-dup-schema" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); handleDuplicateTable(t.schema, t.name, false); }}>复制表结构 (Duplicate)...</div>
              <div className="ctx-item" data-testid="db-ctx-dup-data" onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); handleDuplicateTable(t.schema, t.name, true); }}>复制表含数据 (Duplicate + Data)...</div>
              <div className="ctx-item" data-testid="db-ctx-truncate-table" style={{ color: 'var(--orange)' }} onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); handleTruncateTable(t.schema, t.name); }}>清空表数据 (Truncate)...</div>
              <div className="ctx-item" data-testid="db-ctx-drop-table" style={{ color: 'var(--red)' }} onClick={() => { const t = tableCtxMenu; setTableCtxMenu(null); handleDropTable(t.schema, t.name); }}>删除表 (Drop Table)...</div>
            </>
          )}
          <div className="ctx-sep" />
          <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(tableCtxMenu.name).catch(() => {}); setNotice(`已复制: ${tableCtxMenu.name}`); setTableCtxMenu(null); }}>复制表名</div>
          <div className="ctx-item" onClick={async () => {
            const { schema, name } = tableCtxMenu;
            setTableCtxMenu(null);
            const cols = await ensureColumnsForTable(schema, name);
            navigator.clipboard?.writeText(cols.join(', ')).catch(() => {});
            setNotice('已复制全部字段名');
          }}>复制全部字段名</div>
        </div>
      )}

      {/* Column Right-Click Context Menu */}
      {colCtxMenu && (
        <div
          className="context-menu"
          data-testid="db-column-context-menu"
          style={{ left: colCtxMenu.x, top: colCtxMenu.y, minWidth: 205 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(colCtxMenu.col.name).catch(() => {}); setNotice(`已复制字段名: ${colCtxMenu.col.name}`); setColCtxMenu(null); }}>
            复制字段名 ({colCtxMenu.col.name})
          </div>
          <div className="ctx-item" onClick={() => { const m = colCtxMenu; setColCtxMenu(null); setSql(`SELECT ${m.col.name} FROM ${m.table} LIMIT 100;`); }}>
            生成 SELECT {colCtxMenu.col.name}
          </div>
          <div className="ctx-item" onClick={() => { const m = colCtxMenu; setColCtxMenu(null); setSql(`SELECT * FROM ${m.table} WHERE ${m.col.name} = '';`); }}>
            生成 WHERE {colCtxMenu.col.name} = ...
          </div>
          {!isNoSQL && (
            <>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { const m = colCtxMenu; setColCtxMenu(null); setColStatsTarget({ schema: m.schema, table: m.table, column: m.col.name }); }}>
                列分布统计...
              </div>
              <div className="ctx-item" onClick={() => { const m = colCtxMenu; setColCtxMenu(null); setShowDesigner({ mode: 'alter', table: m.table }); }}>
                修改表结构 (Alter Table)...
              </div>
            </>
          )}
        </div>
      )}

      {/* SQL Console Tab Right-Click Context Menu */}
      {consoleTabCtxMenu && (
        <div
          className="context-menu"
          data-testid="db-console-tab-context-menu"
          style={{ left: consoleTabCtxMenu.x, top: consoleTabCtxMenu.y, minWidth: 185 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            onClick={async () => {
              const t = consoleTabCtxMenu.tab;
              setConsoleTabCtxMenu(null);
              const nextTitle = await showPrompt({
                title: '重命名 SQL 控制台',
                defaultValue: t.title,
                confirmText: '重命名',
              });
              if (nextTitle?.trim()) {
                setConsoles((prev) => prev.map((c) => (c.id === t.id ? { ...c, title: nextTitle.trim() } : c)));
              }
            }}
          >
            重命名控制台 (Rename)...
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const t = consoleTabCtxMenu.tab;
              setConsoleTabCtxMenu(null);
              const nid = `c-${Date.now()}`;
              setConsoles((prev) => [...prev, { id: nid, title: `${t.title} Copy`, sql: t.sql }]);
              setActiveConsoleId(nid);
            }}
          >
            复制控制台 (Duplicate)
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const t = consoleTabCtxMenu.tab;
              setConsoleTabCtxMenu(null);
              setConsoles((prev) => prev.map((c) => (c.id === t.id ? { ...c, sql: '' } : c)));
            }}
          >
            清空 SQL 内容
          </div>
          {consoles.length > 1 && (
            <>
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { const id = consoleTabCtxMenu.tab.id; setConsoleTabCtxMenu(null); closeConsoleTab(id); }}>
                关闭此控制台
              </div>
              <div
                className="ctx-item"
                onClick={() => {
                  const keep = consoleTabCtxMenu.tab;
                  setConsoleTabCtxMenu(null);
                  setConsoles([keep]);
                  setActiveConsoleId(keep.id);
                }}
              >
                关闭其他控制台
              </div>
            </>
          )}
        </div>
      )}

      {/* Cell / Row Right-Click Context Menu */}
      {cellCtxMenu && activeResultObj?.isSelect && displayedRows[cellCtxMenu.rowIdx] && (() => {
        const row = displayedRows[cellCtxMenu.rowIdx];
        const colName = activeResultObj.columns[cellCtxMenu.colIdx];
        const cellVal = row[cellCtxMenu.colIdx];
        return (
          <div className="context-menu" data-testid="db-cell-context-menu" style={{ left: cellCtxMenu.x, top: cellCtxMenu.y, minWidth: 210 }} onClick={(e) => e.stopPropagation()}>
            <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(cellVal === null ? 'NULL' : String(cellVal)).catch(() => {}); setNotice('已复制单元格值'); setCellCtxMenu(null); }}>复制单元格值</div>
            <div className="ctx-item" onClick={() => { copyRowJSON(row); setCellCtxMenu(null); }}>复制整行为 JSON</div>
            <div className="ctx-item" onClick={() => { copyRowInsert(row); setCellCtxMenu(null); }}>复制整行为 INSERT SQL</div>
            <div className="ctx-item" onClick={() => { copyColumnInClause(cellCtxMenu.colIdx); setCellCtxMenu(null); }}>复制该列 IN (...) 条件</div>
            {selectedTable && !isNoSQL && (
              <>
                <div className="ctx-sep" />
                <div className="ctx-item" data-testid="db-cell-ctx-stats" onClick={() => { setColStatsTarget({ schema: selectedTable.schema, table: selectedTable.name, column: colName }); setCellCtxMenu(null); }}>
                  列分布统计 ({colName})...
                </div>
                <div className="ctx-item" onClick={() => {
                  const cond = cellVal === null ? `${colName} IS NULL` : `${colName} = '${String(cellVal).replace(/'/g, "''")}'`;
                  setWhereClause(cond);
                  setCellCtxMenu(null);
                  runPagedTableSelect(0, cond);
                }}>按此值过滤 (=)</div>
                <div className="ctx-item" onClick={() => { setCellCtxMenu(null); updateCellValue(cellCtxMenu.rowIdx, cellCtxMenu.colIdx, null); }}>设为 NULL</div>
                <div className="ctx-item" onClick={() => { setCellCtxMenu(null); openVisualRowForm('clone', row); }}>克隆此行</div>
                <div className="ctx-item" style={{ color: 'var(--red)' }} onClick={() => { setCellCtxMenu(null); deleteRowConfirmed(row); }}>删除此行</div>
              </>
            )}
          </div>
        );
      })()}

      {/* Project Config Datasource Radar Modal */}
      {scanModal && (
        <div className="modal-backdrop" onClick={() => setScanModal(null)}>
          <div className="modal-box" data-testid="db-scan-modal" style={{ width: 620, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Radar size={13.5} color="var(--cyan)" /> 工程数据源扫描结果 ({scanModal.items.length})
              </span>
              <button className="btn btn-ghost btn-sm" onClick={() => setScanModal(null)}>✕</button>
            </div>
            <div style={{ padding: 12, maxHeight: '60vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 7 }}>
              {scanModal.items.map((it, idx) => (
                <div key={idx} style={{ padding: '8px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="pill pill-blue">{String(it.config?.driver || '').toUpperCase()}</span>
                      <span style={{ fontWeight: 600, fontSize: 12 }}>{it.config?.name}</span>
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {it.config?.driver === 'sqlite' ? it.config?.database : `${it.config?.host}:${it.config?.port}/${it.config?.database || ''}`}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 1 }}>{it.source}</div>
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
              <span>{rowFormModal.mode === 'clone' ? '克隆行' : '插入新行'} — {rowFormModal.table}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setRowFormModal(null)}>✕</button>
            </div>
            <div style={{ padding: 12, maxHeight: '60vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(columnsMap[rowFormModal.table] || []).map((c: any) => (
                <div key={c.name} style={{ display: 'grid', gridTemplateColumns: '150px 1fr auto', gap: 8, alignItems: 'center' }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: 11.5, fontWeight: c.primaryKey ? 700 : 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {c.primaryKey ? 'PK ' : ''}{c.name}
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{c.type}</div>
                  </div>
                  <input
                    className="input mono"
                    disabled={rowFormModal.nulls[c.name]}
                    placeholder={rowFormModal.nulls[c.name] ? 'NULL' : (c.defaultVal || '')}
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
            <div className="modal-footer">
              <button className="btn btn-sm" onClick={() => setRowFormModal(null)}>取消</button>
              <button className="btn btn-primary btn-sm" data-testid="db-row-form-submit-btn" onClick={submitVisualRowForm}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 3-Tab Connection Modal */}
      <DbConnectionModal
        open={showAdd}
        workspaceRoot={workspaceRoot}
        initialForm={connInitialForm}
        onClose={() => setShowAdd(false)}
        onSaved={async (saved) => {
          await loadConnections();
          setActiveId(saved.id);
          setShowAdd(false);
        }}
      />

      {/* Visual Table Designer */}
      {showDesigner && activeId && (
        <TableDesignerModal
          connectionId={activeId}
          driver={activeDriver}
          schema={activeConn?.database || ''}
          mode={showDesigner.mode}
          initialTable={showDesigner.table}
          onClose={() => setShowDesigner(null)}
          onExecuted={async (tbl) => {
            setShowDesigner(null);
            await loadSchema(activeId);
            setNotice(`表 ${tbl} 结构已更新`);
          }}
        />
      )}

      {/* Server Monitor */}
      {showMonitor && activeId && (
        <ServerMonitorModal
          connectionId={activeId}
          connName={activeConn?.name || activeId}
          onClose={() => setShowMonitor(false)}
        />
      )}

      {/* SQL Dump / Import */}
      {showDump && activeId && (
        <SqlDumpImportModal
          connectionId={activeId}
          onClose={() => setShowDump(false)}
          onImported={() => loadSchema(activeId)}
          onOpenInEditor={onOpenGeneratedCode}
        />
      )}

      {/* Schema-to-Code Generator Modal */}
      {genModal && (
        <div className="modal-backdrop" onClick={() => setGenModal(null)}>
          <div className="modal-box" data-testid="db-gen-modal" style={{ width: 820, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Code2 size={13.5} color="var(--accent-text)" /> 代码生成 — <span className="pill pill-blue">{genModal.table}</span>
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn btn-sm" onClick={() => { navigator.clipboard.writeText(genModal.code); setNotice(`已复制 ${genModal.filename}`); }}>
                  <Copy size={12} /> 复制
                </button>
                {onOpenGeneratedCode && (
                  <button className="btn btn-primary btn-sm" onClick={() => { onOpenGeneratedCode(genModal.filename, genModal.code, genModal.language); setGenModal(null); }}>
                    在编辑器打开
                  </button>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => setGenModal(null)}>✕</button>
              </div>
            </div>
            <div style={{ padding: '7px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-toolbar)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <div className="segmented">
                {CODE_TARGETS.map((t) => (
                  <button key={t.id} data-testid={`db-gen-target-${t.id}`} className={`seg-btn ${genModal.target === t.id ? 'active' : ''}`} onClick={() => openEntityGenerator(genModal.schema, genModal.table, t.id, genModal.packageName)}>
                    {t.label}
                  </button>
                ))}
              </div>
              {(genModal.target.startsWith('java') || genModal.target === 'mybatis-xml' || genModal.target === 'go-struct') && (
                <input
                  className="input mono"
                  style={{ width: 170, marginLeft: 'auto', height: 26 }}
                  placeholder="Package"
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
          <div className="modal-box" data-testid="db-export-modal" style={{ width: 680 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span>{ddlModal?.title || exportModal?.title}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {ddlModal && onSendToCompare && (
                  <button className="btn btn-sm" onClick={() => { onSendToCompare(ddlModal.ddl, ddlModal.title); setDdlModal(null); }}>
                    <GitCompare size={12} color="var(--cyan)" /> 对比
                  </button>
                )}
                {exportModal && (
                  <button className="btn btn-primary btn-sm" data-testid="db-export-download-btn" onClick={downloadExportFile}>
                    <Download size={12} /> 下载文件
                  </button>
                )}
                <button className="btn btn-sm" onClick={() => navigator.clipboard.writeText(ddlModal?.ddl || exportModal?.content || '')}>复制</button>
                <button className="btn btn-ghost btn-sm" onClick={() => { setDdlModal(null); setExportModal(null); }}>关闭</button>
              </div>
            </div>
            <pre className="mono selectable" style={{ padding: 14, overflow: 'auto', maxHeight: '65vh', fontSize: 12, margin: 0, background: 'var(--bg-editor)' }}>
              {ddlModal?.ddl || exportModal?.content}
            </pre>
          </div>
        </div>
      )}

      {/* CSV / JSON Data Import Modal */}
      {importDataModal && activeId && (
        <DataImportModal
          connectionId={activeId}
          schema={importDataModal.schema}
          table={importDataModal.table}
          onClose={() => setImportDataModal(null)}
          onImported={async (inserted) => {
            const tbl = importDataModal.table;
            const sch = importDataModal.schema;
            setImportDataModal(null);
            setNotice(`已成功向表 ${tbl} 导入 ${inserted} 条数据`);
            await inspectTable(sch, tbl, 'TABLE', false);
          }}
        />
      )}

      {/* Cross-Table / Cross-DB Schema Diff & Migration SQL Modal */}
      {schemaDiffModal && activeId && (
        <SchemaDiffModal
          connections={connections}
          defaultSourceId={activeId}
          defaultSourceTable={schemaDiffModal.table || ''}
          onClose={() => setSchemaDiffModal(null)}
          onLoadMigrationSql={(migSql) => {
            setSql(migSql);
            setNotice('已将迁移 SQL 载入控制台');
          }}
        />
      )}

      {/* Global Cross-Table Data Search Modal */}
      {showGlobalSearch && activeId && (
        <GlobalDataSearchModal
          connectionId={activeId}
          onClose={() => setShowGlobalSearch(false)}
          onJumpToTable={(tbl, kw) => {
            setRowFilter(kw);
            inspectTable('', tbl, 'TABLE', false);
          }}
        />
      )}

      {/* Column Quick Statistics Modal */}
      {colStatsTarget && activeId && (
        <ColumnStatsModal
          connectionId={activeId}
          schema={colStatsTarget.schema}
          table={colStatsTarget.table}
          column={colStatsTarget.column}
          onClose={() => setColStatsTarget(null)}
          onFilterByValue={(col, val) => {
            const cond = val === 'NULL' ? `${col} IS NULL` : `${col} = '${val.replace(/'/g, "''")}'`;
            setWhereClause(cond);
            runPagedTableSelect(0, cond);
          }}
        />
      )}

      {/* Searchable Query History Drawer */}
      {showHistoryDrawer && (
        <QueryHistoryDrawer
          entries={historyEntries}
          onClose={() => setShowHistoryDrawer(false)}
          onLoad={(q) => setSql(q)}
          onRun={(q) => { setSql(q); runQuery(q); }}
          onClear={() => { setHistoryEntries([]); setHistory([]); }}
        />
      )}
    </div>
  );
});
