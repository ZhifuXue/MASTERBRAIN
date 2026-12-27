import React, { useEffect, useState } from 'react';
import {
  Puzzle, Upload, Send, Wrench, Palette, Code2, ShieldCheck,
  RefreshCw, CheckCircle2, AlertCircle, FolderOpen, Layers, Package, Trash2
} from 'lucide-react';
import { api } from '../../api/client';
import { ImportedTheme, LiveTemplate } from '../../types';

interface PluginsHttpPanelProps {
  ideaInfo: any;
  ecosystem?: any;
  initialTab?: 'plugins' | 'doctor' | 'http' | 'devtools';
  importedThemes: ImportedTheme[];
  liveTemplates: LiveTemplate[];
  pluginRefreshKey?: number;
  onThemeImported: (t: ImportedTheme) => void;
  onSelectTheme: (themeId: string) => void;
  onOpenFolder?: (dir: string) => void;
  onOpenMigrate?: (tab?: 'auto' | 'manual' | 'marketplace') => void;
  onMigrated?: (res: { report: any; state: any }) => void;
  onPluginsChanged?: () => void;
  onOpenPluginToolWindow?: (pluginId: string) => void;
  onReloadIdea?: () => void;
}

export const PluginsHttpPanel: React.FC<PluginsHttpPanelProps> = React.memo(({
  ideaInfo,
  ecosystem,
  initialTab,
  importedThemes,
  liveTemplates,
  pluginRefreshKey,
  onThemeImported,
  onSelectTheme,
  onOpenFolder,
  onOpenMigrate,
  onMigrated,
  onPluginsChanged,
  onOpenPluginToolWindow,
  onReloadIdea,
}) => {
  const [tab, setTab] = useState<'plugins' | 'doctor' | 'http' | 'devtools'>(initialTab || 'plugins');
  const [plugins, setPlugins] = useState<any[]>([]);
  const [doctor, setDoctor] = useState<any>(null);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [importMsg, setImportMsg] = useState('');

  // IntelliJ .http Client state + http-client.env.json environments
  const [httpRaw, setHttpRaw] = useState(
`@baseUrl = https://httpbin.org

GET {{baseUrl}}/get
Accept: application/json
`);
  const [httpEnvs, setHttpEnvs] = useState<string[]>([]);
  const [httpEnvName, setHttpEnvName] = useState('');
  const [httpResp, setHttpResp] = useState<any>(null);
  const [httpBusy, setHttpBusy] = useState(false);

  // DevTools state
  const [devIn, setDevIn] = useState('{"hello":"JetLite","fast":true}');
  const [devOut, setDevOut] = useState('');

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const loadPlugins = async () => {
    try {
      const list = await api<any[]>('/api/jetbrains/plugins');
      setPlugins(list || []);
    } catch {}
  };

  const loadHttpEnvs = async () => {
    try {
      const r = await api<{ environments?: string[] }>('/api/jetbrains/http-envs');
      const envs = r?.environments || [];
      setHttpEnvs(envs);
      if (envs.length > 0 && !httpEnvName) setHttpEnvName(envs[0]);
    } catch {}
  };

  const runDoctor = async () => {
    setDoctorBusy(true);
    try {
      const rep = await api<any>('/api/system/doctor');
      setDoctor(rep);
    } catch {}
    finally {
      setDoctorBusy(false);
    }
  };

  useEffect(() => { loadPlugins(); }, [pluginRefreshKey]);
  useEffect(() => {
    if (tab === 'doctor' && !doctor) runDoctor();
    if (tab === 'http') loadHttpEnvs();
  }, [tab]);

  const handlePackageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportMsg('正在解析并安装插件/主题/配置包...');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api<{ report: any; state: any }>('/api/plugins/install-file', { method: 'POST', body: fd });
      if (res.report?.importedThemes?.length) {
        res.report.importedThemes.forEach((t: ImportedTheme) => onThemeImported(t));
        onSelectTheme(res.report.importedThemes[0].id);
      }
      onMigrated?.(res);
      await loadPlugins();
      onPluginsChanged?.();
      setImportMsg(res.report?.summaryItems?.[0] || `已成功导入 ${file.name}`);
    } catch (err: any) {
      setImportMsg(`导入失败: ${err.message}`);
    } finally {
      e.target.value = '';
    }
  };

  const activateJoyCode = async () => {
    setImportMsg('正在挂载 JoyCode 独立侧栏工具窗口...');
    try {
      const res = await api<any>('/api/plugins/activate-joycode', { method: 'POST', body: '{}' });
      await loadPlugins();
      onPluginsChanged?.();
      if (res.plugin?.id) {
        onOpenPluginToolWindow?.(res.plugin.id);
      }
      setImportMsg(res.plugin?.hasWebView ? '已提取并挂载 JoyCode 原版 JCEF 前端！' : '已挂载 JoyCode 独立侧栏工作台！');
    } catch (err: any) {
      setImportMsg(`挂载失败: ${err.message}`);
    }
  };

  const runHttp = async () => {
    setHttpBusy(true);
    setHttpResp(null);
    try {
      const r = await api<any>('/api/jetbrains/http-exec', {
        method: 'POST',
        body: JSON.stringify({ raw: httpRaw, envName: httpEnvName }),
      });
      setHttpResp(r);
    } catch (err: any) {
      setHttpResp({ error: err.message });
    } finally {
      setHttpBusy(false);
    }
  };

  const vs = ecosystem?.vscode;
  const ec = ecosystem?.eclipse;

  const compatBadge = (status?: string) => {
    switch (status) {
      case 'jcef-webview': return { label: '原版 JCEF 前端', cls: 'pill-green' };
      case 'native-built-in': return { label: '原生侧栏窗口', cls: 'pill-green' };
      case 'theme-active': return { label: '主题生效', cls: 'pill-blue' };
      case 'snippets-active': return { label: '片段生效', cls: 'pill-blue' };
      case 'language-active': return { label: '语言生效', cls: 'pill-blue' };
      default: return { label: '已兼容同步', cls: '' };
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Puzzle size={14} color="var(--orange)" /> Multi-IDE Ecosystem</span>
      </div>
      <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
        <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }}>
          <button className={`seg-btn ${tab === 'plugins' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '3px 4px' }} onClick={() => setTab('plugins')}>IDEs</button>
          <button className={`seg-btn ${tab === 'doctor' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '3px 4px' }} onClick={() => setTab('doctor')}>Doctor</button>
          <button className={`seg-btn ${tab === 'http' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '3px 4px' }} onClick={() => setTab('http')}>.http</button>
          <button className={`seg-btn ${tab === 'devtools' ? 'active' : ''}`} style={{ justifyContent: 'center', padding: '3px 4px' }} onClick={() => setTab('devtools')}>Tools</button>
        </div>
      </div>

      <div className="panel-body" style={{ padding: 10 }}>
        {tab === 'plugins' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Flagship 1-Click Migration, JoyCode Host & Marketplace Card */}
            <div style={{
              border: '1px solid var(--border-strong)', borderRadius: 9, padding: 10,
              background: 'linear-gradient(155deg, rgba(59,124,246,0.1) 0%, rgba(79,192,207,0.04) 100%)',
              display: 'flex', flexDirection: 'column', gap: 7,
            }}>
              <div style={{ fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Layers size={13} color="var(--accent-text)" /> IDE 配置与插件宿主
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => onOpenMigrate?.('auto')}>
                  <Layers size={11.5} /> 一键迁移
                </button>
                <button className="btn btn-sm" onClick={() => onOpenMigrate?.('marketplace')}>
                  <Package size={11.5} color="var(--cyan)" /> 插件市场
                </button>
              </div>
              <button
                className="btn btn-sm"
                data-testid="activate-joycode-btn"
                style={{ justifyContent: 'center', borderColor: 'rgba(255,107,74,0.45)', background: 'rgba(255,107,74,0.1)', color: '#ff8a6b' }}
                onClick={activateJoyCode}
              >
                挂载 JoyCode 独立侧栏（含 JCEF 原版界面提取）
              </button>
            </div>

            {/* JetBrains .idea/ */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 9, background: 'var(--bg-panel-alt)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4, gap: 6 }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>JetBrains (.idea/)</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  {onReloadIdea && ideaInfo?.hasIdeaDir && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid="plugins-reload-idea-btn"
                      style={{ height: 19, padding: '0 5px', fontSize: 10 }}
                      title="重新同步 .idea / *.iml 工程模块与运行配置"
                      onClick={onReloadIdea}
                    >
                      <RefreshCw size={10} /> 同步 .idea
                    </button>
                  )}
                  <span className={`pill ${ideaInfo?.hasIdeaDir ? 'pill-green' : ''}`}>{ideaInfo?.hasIdeaDir ? '已直读兼容' : '未发现'}</span>
                </div>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {ideaInfo?.projectName && <div>Project: <b>{ideaInfo.projectName}</b></div>}
                {ideaInfo?.jdkName && <div>SDK/JDK: <b>{ideaInfo.jdkName}</b> ({ideaInfo.languageLevel || 'default'})</div>}
                {ideaInfo?.modules?.length > 0 && <div>Modules: <b>{ideaInfo.modules.join(', ')}</b></div>}
                {ideaInfo?.hasDataSources && <div style={{ color: 'var(--cyan)' }}>dataSources.xml</div>}
                {!ideaInfo?.hasIdeaDir && <div style={{ color: 'var(--text-muted)' }}>无 .idea 目录</div>}
              </div>
            </div>

            {/* VS Code .vscode/ & .code-workspace */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 9, background: 'var(--bg-panel-alt)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>VS Code (.vscode/)</span>
                <span className={`pill ${vs?.hasVSCodeDir || vs?.workspaceFiles?.length ? 'pill-blue' : ''}`}>
                  {vs?.hasVSCodeDir || vs?.workspaceFiles?.length ? '已识别' : '未发现'}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {(vs?.tasksCount > 0 || vs?.launchCount > 0 || vs?.snippetsCount > 0) && (
                  <div>
                    {vs.tasksCount || 0} tasks · {vs.launchCount || 0} launches · {vs.snippetsCount || 0} snippets
                  </div>
                )}
                {vs?.tabSize > 0 && <div>tabSize: <b>{vs.tabSize}</b>{vs.fontSize ? ` · fontSize: ${vs.fontSize}` : ''}</div>}
                {vs?.pythonInterpreter && <div className="mono" style={{ fontSize: 10.5 }}>{vs.pythonInterpreter}</div>}
                {vs?.workspaceFolders?.length > 0 && (
                  <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {vs.workspaceFolders.map((wf: string) => (
                      <button key={wf} className="btn btn-sm" style={{ justifyContent: 'flex-start' }} onClick={() => onOpenFolder?.(wf)}>
                        <FolderOpen size={11} color="var(--yellow)" /> {wf.split(/[\\/]/).pop() || wf}
                      </button>
                    ))}
                  </div>
                )}
                {!vs?.hasVSCodeDir && !vs?.workspaceFiles?.length && (
                  <div style={{ color: 'var(--text-muted)' }}>无 .vscode 目录</div>
                )}
              </div>
            </div>

            {/* Eclipse .project / .classpath / .settings / *.launch */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 9, background: 'var(--bg-panel-alt)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>Eclipse (.project)</span>
                <span className={`pill ${ec?.hasEclipseProject || ec?.hasClasspath ? 'pill-orange' : ''}`}>
                  {ec?.hasEclipseProject || ec?.hasClasspath ? '已识别' : '未发现'}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {ec?.projectName && <div><b>{ec.projectName}</b> {ec.javaCompliance ? `(Java ${ec.javaCompliance})` : ''}</div>}
                {ec?.natures?.length > 0 && <div>{ec.natures.join(', ')}</div>}
                {ec?.sourceDirs?.length > 0 && <div><code className="mono">{ec.sourceDirs.join(', ')}</code></div>}
                {ec?.jreContainer && <div>{ec.jreContainer}</div>}
                {ec?.launchFiles?.length > 0 && <div>{ec.launchFiles.join(', ')}</div>}
                {!ec?.hasEclipseProject && !ec?.hasClasspath && (
                  <div style={{ color: 'var(--text-muted)' }}>无 .project 文件</div>
                )}
              </div>
            </div>

            {/* Universal Package & Theme Importer */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 9, background: 'var(--bg-panel-alt)' }}>
              <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Palette size={13} color="var(--cyan)" /> 离线安装插件 / 主题（自动提取 JCEF WebView）
              </div>
              <label className="btn btn-primary btn-sm" style={{ display: 'inline-flex' }}>
                <Upload size={12} /> 选择 .vsix / .jar / .zip / .epf
                <input type="file" accept=".jar,.zip,.vsix,.icls,.xml,.json,.epf" style={{ display: 'none' }} onChange={handlePackageUpload} />
              </label>
              {importMsg && <div style={{ marginTop: 6, fontSize: 11, color: importMsg.includes('失败') ? 'var(--red)' : 'var(--green-bright)' }}>{importMsg}</div>}
              {importedThemes.length > 0 && (
                <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {importedThemes.map((t) => (
                    <button key={t.id} className="btn btn-sm" onClick={() => onSelectTheme(t.id)}>{t.name}</button>
                  ))}
                </div>
              )}
            </div>

            {/* Installed & Migrated Plugins */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ fontWeight: 700, fontSize: 12 }}>已安装与迁移的插件 ({plugins.length})</span>
                <button className="btn btn-ghost btn-sm" onClick={loadPlugins} title="刷新列表"><RefreshCw size={11} /></button>
              </div>
              {plugins.map((p) => {
                const badge = compatBadge(p.compatStatus);
                const canOpenToolWin = !!(p.hasWebView || p.uiAdapter || (p.toolWindows && p.toolWindows.length > 0));
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, padding: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border)', borderRadius: 7, marginBottom: 5 }}>
                    {p.iconDataUrl && (
                      <img src={p.iconDataUrl} alt="" style={{ width: 18, height: 18, borderRadius: 4, flexShrink: 0, marginTop: 2 }} />
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 2 }}>
                        <span style={{ fontWeight: 600, fontSize: 12 }}>{p.name}</span>
                        {p.sourceIde && <span className={`pill ${p.sourceIde === 'jetbrains' ? 'pill-orange' : p.sourceIde === 'vscode' || p.sourceIde === 'open-vsx' ? 'pill-blue' : ''}`}>{p.sourceIde}</span>}
                        {p.compatStatus && <span className={`pill ${badge.cls}`}>{badge.label}</span>}
                        {p.toolWindows?.length > 0 && <span className="pill">工具窗口</span>}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                        {p.compatNote || p.description}
                      </div>
                      {canOpenToolWin && p.enabled && onOpenPluginToolWindow && (
                        <button
                          className="btn btn-primary btn-sm"
                          style={{ marginTop: 5, padding: '2px 8px', fontSize: 11 }}
                          data-testid={`open-plugin-window-${p.id}`}
                          onClick={() => onOpenPluginToolWindow(p.id)}
                        >
                          打开插件窗口
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      <input
                        type="checkbox"
                        checked={p.enabled}
                        onChange={async (e) => {
                          await api('/api/jetbrains/plugins', { method: 'POST', body: JSON.stringify({ id: p.id, enabled: e.target.checked }) });
                          loadPlugins();
                          onPluginsChanged?.();
                        }}
                      />
                      {p.id !== 'jetlite-devtools' && (
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ padding: 2 }}
                          title="卸载插件"
                          onClick={async () => {
                            await api(`/api/jetbrains/plugins?id=${encodeURIComponent(p.id)}`, { method: 'DELETE' });
                            loadPlugins();
                            onPluginsChanged?.();
                          }}
                        >
                          <Trash2 size={11} color="var(--text-muted)" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Live Templates + VS Code Snippets */}
            <div>
              <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Code2 size={13} /> Live Templates &amp; VS Code Snippets ({liveTemplates.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {liveTemplates.map((t, i) => (
                  <div key={`${t.language}-${t.abbrev}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, padding: '3px 6px', background: 'var(--bg-panel-alt)', borderRadius: 5, gap: 6 }}>
                    <code className="mono" style={{ color: 'var(--orange)', fontWeight: 700 }}>{t.abbrev}</code>
                    <span style={{ color: 'var(--text-secondary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.description}</span>
                    <span className="pill">{t.language}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'doctor' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 12 }}>
                <ShieldCheck size={14} color="var(--green-bright)" /> Environment Doctor
              </span>
              <button className="btn btn-sm" disabled={doctorBusy} onClick={runDoctor}>
                <RefreshCw size={11.5} /> {doctorBusy ? 'Checking...' : 'Re-Scan'}
              </button>
            </div>
            {doctor && (
              <>
                <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8, background: 'var(--bg-panel-alt)', fontSize: 11.5, color: 'var(--text-secondary)', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <span className="pill pill-blue">{doctor.os}/{doctor.arch}</span>
                  <span className="pill">{doctor.numCpu} CPUs</span>
                  <span className="pill pill-green">{doctor.readyCount}/{doctor.tools?.length} Tools Ready</span>
                  <span className="pill">PATH: {doctor.pathEntries} dirs</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {(doctor.tools || []).map((t: any) => (
                    <div key={t.id} style={{ border: '1px solid var(--border)', borderRadius: 7, padding: '7px 9px', background: 'var(--bg-panel-alt)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {t.found
                          ? <CheckCircle2 size={13} color="var(--green-bright)" />
                          : <AlertCircle size={13} color="var(--orange)" />}
                        <span style={{ fontWeight: 600, fontSize: 12 }}>{t.name}</span>
                        <span className={`pill ${t.found ? 'pill-green' : 'pill-orange'}`} style={{ marginLeft: 'auto' }}>
                          {t.found ? 'Ready' : 'Optional'}
                        </span>
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {t.found ? (t.version || t.path) : t.hint}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'http' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>IntelliJ-compatible <code>.http</code> REST Client (supports <code>###</code>, <code>http-client.env.json</code> &amp; <code>{'{{$uuid}}'}</code>):</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Environment:</span>
              <select
                className="select mono"
                data-testid="http-env-select"
                style={{ flex: 1, height: 24, fontSize: 11 }}
                value={httpEnvName}
                onChange={(e) => setHttpEnvName(e.target.value)}
              >
                <option value="">No Environment</option>
                {httpEnvs.map((env) => (
                  <option key={env} value={env}>{env}</option>
                ))}
              </select>
              <button type="button" className="btn btn-ghost btn-sm" style={{ height: 24, padding: '0 6px' }} title="重新扫描 http-client.env.json" onClick={loadHttpEnvs}>
                <RefreshCw size={11} />
              </button>
            </div>
            <textarea className="textarea mono" rows={7} value={httpRaw} onChange={(e) => setHttpRaw(e.target.value)} />
            <button className="btn btn-primary btn-sm" disabled={httpBusy} onClick={runHttp}>
              <Send size={12} /> {httpBusy ? 'Sending...' : 'Send HTTP Request'}
            </button>
            {httpResp && (
              <div style={{ border: '1px solid var(--border-strong)', borderRadius: 6, padding: 8, background: 'var(--bg-editor)' }}>
                {httpResp.error ? (
                  <div style={{ color: 'var(--red)', fontSize: 12 }}>{httpResp.error}</div>
                ) : (
                  <>
                    <div style={{ display: 'flex', gap: 10, fontSize: 11.5, marginBottom: 6 }}>
                      <span className={`pill ${httpResp.statusCode < 400 ? 'pill-green' : 'pill-red'}`}>{httpResp.status}</span>
                      <span>{httpResp.durationMs}ms</span>
                      <span>{httpResp.sizeBytes} B</span>
                    </div>
                    <pre className="mono" style={{ maxHeight: 260, overflow: 'auto', fontSize: 11.5, margin: 0 }}>{httpResp.body}</pre>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'devtools' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700 }}><Wrench size={12} /> Local DevTools</div>
            <textarea className="textarea mono" rows={4} value={devIn} onChange={(e) => setDevIn(e.target.value)} />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              <button className="btn btn-sm" onClick={() => { try { setDevOut(JSON.stringify(JSON.parse(devIn), null, 2)); } catch (e: any) { setDevOut(e.message); } }}>Format JSON</button>
              <button className="btn btn-sm" onClick={() => { try { setDevOut(JSON.stringify(JSON.parse(devIn))); } catch (e: any) { setDevOut(e.message); } }}>Minify JSON</button>
              <button className="btn btn-sm" onClick={() => { try { setDevOut(btoa(unescape(encodeURIComponent(devIn)))); } catch (e: any) { setDevOut(e.message); } }}>Base64 Enc</button>
              <button className="btn btn-sm" onClick={() => { try { setDevOut(decodeURIComponent(escape(atob(devIn.trim())))); } catch (e: any) { setDevOut(e.message); } }}>Base64 Dec</button>
              <button className="btn btn-sm" onClick={() => {
                try {
                  const parts = devIn.trim().split('.');
                  const hdr = JSON.parse(atob(parts[0].replace(/-/g, '+').replace(/_/g, '/')));
                  const pay = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
                  setDevOut(JSON.stringify({ header: hdr, payload: pay }, null, 2));
                } catch { setDevOut('Invalid JWT token'); }
              }}>Decode JWT</button>
              <button className="btn btn-sm" onClick={() => setDevOut(crypto.randomUUID())}>UUID v4</button>
            </div>
            <textarea className="textarea mono" rows={6} readOnly value={devOut} placeholder="Output..." />
          </div>
        )}
      </div>
    </div>
  );
});
