import React, { useEffect, useState } from 'react';
import {
  X, RefreshCw, Download, Upload, FolderOpen, CheckCircle2, AlertCircle,
  Search, Sparkles, Puzzle, Layers, Package, ArrowRight
} from 'lucide-react';
import { api } from '../../api/client';
import { useDialog } from './DialogContext';

interface DetectedIDE {
  id: string;
  family: 'jetbrains' | 'vscode' | 'eclipse';
  product: string;
  version?: string;
  configDir: string;
  pluginsDir?: string;
  pluginCount: number;
  hasSettings: boolean;
  hasKeymap: boolean;
  hasThemes: boolean;
  hasTemplates: boolean;
  hasRecent: boolean;
  hasDataSources: boolean;
  hasSdks: boolean;
}

interface MarketplaceItem {
  id: string;
  name: string;
  namespace?: string;
  version: string;
  description: string;
  author?: string;
  source: string;
  downloadUrl: string;
  downloads?: number;
}

interface MigrateIDEModalProps {
  open: boolean;
  initialTab?: 'auto' | 'manual' | 'marketplace';
  onClose: () => void;
  onMigrated: (result: { report: any; state: any }) => void;
}

export const MigrateIDEModal: React.FC<MigrateIDEModalProps> = ({
  open,
  initialTab = 'auto',
  onClose,
  onMigrated,
}) => {
  const { showPrompt } = useDialog();
  const [tab, setTab] = useState<'auto' | 'manual' | 'marketplace'>(initialTab);
  const [ides, setIdes] = useState<DetectedIDE[]>([]);
  const [lastReport, setLastReport] = useState<any>(null);
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Granular migration scope toggles (all enabled by default for full 1-click compatibility)
  const [optSettings, setOptSettings] = useState(true);
  const [optPlugins, setOptPlugins] = useState(true);
  const [optThemes, setOptThemes] = useState(true);
  const [optTemplates, setOptTemplates] = useState(true);
  const [optRecent, setOptRecent] = useState(true);
  const [optDb, setOptDb] = useState(true);

  // Manual folder migration state
  const [manualFamily, setManualFamily] = useState<'jetbrains' | 'vscode' | 'eclipse'>('jetbrains');
  const [manualConfigDir, setManualConfigDir] = useState('');
  const [manualPluginsDir, setManualPluginsDir] = useState('');

  // Marketplace state
  const [marketQuery, setMarketQuery] = useState('');
  const [marketSource, setMarketSource] = useState<'all' | 'open-vsx' | 'jb-marketplace'>('all');
  const [marketResults, setMarketResults] = useState<MarketplaceItem[]>([]);
  const [marketBusy, setMarketBusy] = useState(false);
  const [installingId, setInstallingId] = useState('');

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      discoverIDEs();
    }
  }, [open, initialTab]);

  const discoverIDEs = async () => {
    setScanning(true);
    setErrorMsg('');
    try {
      const res = await api<{ ides: DetectedIDE[]; lastReport?: any }>('/api/migrate/discover');
      setIdes(res?.ides || []);
      if (res?.lastReport) setLastReport(res.lastReport);
    } catch (e: any) {
      setErrorMsg(e.message || '扫描本机 IDE 失败');
    } finally {
      setScanning(false);
    }
  };

  const runMigration = async (payload: {
    idKey: string;
    family: string;
    product?: string;
    configDir: string;
    pluginsDir?: string;
  }) => {
    setBusyId(payload.idKey);
    setErrorMsg('');
    try {
      const res = await api<{ report: any; state: any; commitPlugins?: any }>('/api/migrate/run', {
        method: 'POST',
        body: JSON.stringify({
          family: payload.family,
          product: payload.product,
          configDir: payload.configDir,
          pluginsDir: payload.pluginsDir,
          importSettings: optSettings,
          importPlugins: optPlugins,
          importThemes: optThemes,
          importTemplates: optTemplates,
          importRecent: optRecent,
          importDb: optDb,
        }),
      });
      setLastReport(res.report);
      onMigrated(res);
    } catch (e: any) {
      setErrorMsg(e.message || '一键导入失败');
    } finally {
      setBusyId('');
    }
  };

  const handleArchiveUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyId('archive');
    setErrorMsg('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api<{ report: any; state: any }>('/api/plugins/install-file', {
        method: 'POST',
        body: fd,
      });
      setLastReport(res.report);
      onMigrated(res);
    } catch (err: any) {
      setErrorMsg(err.message || '安装/导入失败');
    } finally {
      setBusyId('');
      e.target.value = '';
    }
  };

  const searchMarketplace = async (qOverride?: string) => {
    const q = (qOverride ?? marketQuery).trim() || 'theme';
    setMarketBusy(true);
    setErrorMsg('');
    try {
      const list = await api<MarketplaceItem[]>(
        `/api/marketplace/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(marketSource)}`
      );
      setMarketResults(list || []);
    } catch (e: any) {
      setErrorMsg(e.message || '搜索插件市场失败');
    } finally {
      setMarketBusy(false);
    }
  };

  const installMarketItem = async (item: MarketplaceItem) => {
    setInstallingId(item.id);
    setErrorMsg('');
    try {
      const res = await api<{ report: any; state: any }>('/api/marketplace/install', {
        method: 'POST',
        body: JSON.stringify(item),
      });
      setLastReport(res.report);
      onMigrated(res);
    } catch (e: any) {
      setErrorMsg(e.message || `安装 ${item.name} 失败`);
    } finally {
      setInstallingId('');
    }
  };

  const pickFolder = async (setter: (val: string) => void) => {
    if (window.jetlite?.openFolderDialog) {
      const p = await window.jetlite.openFolderDialog();
      if (p) setter(p);
    } else {
      const p = await showPrompt({
        title: '输入本地目录路径',
        message: '请输入本地配置或插件目录的绝对路径：',
        placeholder: '/path/to/config 或 C:\\Users\\...',
      });
      if (p && p.trim()) setter(p.trim());
    }
  };

  if (!open) return null;

  const familyPill = (f: string) =>
    f === 'jetbrains' ? 'pill-orange' : f === 'vscode' ? 'pill-blue' : 'pill-green';

  const familyLabel = (f: string) =>
    f === 'jetbrains' ? 'JetBrains' : f === 'vscode' ? 'VS Code' : 'Eclipse';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="migrate-ide-modal" style={{ width: 720, maxHeight: '86vh' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }}>
            <Layers size={14} color="var(--accent-text)" /> IDE 配置迁移与插件
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
        </div>

        {/* Navigation Tabs */}
        <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div className="segmented">
            <button className={`seg-btn ${tab === 'auto' ? 'active' : ''}`} onClick={() => setTab('auto')}>
              <Sparkles size={12} /> 本机 IDE 一键迁移
            </button>
            <button className={`seg-btn ${tab === 'manual' ? 'active' : ''}`} onClick={() => setTab('manual')}>
              <Upload size={12} /> 目录 / settings.zip / .vsix / .jar / .epf
            </button>
            <button className={`seg-btn ${tab === 'marketplace' ? 'active' : ''}`} onClick={() => { setTab('marketplace'); if (marketResults.length === 0) searchMarketplace('theme'); }}>
              <Package size={12} /> 插件市场一键安装
            </button>
          </div>
          {tab === 'auto' && (
            <button className="btn btn-sm" disabled={scanning} onClick={discoverIDEs}>
              <RefreshCw size={11.5} /> {scanning ? '扫描中...' : '重新扫描本机'}
            </button>
          )}
        </div>

        <div style={{ padding: 14, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {errorMsg && (
            <div style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--red)', background: 'rgba(236,91,103,0.1)', color: 'var(--red)', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertCircle size={13} /> {errorMsg}
            </div>
          )}

          {/* Last Migration Result Banner */}
          {lastReport && (
            <div style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid rgba(94, 194, 110, 0.35)', background: 'rgba(94, 194, 110, 0.08)', display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, color: 'var(--green-bright)' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CheckCircle2 size={14} /> 已同步：{lastReport.sourceProduct}
                </span>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                  插件 {lastReport.importedPlugins?.length || 0} · 主题 {lastReport.importedThemes?.length || 0} · 模板 {lastReport.templatesAdded || 0} · 项目 {lastReport.recentProjects?.length || 0} · DB {lastReport.dataSources?.length || 0}
                </span>
              </div>
              {lastReport.summaryItems?.length > 0 && (
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  {lastReport.summaryItems.map((s: string, i: number) => <div key={i}>• {s}</div>)}
                </div>
              )}
              {(lastReport.settings?.mavenSettingsPath || lastReport.settings?.mavenLocalRepo || lastReport.settings?.mavenHome || lastReport.settings?.javaHome || lastReport.dataSources?.length > 0) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 3 }}>
                  {lastReport.settings?.mavenHome && <span className="pill pill-orange mono">Maven: {lastReport.settings.mavenHome}</span>}
                  {lastReport.settings?.mavenSettingsPath && <span className="pill pill-blue mono">settings.xml: {lastReport.settings.mavenSettingsPath}</span>}
                  {lastReport.settings?.mavenLocalRepo && <span className="pill pill-green mono">LocalRepo: {lastReport.settings.mavenLocalRepo}</span>}
                  {lastReport.settings?.javaHome && <span className="pill mono">JDK: {lastReport.settings.javaHome}</span>}
                  {(lastReport.dataSources || []).slice(0, 6).map((ds: any, idx: number) => (
                    <span key={idx} className="pill pill-blue mono">
                      DB({ds.driver}): {ds.name}{ds.username ? ` · ${ds.username}` : ''}
                    </span>
                  ))}
                  {(lastReport.dataSources?.length || 0) > 6 && (
                    <span className="pill mono">+{lastReport.dataSources.length - 6} 更多库</span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Scope Toggles (shown for Auto & Manual tabs) */}
          {tab !== 'marketplace' && (
            <div style={{ padding: '9px 11px', borderRadius: 9, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                迁移范围（全维度默认开启）
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px 10px', fontSize: 11.5, color: 'var(--text-secondary)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={optSettings} onChange={(e) => setOptSettings(e.target.checked)} style={{ accentColor: 'var(--accent)' }} /> 字体/缩进/快捷键/Maven/JDK/代理
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={optPlugins} onChange={(e) => setOptPlugins(e.target.checked)} style={{ accentColor: 'var(--accent)' }} /> 全部已安装插件与扩展
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={optThemes} onChange={(e) => setOptThemes(e.target.checked)} style={{ accentColor: 'var(--accent)' }} /> 界面主题与代码配色
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={optTemplates} onChange={(e) => setOptTemplates(e.target.checked)} style={{ accentColor: 'var(--accent)' }} /> Live Templates &amp; 片段
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={optRecent} onChange={(e) => setOptRecent(e.target.checked)} style={{ accentColor: 'var(--accent)' }} /> 最近打开的项目列表
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={optDb} onChange={(e) => setOptDb(e.target.checked)} style={{ accentColor: 'var(--accent)' }} /> 全部数据库连接 (全局 + .idea + DataGrip)
                </label>
              </div>
            </div>
          )}

          {/* TAB 1: Auto-Detected Local IDEs */}
          {tab === 'auto' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {ides.map((ide) => (
                <div
                  key={ide.id}
                  style={{
                    border: '1px solid var(--border-strong)',
                    borderRadius: 10,
                    padding: '11px 13px',
                    background: 'var(--bg-panel-alt)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                      <span className={`pill ${familyPill(ide.family)}`}>{familyLabel(ide.family)}</span>
                      <span style={{ fontWeight: 700, fontSize: 13 }}>{ide.product} {ide.version || ''}</span>
                      {ide.pluginCount > 0 && <span className="pill pill-green">{ide.pluginCount} 个插件/扩展</span>}
                    </div>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 5 }}>
                      {ide.configDir}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {ide.hasSettings && <span className="pill">编辑器设置</span>}
                      {ide.hasKeymap && <span className="pill">快捷键</span>}
                      {ide.hasThemes && <span className="pill">配色主题</span>}
                      {ide.hasTemplates && <span className="pill">代码模板</span>}
                      {ide.hasRecent && <span className="pill">最近项目</span>}
                      {ide.hasDataSources && <span className="pill">数据库</span>}
                      {ide.hasSdks && <span className="pill">SDK/JDK</span>}
                    </div>
                  </div>
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ height: 32, padding: '0 13px', flexShrink: 0 }}
                    disabled={busyId !== ''}
                    onClick={() => runMigration({
                      idKey: ide.id,
                      family: ide.family,
                      product: `${ide.product} ${ide.version || ''}`.trim(),
                      configDir: ide.configDir,
                      pluginsDir: ide.pluginsDir,
                    })}
                  >
                    {busyId === ide.id ? '导入中...' : <><Download size={12} /> 一键全量导入</>}
                  </button>
                </div>
              ))}

              {!scanning && ides.length === 0 && (
                <div style={{ padding: 20, borderRadius: 10, border: '1px dashed var(--border-strong)', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.7 }}>
                  <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>
                    未在系统默认路径检测到本地 IntelliJ / VS Code / Eclipse 配置目录
                  </div>
                  <div>如果您的 IDE 配置位于自定义目录，或已通过菜单导出 <code>settings.zip</code> / <code>.epf</code> / <code>.vsix</code> / <code>.jar</code>，请切换到上方 <b>「目录 / 归档导入」</b> 标签页一键选择导入。</div>
                  <button className="btn btn-primary btn-sm" style={{ marginTop: 10 }} onClick={() => setTab('manual')}>
                    前往自定义目录 / 归档包导入 <ArrowRight size={12} />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Custom Folder + Archive Upload */}
          {tab === 'manual' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5 }}>方式 A：指定本机 IDE 配置与插件目录一键迁移</div>
                <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 8, alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>源 IDE 类型</span>
                  <select className="select" value={manualFamily} onChange={(e) => setManualFamily(e.target.value as any)}>
                    <option value="jetbrains">IntelliJ IDEA / PyCharm / JetBrains 全家桶</option>
                    <option value="vscode">VS Code / Cursor / Windsurf</option>
                    <option value="eclipse">Eclipse IDE（工作区或 .epf 文件）</option>
                  </select>

                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>配置目录 (ConfigDir)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder={
                        manualFamily === 'jetbrains'
                          ? '~/Library/Application Support/JetBrains/IntelliJIdea2025.1'
                          : manualFamily === 'vscode'
                            ? '~/Library/Application Support/Code/User'
                            : '~/eclipse-workspace'
                      }
                      value={manualConfigDir}
                      onChange={(e) => setManualConfigDir(e.target.value)}
                    />
                    <button className="btn btn-sm" onClick={() => pickFolder(setManualConfigDir)}>
                      <FolderOpen size={12} /> 浏览
                    </button>
                  </div>

                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>插件目录（可选）</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder={
                        manualFamily === 'jetbrains'
                          ? '.../JetBrains/IntelliJIdea2025.1/plugins'
                          : manualFamily === 'vscode'
                            ? '~/.vscode/extensions'
                            : '~/eclipse/plugins 或 dropins'
                      }
                      value={manualPluginsDir}
                      onChange={(e) => setManualPluginsDir(e.target.value)}
                    />
                    <button className="btn btn-sm" onClick={() => pickFolder(setManualPluginsDir)}>
                      <FolderOpen size={12} /> 浏览
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={busyId !== '' || (!manualConfigDir.trim() && !manualPluginsDir.trim())}
                    onClick={() => runMigration({
                      idKey: 'manual',
                      family: manualFamily,
                      configDir: manualConfigDir.trim(),
                      pluginsDir: manualPluginsDir.trim(),
                    })}
                  >
                    {busyId === 'manual' ? '迁移中...' : <><Download size={12} /> 开始全量导入</>}
                  </button>
                </div>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5 }}>方式 B：直接上传导出包或离线插件文件</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  支持 <b>IntelliJ <code>settings.zip</code></b>（菜单 File → Manage IDE Settings → Export Settings）、<b>JetBrains 插件 <code>.jar/.zip</code></b>、<b>VS Code 扩展 <code>.vsix</code></b>、<b>Eclipse <code>.epf</code> 全量偏好文件</b> 及 <b><code>.icls / .json</code> 主题</b>。
                </div>
                <div>
                  <label className="btn btn-primary btn-sm" style={{ display: 'inline-flex' }}>
                    <Upload size={12} /> {busyId === 'archive' ? '正在解析安装...' : '选择本地归档 / 插件文件一键安装'}
                    <input type="file" accept=".zip,.vsix,.jar,.epf,.icls,.json,.xml" style={{ display: 'none' }} onChange={handleArchiveUpload} />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: Online Plugin Marketplace (Open VSX + JetBrains Marketplace) */}
          {tab === 'marketplace' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="搜索 VS Code (Open VSX) & JetBrains 插件、主题、代码片段（如 dracula, one dark, python, java）..."
                  value={marketQuery}
                  onChange={(e) => setMarketQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && searchMarketplace()}
                />
                <select className="select" style={{ width: 155 }} value={marketSource} onChange={(e) => setMarketSource(e.target.value as any)}>
                  <option value="all">全部市场</option>
                  <option value="open-vsx">VS Code (Open VSX)</option>
                  <option value="jb-marketplace">JetBrains Marketplace</option>
                </select>
                <button className="btn btn-primary btn-sm" disabled={marketBusy} onClick={() => searchMarketplace()}>
                  <Search size={12} /> {marketBusy ? '搜索中' : '搜索'}
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {marketResults.map((item) => (
                  <div
                    key={`${item.source}-${item.id}`}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10, padding: '9px 11px',
                      borderRadius: 9, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)',
                    }}
                  >
                    <Puzzle size={15} color={item.source === 'open-vsx' ? 'var(--accent-text)' : 'var(--orange)'} style={{ flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 600, fontSize: 12.5 }}>{item.name}</span>
                        <span className={`pill ${item.source === 'open-vsx' ? 'pill-blue' : 'pill-orange'}`}>
                          {item.source === 'open-vsx' ? 'VS Code' : 'JetBrains'}
                        </span>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>v{item.version}</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.author ? `${item.author} · ` : ''}{item.description || item.id}
                      </div>
                    </div>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={installingId !== ''}
                      onClick={() => installMarketItem(item)}
                    >
                      {installingId === item.id ? '安装中...' : <><Download size={11.5} /> 安装</>}
                    </button>
                  </div>
                ))}
                {!marketBusy && marketResults.length === 0 && (
                  <div style={{ padding: 18, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    输入关键词搜索 Open VSX / JetBrains 插件市场，或切换至「目录/归档导入」离线安装本地 <code>.vsix</code> / <code>.jar</code>。
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
