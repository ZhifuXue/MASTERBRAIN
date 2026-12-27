import React, { useEffect, useRef, useState } from 'react';
import {
  Copy, Database, FolderOpen, KeyRound, Lock, RefreshCw, Shield, Sliders, X,
} from 'lucide-react';
import { api } from '../../../api/client';

export const DB_ENGINES = [
  { id: 'mysql', label: 'MySQL', defaultPort: 3306, defaultUser: 'root', defaultDb: '', defaultName: 'Local MySQL', color: '#4ea1ff' },
  { id: 'redis', label: 'Redis', defaultPort: 6379, defaultUser: '', defaultDb: '0', defaultName: 'Local Redis', color: '#ff6477' },
  { id: 'elasticsearch', label: 'Elasticsearch', defaultPort: 9200, defaultUser: '', defaultDb: '', defaultName: 'Local Elasticsearch', color: '#38d39f' },
  { id: 'postgres', label: 'PostgreSQL', defaultPort: 5432, defaultUser: 'postgres', defaultDb: '', defaultName: 'Local PostgreSQL', color: '#7ea6ff' },
  { id: 'sqlite', label: 'SQLite', defaultPort: 0, defaultUser: '', defaultDb: '', defaultName: 'Local SQLite', color: '#f5b95f' },
] as const;

export interface ConnectionFormState {
  id: string;
  name: string;
  driver: string;
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  sslMode: string;
  sslCaPath: string;
  sslCertPath: string;
  sslKeyPath: string;
  timezone: string;
  charset: string;
  timeoutSec: number;
  params: string;
  envTag: string;
  sshEnabled: boolean;
  sshHost: string;
  sshPort: number;
  sshUser: string;
  sshKeyPath: string;
  readOnly: boolean;
}

interface DbConnectionModalProps {
  open: boolean;
  workspaceRoot: string;
  initialForm: ConnectionFormState;
  onClose: () => void;
  onSaved: (saved: any) => void;
}

