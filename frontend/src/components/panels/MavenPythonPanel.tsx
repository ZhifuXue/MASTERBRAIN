import React, { useEffect, useState } from 'react';
import {
  Play, RefreshCw, Package, Plus, Trash2, CheckCircle2, XCircle,
  Wrench, ChevronRight, ChevronDown, Zap, Terminal, Box, Layers, FolderGit2
} from 'lucide-react';
import { api } from '../../api/client';
import { RunConfig } from '../../types';

interface MavenPythonPanelProps {
  workspaceRoot: string;
  activeFilePath?: string;
  skipTests: boolean;
  onToggleSkipTests: () => void;
  activePython: string;
  onActivePythonChange: (py: string) => void;
  onRunCommand: (title: string, command: string, args: string[], cwd?: string) => void;
  onMavenLoaded?: (projects: any[]) => void;
  onPythonLoaded?: (info: any) => void;
}

const LIFECYCLE_PHASES = [
  'clean', 'validate', 'compile', 'test', 'package', 'verify', 'install', 'site', 'deploy',
];

export const MavenPythonPanel: React.FC<MavenPythonPanelProps> = ({
  workspaceRoot,
  activeFilePath,
  skipTests,
  onToggleSkipTests,
  activePython,
  onActivePythonChange,
  onRunCommand,
  onMavenLoaded,
  onPythonLoaded,
}) => {
  const [tab, setTab] = useState<'maven' | 'python' | 'run' | 'lsp'>('maven');
  const [mavenProjects, setMavenProjects] = useState<any[]>([]);
  const [gradleProjects, setGradleProjects] = useState<any[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [depFilter, setDepFilter] = useState('');
  const [showGoalPrompt, setShowGoalPrompt] = useState(false);
  const [customGoal, setCustomGoal] = useState('');
  const [pythonInfo, setPythonInfo] = useState<any>(null);
  const [pkgFilter, setPkgFilter] = useState('');
  const [pipPkg, setPipPkg] = useState('');
  const [runConfigs, setRunConfigs] = useState<RunConfig[]>([]);
  const [lspServers, setLspServers] = useState<any[]>([]);
  const [showAddRc, setShowAddRc] = useState(false);
  const [newRc, setNewRc] = useState({ name: '', command: '', args: '' });

  const loadAll = async () => {
    if (!workspaceRoot) return;
    try {
      const [mvn, grd, py, rcs, lsps] = await Promise.all([
        api<any[]>('/api/maven/inspect'),
        api<any[]>('/api/gradle/inspect'),
        api<any>(`/api/python/inspect?python=${encodeURIComponent(activePython)}`),
        api<RunConfig[]>('/api/run/configs'),
        api<any[]>('/api/lsp/servers'),
      ]);
      const mvnList = mvn || [];
      const grdList = grd || [];
      setMavenProjects(mvnList);
      setGradleProjects(grdList);
      onMavenLoaded?.(mvnList);

      // Auto-expand first Maven/Gradle module & Lifecycle for silky first-glance access
      if (mvnList.length > 0 && Object.keys(expandedKeys).length === 0) {
        const first = mvnList[0].pomPath;
        setExpandedKeys({
          [first]: true,
          [`${first}:lifecycle`]: true,
          [`${first}:deps`]: true,
        });
      } else if (grdList.length > 0 && Object.keys(expandedKeys).length === 0) {
        const first = grdList[0].buildFile;
        setExpandedKeys({ [first]: true, [`${first}:tasks`]: true });
      }
      // Smart default tab: if no Maven/Gradle project but Python project exists, focus Python automatically!
      if (mvnList.length === 0 && grdList.length === 0 && (py?.hasPyproject || py?.hasRequirements)) {
        setTab((cur) => (cur === 'maven' ? 'python' : cur));
      }

      setPythonInfo(py);
      onPythonLoaded?.(py);
      if (!activePython && py?.activePython) onActivePythonChange(py.activePython);
      setRunConfigs(rcs || []);
      setLspServers(lsps || []);
    } catch {}
  };

  useEffect(() => { loadAll(); }, [workspaceRoot, activePython]);

  const toggleKey = (k: string) => setExpandedKeys((p) => ({ ...p, [k]: !p[k] }));

  const runMavenGoal = (proj: any, goals: string[]) => {
    const args = ['-f', proj.pomPath, ...goals];
    if (skipTests && !args.includes('-DskipTests')) {
      args.push('-DskipTests');
    }
    onRunCommand(
      `Maven: ${proj.artifactId} ${goals.join(' ')}${skipTests ? ' (-DskipTests)' : ''}`,
      proj.mavenBin || 'mvn',
      args
    );
  };

  const filteredPkgs = (pythonInfo?.installedPackages || []).filter(
    (pk: any) => !pkgFilter || pk.name.toLowerCase().includes(pkgFilter.toLowerCase())
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span>Build &amp; Toolchains</span>
        <div style={{ display: 'flex', gap: 2 }}>
          {tab === 'maven' && (
            <>
              <button
                className={`btn btn-sm ${skipTests ? 'btn-primary' : 'btn-ghost'}`}
                title="Toggle 'Skip Tests' Mode (-DskipTests) — IntelliJ Maven classic"
                onClick={onToggleSkipTests}
              >
                <Zap size={12} /> {skipTests ? 'Skip Tests' : ''}
              </button>
              <button
                className="btn btn-ghost btn-sm"
                title="Execute Maven Goal..."
                onClick={() => setShowGoalPrompt((v) => !v)}
              >
                <Terminal size={12} />
              </button>
            </>
          )}
          <button className="btn btn-ghost btn-sm" title="Reload All Projects" onClick={loadAll}>
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      {/* Clean Segmented Switcher */}
      <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
        <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }}>
          <button className={`seg-btn ${tab === 'maven' ? 'active' : ''}`} style={{ justifyContent: 'center' }} onClick={() => setTab('maven')}>
            Maven {mavenProjects.length > 0 ? `(${mavenProjects.length})` : ''}
          </button>
          <button className={`seg-btn ${tab === 'python' ? 'active' : ''}`} style={{ justifyContent: 'center' }} onClick={() => setTab('python')}>
            Python
          </button>
          <button className={`seg-btn ${tab === 'run' ? 'active' : ''}`} style={{ justifyContent: 'center' }} onClick={() => setTab('run')}>
            Run ({runConfigs.length})
          </button>
          <button className={`seg-btn ${tab === 'lsp' ? 'active' : ''}`} style={{ justifyContent: 'center' }} onClick={() => setTab('lsp')}>
            LSP
          </button>
        </div>
      </div>

      {/* ==================== AUTHENTIC INTELLIJ MAVEN TREE ==================== */}
      {tab === 'maven' && (
        <div className="panel-body" style={{ padding: '6px 4px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {showGoalPrompt && mavenProjects[0] && (
            <div style={{ padding: '6px 8px', margin: '0 4px 6px', background: 'var(--bg-panel-alt)', border: '1px solid var(--border-strong)', borderRadius: 7, display: 'flex', gap: 4 }}>
              <input
                autoFocus
                className="input mono"
                style={{ flex: 1 }}
                placeholder="mvn goal (e.g. spring-boot:run, clean package -U)"
                value={customGoal}
                onChange={(e) => setCustomGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && customGoal.trim()) {
                    runMavenGoal(mavenProjects[0], customGoal.trim().split(/\s+/));
                    setShowGoalPrompt(false);
                    setCustomGoal('');
                  }
                }}
              />
              <button
                className="btn btn-primary btn-sm"
                disabled={!customGoal.trim()}
                onClick={() => {
                  runMavenGoal(mavenProjects[0], customGoal.trim().split(/\s+/));
                  setShowGoalPrompt(false);
                  setCustomGoal('');
                }}
              >Run</button>
            </div>
          )}

          {mavenProjects.length === 0 && gradleProjects.length === 0 ? (
            <div style={{ padding: 14, color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.6 }}>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>No Maven or Gradle project detected</div>
              Open any Java/Kotlin repository containing <code>pom.xml</code> or <code>build.gradle(.kts)</code> to inspect multi-module trees, dependencies, plugins, and click Lifecycle/Gradle tasks directly.
            </div>
          ) : (
            <>
              <div style={{ padding: '0 6px 4px' }}>
                <input
                  className="input"
                  style={{ width: '100%', padding: '4px 8px', fontSize: 11.5 }}
                  placeholder="Filter Maven / Gradle dependencies..."
                  value={depFilter}
                  onChange={(e) => setDepFilter(e.target.value)}
                />
              </div>

              {mavenProjects.map((proj) => {
                const modKey = proj.pomPath;
                const lcKey = `${modKey}:lifecycle`;
                const plKey = `${modKey}:plugins`;
                const dpKey = `${modKey}:deps`;
                const deps = (proj.dependencies || []).filter((d: any) =>
                  !depFilter || `${d.groupId}:${d.artifactId}`.toLowerCase().includes(depFilter.toLowerCase())
                );

                return (
                  <div key={modKey}>
                    {/* Root Module Row */}
                    <div className="tree-row" style={{ paddingLeft: 6, fontWeight: 600 }} onClick={() => toggleKey(modKey)}>
                      {expandedKeys[modKey] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span className="file-ext-badge" style={{ background: 'rgba(77, 176, 192, 0.22)', color: '#56c2d3' }}>M</span>
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{proj.name || proj.artifactId}</span>
                      <span className="pill">{proj.version}</span>
                    </div>

                    {expandedKeys[modKey] && (
                      <div>
                        {/* Lifecycle Branch */}
                        <div className="tree-row" style={{ paddingLeft: 20 }} onClick={() => toggleKey(lcKey)}>
                          {expandedKeys[lcKey] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <Layers size={13} color="var(--green-bright)" />
                          <span style={{ fontWeight: 500 }}>Lifecycle</span>
                          {skipTests && <span className="pill pill-orange" style={{ marginLeft: 'auto' }}>-DskipTests</span>}
                        </div>
                        {expandedKeys[lcKey] && LIFECYCLE_PHASES.map((phase) => (
                          <div
                            key={phase}
                            className="tree-row"
                            style={{ paddingLeft: 38 }}
                            onDoubleClick={() => runMavenGoal(proj, [phase])}
                            onClick={() => runMavenGoal(proj, [phase])}
                            title={`Click to run: mvn ${phase}${skipTests ? ' -DskipTests' : ''}`}
                          >
                            <Play size={11} color="var(--green-bright)" />
                            <span className="mono" style={{ fontSize: 12 }}>{phase}</span>
                          </div>
                        ))}

                        {/* Plugins Branch */}
                        <div className="tree-row" style={{ paddingLeft: 20 }} onClick={() => toggleKey(plKey)}>
                          {expandedKeys[plKey] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <Wrench size={13} color="var(--yellow)" />
                          <span style={{ fontWeight: 500 }}>Plugins ({(proj.plugins?.length || 0) + 1})</span>
                        </div>
                        {expandedKeys[plKey] && (
                          <>
                            <div className="tree-row" style={{ paddingLeft: 38 }} onClick={() => runMavenGoal(proj, ['dependency:tree'])}>
                              <Play size={11} color="var(--cyan)" />
                              <span className="mono" style={{ fontSize: 12 }}>dependency:tree</span>
                            </div>
                            {(proj.plugins || []).map((pl: string) => (
                              <div key={pl} className="tree-row" style={{ paddingLeft: 38 }} onClick={() => runMavenGoal(proj, [`${pl}:help`])}>
                                <Box size={11} color="var(--text-secondary)" />
                                <span className="mono" style={{ fontSize: 11.5 }}>{pl}</span>
                              </div>
                            ))}
                          </>
                        )}

                        {/* Dependencies Branch */}
                        <div className="tree-row" style={{ paddingLeft: 20 }} onClick={() => toggleKey(dpKey)}>
                          {expandedKeys[dpKey] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <Package size={13} color="var(--accent-text)" />
                          <span style={{ fontWeight: 500 }}>Dependencies ({deps.length})</span>
                        </div>
                        {expandedKeys[dpKey] && deps.map((d: any, i: number) => (
                          <div key={i} className="tree-row" style={{ paddingLeft: 38 }} title={`${d.groupId}:${d.artifactId}:${d.version}`}>
                            <span className="mono" style={{ fontSize: 11.5, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {d.groupId}:<b>{d.artifactId}</b>:{d.version || 'managed'}
                            </span>
                            {d.scope && <span className={`pill ${d.scope === 'test' ? 'pill-green' : 'pill-blue'}`}>{d.scope}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {gradleProjects.map((gp) => {
                const gKey = gp.buildFile;
                const tKey = `${gKey}:tasks`;
                const dKey = `${gKey}:deps`;
                const gDeps = (gp.dependencies || []).filter((d: string) => !depFilter || d.toLowerCase().includes(depFilter.toLowerCase()));
                return (
                  <div key={gKey}>
                    <div className="tree-row" style={{ paddingLeft: 6, fontWeight: 600 }} onClick={() => toggleKey(gKey)}>
                      {expandedKeys[gKey] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span className="file-ext-badge" style={{ background: 'rgba(95, 173, 101, 0.22)', color: '#6cc472' }}>G</span>
                      <span style={{ flex: 1 }}>{gp.name}</span>
                      <span className="pill">{gp.kotlinDsl ? 'Kotlin DSL' : 'Groovy'}</span>
                    </div>
                    {expandedKeys[gKey] && (
                      <div>
                        <div className="tree-row" style={{ paddingLeft: 20 }} onClick={() => toggleKey(tKey)}>
                          {expandedKeys[tKey] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <Layers size={13} color="var(--green-bright)" />
                          <span style={{ fontWeight: 500 }}>Gradle Tasks</span>
                        </div>
                        {expandedKeys[tKey] && (gp.tasks || []).map((task: string) => (
                          <div key={task} className="tree-row" style={{ paddingLeft: 38 }} onClick={() => onRunCommand(`Gradle: ${task}`, gp.gradleBin, [task, ...(skipTests ? ['-x', 'test'] : [])])}>
                            <Play size={11} color="var(--green-bright)" />
                            <span className="mono" style={{ fontSize: 12 }}>{task}</span>
                          </div>
                        ))}
                        <div className="tree-row" style={{ paddingLeft: 20 }} onClick={() => toggleKey(dKey)}>
                          {expandedKeys[dKey] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <Package size={13} color="var(--accent-text)" />
                          <span style={{ fontWeight: 500 }}>Dependencies ({gDeps.length})</span>
                        </div>
                        {expandedKeys[dKey] && gDeps.map((d: string, i: number) => (
                          <div key={i} className="tree-row" style={{ paddingLeft: 38 }}>
                            <span className="mono" style={{ fontSize: 11.5 }}>{d}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}

      {/* ==================== AUTHENTIC PYCHARM PYTHON PANEL ==================== */}
      {tab === 'python' && (
        <div className="panel-body" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>Python Interpreter</span>
              <button
                className="btn btn-ghost btn-sm"
                disabled={!activePython}
                onClick={() => onRunCommand('Create .venv', activePython, ['-m', 'venv', '.venv'])}
              >
                + New .venv
              </button>
            </div>
            <select className="select mono" value={activePython} onChange={(e) => onActivePythonChange(e.target.value)}>
              {(pythonInfo?.environments || []).map((env: any) => (
                <option key={env.path} value={env.path}>{env.name} — {env.version}</option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <button
              className="btn btn-success btn-sm"
              disabled={!activePython || !activeFilePath?.endsWith('.py')}
              onClick={() => activeFilePath && onRunCommand(`Python: ${activeFilePath.split(/[\\/]/).pop()}`, activePython, [activeFilePath])}
            >
              <Play size={11} /> Run Active .py
            </button>
            <button
              className="btn btn-sm"
              disabled={!activePython}
              onClick={() => onRunCommand('Pytest Suite', activePython, ['-m', 'pytest', '-v'])}
            >
              <Play size={11} color="var(--green-bright)" /> Run Pytest
            </button>
            <button
              className="btn btn-sm"
              disabled={!pythonInfo?.hasRuff}
              onClick={() => onRunCommand('Ruff Lint', 'ruff', ['check', '.'])}
            >
              <Wrench size={11} /> Ruff Check
            </button>
            <button
              className="btn btn-sm"
              disabled={!pythonInfo?.hasRuff}
              onClick={() => onRunCommand('Ruff Format', 'ruff', ['format', '.'])}
            >
              <Wrench size={11} /> Ruff Format
            </button>
          </div>

          <div style={{ display: 'flex', gap: 4 }}>
            <input className="input" style={{ flex: 1 }} placeholder="pip install package..." value={pipPkg} onChange={(e) => setPipPkg(e.target.value)} onKeyDown={(e) => {
              if (e.key === 'Enter' && activePython && pipPkg.trim()) {
                onRunCommand(`pip install ${pipPkg}`, activePython, ['-m', 'pip', 'install', ...pipPkg.trim().split(/\s+/)]);
                setPipPkg('');
              }
            }} />
            <button className="btn btn-primary btn-sm" disabled={!activePython || !pipPkg.trim()} onClick={() => {
              onRunCommand(`pip install ${pipPkg}`, activePython, ['-m', 'pip', 'install', ...pipPkg.trim().split(/\s+/)]);
              setPipPkg('');
            }}>Install</button>
          </div>

          {pythonInfo?.declaredDeps?.length > 0 && (
            <div>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>
                Declared Dependencies ({pythonInfo.declaredDeps.length})
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {pythonInfo.declaredDeps.map((d: string) => <span key={d} className="pill pill-blue">{d}</span>)}
              </div>
            </div>
          )}

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Installed Packages ({filteredPkgs.length})
              </span>
            </div>
            <input
              className="input"
              style={{ width: '100%', padding: '4px 8px', fontSize: 11.5, marginBottom: 6 }}
              placeholder="Filter packages..."
              value={pkgFilter}
              onChange={(e) => setPkgFilter(e.target.value)}
            />
            <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {filteredPkgs.map((pk: any) => (
                <div key={pk.name} className="mono" style={{ fontSize: 11.5, display: 'flex', justifyContent: 'space-between', padding: '3px 7px', background: 'var(--bg-panel-alt)', borderRadius: 4 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><Package size={11} color="var(--cyan)" />{pk.name}</span>
                  <span style={{ color: 'var(--text-muted)' }}>{pk.version}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ==================== RUN CONFIGS ==================== */}
      {tab === 'run' && (
        <div className="panel-body" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button className="btn btn-sm" onClick={() => setShowAddRc((v) => !v)}>
            <Plus size={12} /> {showAddRc ? 'Close Form' : 'New Run Configuration'}
          </button>
          {showAddRc && (
            <div style={{ border: '1px solid var(--border-strong)', borderRadius: 7, padding: 8, background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input className="input" placeholder="Configuration Name (e.g. Build & Test)" value={newRc.name} onChange={(e) => setNewRc({ ...newRc, name: e.target.value })} />
              <input className="input mono" placeholder="Command (mvn / python3 / go / npm)" value={newRc.command} onChange={(e) => setNewRc({ ...newRc, command: e.target.value })} />
              <input className="input mono" placeholder="Arguments (space separated)" value={newRc.args} onChange={(e) => setNewRc({ ...newRc, args: e.target.value })} />
              <button className="btn btn-primary btn-sm" disabled={!newRc.name || !newRc.command} onClick={async () => {
                await api('/api/run/configs', {
                  method: 'POST',
                  body: JSON.stringify({ name: newRc.name, type: 'shell', command: newRc.command, args: newRc.args ? newRc.args.split(/\s+/) : [] }),
                });
                setNewRc({ name: '', command: '', args: '' });
                setShowAddRc(false);
                loadAll();
              }}>Save Configuration</button>
            </div>
          )}
          {runConfigs.map((rc) => (
            <div key={rc.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 8px', background: 'var(--bg-panel-alt)', border: '1px solid var(--border)', borderRadius: 7 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span>{rc.name}</span>
                  {rc.source === 'idea' && <span className="pill pill-blue">.idea</span>}
                </div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {rc.command} {(rc.args || []).join(' ')}
                </div>
              </div>
              <button className="btn btn-success btn-sm" onClick={() => onRunCommand(rc.name, rc.command, rc.args || [], rc.cwd)}><Play size={11} /></button>
              {rc.source !== 'idea' && (
                <button className="btn btn-ghost btn-sm" onClick={async () => { await api(`/api/run/configs?id=${rc.id}`, { method: 'DELETE' }); loadAll(); }}><Trash2 size={11} color="var(--red)" /></button>
              )}
            </div>
          ))}
          {runConfigs.length === 0 && !showAddRc && (
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              Automatically imports <code>.idea/runConfigurations/*.xml</code> and <code>.run/*.run.xml</code>, or create a custom run config above.
            </div>
          )}
        </div>
      )}

      {/* ==================== LSP SERVERS ==================== */}
      {tab === 'lsp' && (
        <div className="panel-body" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 2 }}>
            Zero-JVM stdio ↔ WebSocket bridge for native Language Servers:
          </div>
          {lspServers.map((srv) => (
            <div key={srv.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border)', borderRadius: 7 }}>
              {srv.installed ? <CheckCircle2 size={14} color="var(--green-bright)" /> : <XCircle size={14} color="var(--text-muted)" />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 12 }}>{srv.name}</div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {srv.installed ? srv.path : `Install '${srv.command}' to enable`}
                </div>
              </div>
              <span className={`pill ${srv.installed ? 'pill-green' : ''}`}>{srv.language}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