export const DbConnectionModal: React.FC<DbConnectionModalProps> = ({
  open,
  workspaceRoot,
  initialForm,
  onClose,
  onSaved,
}) => {
  const [form, setForm] = useState<ConnectionFormState>(initialForm);
  const [tab, setTab] = useState<'general' | 'ssh-ssl' | 'options'>('general');
  const [pasteUrl, setPasteUrl] = useState('');
  const [urlParseMsg, setUrlParseMsg] = useState('');
  const [urlEditing, setUrlEditing] = useState(false);
  const [testMsg, setTestMsg] = useState('');
  const [testOk, setTestOk] = useState(false);
  const [testing, setTesting] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probedDbs, setProbedDbs] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const urlSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (open) {
      setForm(initialForm);
      setTab('general');
      setPasteUrl('');
      setUrlParseMsg('');
      setTestMsg('');
      setTestOk(false);
      setProbedDbs([]);
      setUrlEditing(false);
    }
  }, [open, initialForm]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Bidirectional sync: editing structured fields updates the canonical JDBC URL bar live
  useEffect(() => {
    if (!open || urlEditing) return;
    if (urlSyncTimer.current) clearTimeout(urlSyncTimer.current);
    urlSyncTimer.current = setTimeout(() => {
      api<{ url: string }>('/api/db/build-url', {
        method: 'POST',
        body: JSON.stringify(form),
      })
        .then((r) => {
          if (r?.url && !urlEditing) setPasteUrl(r.url);
        })
        .catch(() => {});
    }, 60);
    return () => {
      if (urlSyncTimer.current) clearTimeout(urlSyncTimer.current);
    };
  }, [
    open, urlEditing, form.driver, form.host, form.port, form.database,
    form.sslMode, form.timezone, form.charset, form.params,
  ]);

  if (!open) return null;

  const selectEnginePreset = (drv: string) => {
    const spec = DB_ENGINES.find((e) => e.id === drv) || DB_ENGINES[0];
    setUrlEditing(false);
    setForm((prev) => ({
      ...prev,
      driver: spec.id,
      port: spec.defaultPort,
      username: spec.defaultUser,
      database: spec.id === 'redis'
        ? (prev.driver === 'redis' ? prev.database : '0')
        : (prev.driver === spec.id ? prev.database : spec.defaultDb),
      sslMode: spec.id === 'elasticsearch' && prev.sslMode === 'require' ? 'require' : 'disable',
      name: prev.id ? prev.name : spec.defaultName,
    }));
    setProbedDbs([]);
  };

  const applyParsedUrl = (rawInput: string) => {
    const raw = rawInput
      .replace(/&amp;/gi, '&')
      .replace(/\\:/g, ':')
      .replace(/\\=/g, '=')
      .trim();
    if (!raw) {
      setUrlParseMsg('');
      return;
    }

    // Immediate optimistic client parse for crisp zero-latency form fill
    const unquoted = raw
      .replace(/^(?:spring\.datasource(?:\.[\w.-]+)?\.url|jdbc-url|jdbcUrl|url)\s*[:=]\s*/i, '')
      .replace(/^["']|["']$/g, '')
      .replace(/\$\{[A-Za-z0-9_.\-]+:-?([^}]*)\}/g, '$1');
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
      setUrlParseMsg('已解析 MySQL DSN');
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
        setUrlParseMsg('已解析 SQLite 路径');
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
            const tz = u.searchParams.get('serverTimezone') || u.searchParams.get('timezone') || '';
            const cs = u.searchParams.get('characterEncoding') || u.searchParams.get('charset') || '';
            const qSsl = (u.searchParams.get('sslmode') || u.searchParams.get('sslMode') || '').toLowerCase();
            if (qSsl === 'skip-verify') sslMode = 'skip-verify';
            else if (qSsl === 'preferred') sslMode = 'preferred';
            else if (qSsl === 'required' || qSsl === 'require' || u.searchParams.get('useSSL') === 'true') sslMode = 'require';
            else if (qSsl === 'verify_identity' || qSsl === 'verify-full') sslMode = 'verify-full';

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
              sslMode,
              timezone: tz || prev.timezone,
              charset: cs || prev.charset,
              name: driver === 'redis'
                ? `Redis · ${host}:${port}/db${database || '0'}`
                : (database ? `${label} · ${database}@${host}` : `${label} · ${host}:${port}`),
            }));
            setUrlParseMsg(`已填充 ${label}`);
          }
        } catch {}
      }
    }

    // Authoritative backend parser for multi-line YAML/XML/properties, special passwords, p6spy, replication, address=()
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
            timezone: parsed.timezone || prev.timezone,
            charset: parsed.charset || prev.charset,
            params: parsed.params ?? prev.params,
          }));
          setUrlParseMsg(`已识别 ${String(parsed.driver).toUpperCase()}`);
        }
      })
      .catch(() => {});
  };

  const handleTest = async () => {
    setTesting(true);
    setTestMsg('');
    try {
      const r = await api<{ ok?: boolean; version: string; latencyMs?: number }>('/api/db/test', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setTestOk(true);
      setTestMsg(`已连接: ${r.version}${typeof r.latencyMs === 'number' ? ` (${r.latencyMs}ms)` : ''}`);
    } catch (e: any) {
      setTestOk(false);
      setTestMsg(`连接失败: ${e.message}`);
    } finally {
      setTesting(false);
    }
  };

  const handleProbeDatabases = async () => {
    setProbing(true);
    setTestMsg('');
    try {
      const r = await api<{ databases: string[]; version: string; latencyMs: number }>('/api/db/probe-databases', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      const list = r.databases || [];
      setProbedDbs(list);
      setTestOk(true);
      setTestMsg(`已读取 ${list.length} 个库 · ${r.version} (${r.latencyMs}ms)`);
      if (!form.database && list.length > 0 && form.driver !== 'redis') {
        setForm((prev) => ({ ...prev, database: list[0] }));
      }
    } catch (e: any) {
      setTestOk(false);
      setTestMsg(`探测失败: ${e.message}`);
    } finally {
      setProbing(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await api<any>('/api/db/connections', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      onSaved(saved);
    } catch (e: any) {
      setTestOk(false);
      setTestMsg(`保存失败: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const browseFile = async (field: 'database' | 'sslCaPath' | 'sslCertPath' | 'sslKeyPath' | 'sshKeyPath') => {
    if (window.jetlite?.openFileDialog) {
      const picked = await window.jetlite.openFileDialog();
      if (picked) setForm((prev) => ({ ...prev, [field]: picked }));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="db-conn-modal" style={{ width: 600, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
            <Database size={14} color="var(--accent-text)" />
            {form.id ? '编辑数据源' : '新建数据源'}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭"><X size={14} /></button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          {/* Clean Single-Line Engine Pills — MySQL #1 */}
          <div data-testid="db-engine-pills" style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 6 }}>
            {DB_ENGINES.map((eng) => {
              const selected = form.driver === eng.id;
              return (
                <button
                  key={eng.id}
                  type="button"
                  data-testid={`db-engine-pill-${eng.id}`}
                  onClick={() => selectEnginePreset(eng.id)}
                  style={{
                    height: 30,
                    borderRadius: 6,
                    border: `1px solid ${selected ? eng.color : 'var(--border-strong)'}`,
                    background: selected ? 'var(--bg-active-soft)' : 'var(--bg-input)',
                    color: selected ? eng.color : 'var(--text-primary)',
                    fontSize: 11.5,
                    fontWeight: selected ? 600 : 500,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {eng.label}
                </button>
              );
            })}
          </div>

          {/* Bidirectional JDBC / URL Sync Bar */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="form-label" style={{ width: 34, flexShrink: 0 }}>URL</span>
            <input
              className="input mono"
              data-testid="db-paste-url-input"
              style={{ flex: 1, fontSize: 11.5 }}
              placeholder={
                form.driver === 'redis'
                  ? 'redis://:pass@127.0.0.1:6379/0'
                  : form.driver === 'elasticsearch'
                    ? 'es://elastic:pass@127.0.0.1:9200'
                    : 'jdbc:mysql://host:3306/db 或粘贴 YAML / XML 配置块'
              }
              value={pasteUrl}
              onFocus={() => setUrlEditing(true)}
              onBlur={() => setTimeout(() => setUrlEditing(false), 180)}
              onPaste={(e) => {
                const clip = e.clipboardData.getData('text');
                if (clip && clip.includes('\n')) {
                  e.preventDefault();
                  setPasteUrl(clip.replace(/\r?\n/g, ' ; '));
                  applyParsedUrl(clip);
                }
              }}
              onChange={(e) => {
                setUrlEditing(true);
                setPasteUrl(e.target.value);
                applyParsedUrl(e.target.value);
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              data-testid="db-copy-url-btn"
              title="复制标准连接 URL"
              onClick={() => {
                navigator.clipboard?.writeText(pasteUrl).catch(() => {});
                setUrlParseMsg('已复制 URL');
              }}
            >
              <Copy size={12} />
            </button>
            {urlParseMsg && (
              <span style={{ fontSize: 11, color: 'var(--green-bright)', whiteSpace: 'nowrap', flexShrink: 0 }}>{urlParseMsg}</span>
            )}
          </div>

          {/* IntelliJ DataGrip 3-Tab Switcher */}
          <div className="segmented" style={{ width: 'fit-content' }}>
            <button
              type="button"
              data-testid="db-conn-tab-general"
              className={`seg-btn ${tab === 'general' ? 'active' : ''}`}
              onClick={() => setTab('general')}
            >
              <Database size={11.5} /> 常规
            </button>
            <button
              type="button"
              data-testid="db-conn-tab-ssh-ssl"
              className={`seg-btn ${tab === 'ssh-ssl' ? 'active' : ''}`}
              onClick={() => setTab('ssh-ssl')}
            >
              <Shield size={11.5} /> SSH / SSL
            </button>
            <button
              type="button"
              data-testid="db-conn-tab-options"
              className={`seg-btn ${tab === 'options' ? 'active' : ''}`}
              onClick={() => setTab('options')}
            >
              <Sliders size={11.5} /> 高级参数
            </button>
          </div>

          {/* TAB 1: General */}
          {tab === 'general' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1.2fr 0.7fr', gap: 8 }}>
                <label className="form-field">
                  <span className="form-label">驱动引擎</span>
                  <select className="select" data-testid="db-driver-select" value={form.driver} onChange={(e) => selectEnginePreset(e.target.value)}>
                    <option value="mysql">MySQL / MariaDB</option>
                    <option value="redis">Redis</option>
                    <option value="elasticsearch">Elasticsearch</option>
                    <option value="postgres">PostgreSQL</option>
                    <option value="sqlite">SQLite 3</option>
                  </select>
                </label>

                <label className="form-field">
                  <span className="form-label">连接名称</span>
                  <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </label>

                <label className="form-field">
                  <span className="form-label">环境标签</span>
                  <select className="select" data-testid="db-env-tag-select" value={form.envTag} onChange={(e) => setForm({ ...form, envTag: e.target.value })}>
                    <option value="">默认</option>
                    <option value="dev">Dev</option>
                    <option value="test">Test</option>
                    <option value="stage">Stage</option>
                    <option value="prod">Prod</option>
                  </select>
                </label>
              </div>

              {form.driver !== 'sqlite' && (
                <div style={{ display: 'grid', gridTemplateColumns: '2.2fr 0.8fr', gap: 8 }}>
                  <label className="form-field">
                    <span className="form-label">{form.driver === 'elasticsearch' ? '节点地址' : '主机'}</span>
                    <input className="input mono" data-testid="db-host-input" value={form.host} onChange={(e) => { setUrlEditing(false); setForm({ ...form, host: e.target.value }); }} />
                  </label>
                  <label className="form-field">
                    <span className="form-label">端口</span>
                    <input className="input mono" data-testid="db-port-input" type="number" value={form.port} onChange={(e) => { setUrlEditing(false); setForm({ ...form, port: Number(e.target.value) }); }} />
                  </label>
                </div>
              )}

              <div className="form-field">
                <span className="form-label">
                  {form.driver === 'sqlite' ? 'SQLite 文件路径' : form.driver === 'redis' ? 'DB 索引 (0-15)' : form.driver === 'elasticsearch' ? '默认索引 (可选)' : '数据库 / Schema'}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input mono"
                    data-testid="db-database-input"
                    style={{ flex: 1 }}
                    placeholder={form.driver === 'sqlite' ? `${workspaceRoot || '/tmp'}/app.db` : form.driver === 'redis' ? '0' : '可留空浏览全部库'}
                    value={form.database}
                    onChange={(e) => { setUrlEditing(false); setForm({ ...form, database: e.target.value }); }}
                  />
                  {form.driver === 'sqlite' ? (
                    <button type="button" className="btn btn-sm" onClick={() => browseFile('database')}>
                      <FolderOpen size={12} /> 浏览
                    </button>
                  ) : form.driver !== 'elasticsearch' ? (
                    <button type="button" className="btn btn-sm" data-testid="db-probe-dbs-btn" disabled={probing} onClick={handleProbeDatabases} title="免保存探测服务器上的可用数据库列表">
                      <RefreshCw size={12} className={probing ? 'spin' : ''} /> 刷新库
                    </button>
                  ) : null}
                </div>
                {probedDbs.length > 0 && (
                  <select
                    className="select mono"
                    data-testid="db-probed-db-select"
                    style={{ marginTop: 4 }}
                    value={form.database}
                    onChange={(e) => { setUrlEditing(false); setForm({ ...form, database: e.target.value }); }}
                  >
                    <option value="">-- 选择探测到的库 ({probedDbs.length}) --</option>
                    {probedDbs.map((d) => (
                      <option key={d} value={d}>{form.driver === 'redis' ? `db${d}` : d}</option>
                    ))}
                  </select>
                )}
              </div>

              {form.driver !== 'sqlite' && (
                <div className="form-grid-2">
                  <label className="form-field">
                    <span className="form-label">用户名</span>
                    <input className="input mono" data-testid="db-user-input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
                  </label>
                  <label className="form-field">
                    <span className="form-label">密码</span>
                    <input className="input mono" data-testid="db-pass-input" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                  </label>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: SSH Tunnel & SSL / TLS */}
          {tab === 'ssh-ssl' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ padding: 10, borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="db-ssh-enable-checkbox"
                    checked={form.sshEnabled}
                    onChange={(e) => setForm({ ...form, sshEnabled: e.target.checked })}
                    style={{ accentColor: 'var(--accent)' }}
                  />
                  <KeyRound size={12.5} color="var(--cyan)" /> 启用 SSH 跳板机隧道
                </label>
                {form.sshEnabled && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 0.8fr 1fr', gap: 8 }}>
                      <label className="form-field">
                        <span className="form-label">SSH 主机</span>
                        <input className="input mono" data-testid="db-ssh-host-input" placeholder="bastion.example.com" value={form.sshHost} onChange={(e) => setForm({ ...form, sshHost: e.target.value })} />
                      </label>
                      <label className="form-field">
                        <span className="form-label">端口</span>
                        <input className="input mono" data-testid="db-ssh-port-input" type="number" value={form.sshPort || 22} onChange={(e) => setForm({ ...form, sshPort: Number(e.target.value) })} />
                      </label>
                      <label className="form-field">
                        <span className="form-label">SSH 用户</span>
                        <input className="input mono" data-testid="db-ssh-user-input" placeholder="root" value={form.sshUser} onChange={(e) => setForm({ ...form, sshUser: e.target.value })} />
                      </label>
                    </div>
                    <div className="form-field">
                      <span className="form-label">私钥路径 (可选)</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input className="input mono" data-testid="db-ssh-key-input" style={{ flex: 1 }} placeholder="~/.ssh/id_rsa" value={form.sshKeyPath} onChange={(e) => setForm({ ...form, sshKeyPath: e.target.value })} />
                        <button type="button" className="btn btn-sm" onClick={() => browseFile('sshKeyPath')}><FolderOpen size={12} /></button>
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div style={{ padding: 10, borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                  <Lock size={12.5} color="var(--green-bright)" /> SSL / TLS 加密
                </div>
                <label className="form-field">
                  <span className="form-label">SSL 模式</span>
                  <select className="select" data-testid="db-ssl-mode-select" value={form.sslMode || 'disable'} onChange={(e) => { setUrlEditing(false); setForm({ ...form, sslMode: e.target.value }); }}>
                    <option value="disable">禁用 (disable)</option>
                    <option value="preferred">优先加密 (preferred)</option>
                    <option value="skip-verify">加密 · 跳过证书校验 (skip-verify)</option>
                    <option value="require">强制加密 (require)</option>
                    <option value="verify-full">严格校验证书 (verify-full)</option>
                  </select>
                </label>
                <div className="form-grid-2">
                  <label className="form-field">
                    <span className="form-label">CA 证书路径</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <input className="input mono" data-testid="db-ssl-ca-input" style={{ flex: 1 }} placeholder="ca.pem" value={form.sslCaPath} onChange={(e) => setForm({ ...form, sslCaPath: e.target.value })} />
                      <button type="button" className="btn btn-sm" onClick={() => browseFile('sslCaPath')}><FolderOpen size={12} /></button>
                    </div>
                  </label>
                  <label className="form-field">
                    <span className="form-label">客户端证书</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <input className="input mono" data-testid="db-ssl-cert-input" style={{ flex: 1 }} placeholder="client-cert.pem" value={form.sslCertPath} onChange={(e) => setForm({ ...form, sslCertPath: e.target.value })} />
                      <button type="button" className="btn btn-sm" onClick={() => browseFile('sslCertPath')}><FolderOpen size={12} /></button>
                    </div>
                  </label>
                </div>
                <label className="form-field">
                  <span className="form-label">客户端私钥</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input className="input mono" data-testid="db-ssl-key-input" style={{ flex: 1 }} placeholder="client-key.pem" value={form.sslKeyPath} onChange={(e) => setForm({ ...form, sslKeyPath: e.target.value })} />
                    <button type="button" className="btn btn-sm" onClick={() => browseFile('sslKeyPath')}><FolderOpen size={12} /></button>
                  </div>
                </label>
              </div>
            </div>
          )}

          {/* TAB 3: Advanced Driver Options */}
          {tab === 'options' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.7fr', gap: 8 }}>
                <label className="form-field">
                  <span className="form-label">时区 (Timezone)</span>
                  <select className="select mono" data-testid="db-timezone-select" value={form.timezone} onChange={(e) => { setUrlEditing(false); setForm({ ...form, timezone: e.target.value }); }}>
                    <option value="">默认 (UTC)</option>
                    <option value="Asia/Shanghai">Asia/Shanghai</option>
                    <option value="Asia/Tokyo">Asia/Tokyo</option>
                    <option value="UTC">UTC</option>
                    <option value="America/New_York">America/New_York</option>
                    <option value="Local">Local</option>
                  </select>
                </label>
                <label className="form-field">
                  <span className="form-label">字符集 (Charset)</span>
                  <select className="select mono" data-testid="db-charset-select" value={form.charset} onChange={(e) => { setUrlEditing(false); setForm({ ...form, charset: e.target.value }); }}>
                    <option value="">默认</option>
                    <option value="utf8mb4">utf8mb4</option>
                    <option value="utf8">utf8</option>
                    <option value="gbk">gbk</option>
                    <option value="latin1">latin1</option>
                  </select>
                </label>
                <label className="form-field">
                  <span className="form-label">超时 (秒)</span>
                  <input className="input mono" data-testid="db-timeout-input" type="number" min={1} max={120} value={form.timeoutSec || 10} onChange={(e) => setForm({ ...form, timeoutSec: Number(e.target.value) })} />
                </label>
              </div>
              <label className="form-field">
                <span className="form-label">自定义驱动参数 (Query Params)</span>
                <input
                  className="input mono"
                  data-testid="db-params-input"
                  placeholder="例如: sql_mode=STRICT_TRANS_TABLES&interpolateParams=true"
                  value={form.params}
                  onChange={(e) => { setUrlEditing(false); setForm({ ...form, params: e.target.value }); }}
                />
              </label>
            </div>
          )}

          {testMsg && (
            <div data-testid="db-test-conn-msg" style={{ fontSize: 11.5, color: testOk ? 'var(--green-bright)' : 'var(--red)', padding: '5px 8px', borderRadius: 6, background: testOk ? 'var(--green-soft)' : 'var(--red-soft)' }}>
              {testMsg}
            </div>
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input type="checkbox" checked={form.readOnly} onChange={(e) => setForm({ ...form, readOnly: e.target.checked })} style={{ accentColor: 'var(--accent)' }} />
            只读保护
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" data-testid="db-test-conn-btn" disabled={testing} onClick={handleTest}>
              {testing ? '测试中...' : '测试连接'}
            </button>
            <button type="button" className="btn btn-primary btn-sm" data-testid="db-save-conn-btn" disabled={saving} onClick={handleSave}>
              {saving ? '保存中...' : '保存并连接'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
