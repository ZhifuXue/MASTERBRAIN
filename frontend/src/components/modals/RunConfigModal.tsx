import React, { useEffect, useState } from 'react';
import {
  Check, Coffee, Copy, Cpu, FolderOpen, Play, Plus, Rocket, Terminal, Trash2, Wrench,
} from 'lucide-react';
import { api } from '../../api/client';
import { RunConfig } from '../../types';

interface RunConfigModalProps {
  open: boolean;
  workspaceRoot: string;
  configs: RunConfig[];
  selectedId: string;
  createNewOnOpen?: boolean;
  onClose: () => void;
  onSaved: (nextConfigs: RunConfig[], activeConfigId: string, runImmediately?: RunConfig) => void;
}

const CONFIG_TEMPLATES: { type: string; label: string; defaultName: string; command: string; args: string }[] = [
  { type: 'maven', label: 'Maven', defaultName: 'Maven: clean package', command: 'mvn', args: 'clean package -DskipTests' },
  { type: 'spring-boot', label: 'Spring Boot', defaultName: 'Spring Boot: run', command: 'mvn', args: 'spring-boot:run' },
  { type: 'gradle', label: 'Gradle', defaultName: 'Gradle: build', command: './gradlew', args: 'build' },
  { type: 'python', label: 'Python', defaultName: 'Python: main.py', command: 'python3', args: 'main.py' },
  { type: 'pytest', label: 'Pytest', defaultName: 'Pytest: all tests', command: 'pytest', args: '-v' },
  { type: 'java', label: 'Java Application', defaultName: 'Java: Main', command: 'java', args: '-cp target/classes Main' },
  { type: 'junit', label: 'JUnit Test', defaultName: 'JUnit: All Tests', command: 'mvn', args: 'test' },
  { type: 'go', label: 'Go Build / Run', defaultName: 'Go: run .', command: 'go', args: 'run .' },
  { type: 'npm', label: 'npm / Node.js', defaultName: 'npm: dev', command: 'npm', args: 'run dev' },
  { type: 'shell', label: 'Shell / Custom Command', defaultName: 'Shell Script', command: 'sh', args: '-c "echo Hello MASTERBRAIN"' },
];

function splitArgs(raw: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    out.push(m[1] ?? m[2] ?? m[3]);
  }
  return out;
}

function formatEnvLines(env?: Record<string, string>): string {
  if (!env) return '';
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseEnvLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) {
      out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
    }
  }
  return out;
}

export const RunConfigModal: React.FC<RunConfigModalProps> = ({
  open,
  workspaceRoot,
  configs,
  selectedId,
  createNewOnOpen = false,
  onClose,
  onSaved,
}) => {
  const [items, setItems] = useState<RunConfig[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [argsText, setArgsText] = useState('');
  const [envText, setEnvText] = useState('');
  const [dirtyIds, setDirtyIds] = useState<Set<string>>(new Set());
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const makeFromTemplate = (tplType: string): RunConfig => {
    const tpl = CONFIG_TEMPLATES.find((t) => t.type === tplType) || CONFIG_TEMPLATES[0];
    return {
      id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: tpl.defaultName,
      type: tpl.type,
      command: tpl.command,
      args: splitArgs(tpl.args),
      cwd: workspaceRoot || '',
      workspaceRoot: workspaceRoot || '',
      env: {},
      source: 'user',
    };
  };

  useEffect(() => {
    if (!open) return;
    setError('');
    setShowAddMenu(false);
    if (configs.length === 0 || createNewOnOpen) {
      const fresh = makeFromTemplate('maven');
      const cloned = configs.map((c) => ({ ...c, args: [...(c.args || [])], env: { ...(c.env || {}) } }));
      const next = [...cloned, fresh];
      setItems(next);
      setDirtyIds(new Set([fresh.id]));
      setActiveIdx(next.length - 1);
      setArgsText((fresh.args || []).join(' '));
      setEnvText('');
    } else {
      const cloned = configs.map((c) => ({ ...c, args: [...(c.args || [])], env: { ...(c.env || {}) } }));
      setItems(cloned);
      setDirtyIds(new Set());
      const found = Math.max(0, cloned.findIndex((c) => c.id === selectedId));
      setActiveIdx(found);
      setArgsText((cloned[found]?.args || []).join(' '));
      setEnvText(formatEnvLines(cloned[found]?.env));
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showAddMenu) setShowAddMenu(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, showAddMenu, onClose]);

  if (!open) return null;

  const current = items[activeIdx] || null;

  const flushDraftIntoList = (baseList = items): RunConfig[] => {
    if (activeIdx < 0 || activeIdx >= baseList.length) return baseList;
    return baseList.map((it, i) =>
      i === activeIdx
        ? { ...it, args: splitArgs(argsText), env: parseEnvLines(envText) }
        : it
    );
  };

  const markDirty = (id?: string) => {
    if (!id) return;
    setDirtyIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const selectConfigAt = (idx: number, explicitList?: RunConfig[]) => {
    const synced = explicitList || flushDraftIntoList(items);
    if (!explicitList) setItems(synced);
    setActiveIdx(idx);
    const c = synced[idx];
    setArgsText((c?.args || []).join(' '));
    setEnvText(formatEnvLines(c?.env));
    setShowAddMenu(false);
  };

  const updateCurrent = (patch: Partial<RunConfig>) => {
    if (current?.id) markDirty(current.id);
    setItems((prev) =>
      prev.map((it, idx) => (idx === activeIdx ? { ...it, ...patch } : it))
    );
  };

  const addTemplate = (tplType: string) => {
    const synced = flushDraftIntoList(items);
    const fresh = makeFromTemplate(tplType);
    const next = [...synced, fresh];
    setItems(next);
    markDirty(fresh.id);
    selectConfigAt(next.length - 1, next);
    setShowAddMenu(false);
  };

  const duplicateCurrent = () => {
    if (!current) return;
    const synced = flushDraftIntoList(items);
    const copy: RunConfig = {
      ...current,
      id: `rc-${Date.now()}`,
      name: `${current.name} (Copy)`,
      args: splitArgs(argsText),
      env: parseEnvLines(envText),
      workspaceRoot: workspaceRoot || current.workspaceRoot || '',
      source: 'user',
    };
    const next = [...synced, copy];
    setItems(next);
    markDirty(copy.id);
    selectConfigAt(next.length - 1, next);
  };

  const deleteCurrent = async () => {
    if (!current) return;
    if (current.id && !current.id.startsWith('auto-') && !current.id.startsWith('idea-')) {
      await api(`/api/run/configs?id=${encodeURIComponent(current.id)}`, { method: 'DELETE' }).catch(() => {});
    }
    const next = items.filter((_, i) => i !== activeIdx);
    setItems(next);
    if (next.length > 0) {
      selectConfigAt(Math.max(0, activeIdx - 1), next);
    }
  };

  const handleSave = async (runNow: boolean) => {
    if (!current) {
      onSaved([], '');
      onClose();
      return;
    }
    const syncedList = flushDraftIntoList(items);
    const activeCfg = syncedList[activeIdx];
    if (!activeCfg.name.trim() || !activeCfg.command.trim()) {
      setError('请填写配置名称 (Name) 与执行命令 (Command)');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const toPersist = syncedList.filter(
        (it, idx) => idx === activeIdx || dirtyIds.has(it.id)
      );
      let finalizedActive: RunConfig = activeCfg;
      for (const cfg of toPersist) {
        if (!cfg.name.trim() || !cfg.command.trim()) continue;
        const payload: RunConfig = {
          ...cfg,
          name: cfg.name.trim(),
          command: cfg.command.trim(),
          cwd: (cfg.cwd || workspaceRoot || '').trim(),
          workspaceRoot: cfg.workspaceRoot || workspaceRoot || '',
          source: 'user',
        };
        if (cfg.id === activeCfg.id) finalizedActive = payload;
        await api<RunConfig[]>('/api/run/configs', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      const allConfigs = await api<RunConfig[]>('/api/run/configs');
      onSaved(allConfigs || [finalizedActive], finalizedActive.id, runNow ? finalizedActive : undefined);
      onClose();
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="run-config-modal"
        style={{ width: 780, maxWidth: '95vw', height: 520, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => { e.stopPropagation(); if (showAddMenu) setShowAddMenu(false); }}
      >
        <div className="panel-header" style={{ padding: '10px 14px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700 }}>
            <Play size={13.5} color="var(--green-bright)" /> Run/Debug Configurations (运行与调试配置管理)
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '235px 1fr' }}>
          {/* Left Configuration List + Toolbar */}
          <div style={{ borderRight: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 4, position: 'relative' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="run-config-add-template-btn"
                onClick={() => setShowAddMenu((s) => !s)}
                title="新建运行配置 (Add New Configuration)"
              >
                <Plus size={12} /> 新建
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!current} onClick={duplicateCurrent} title="复制当前配置">
                <Copy size={12} />
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!current} onClick={deleteCurrent} title="删除当前配置">
                <Trash2 size={12} color="var(--red)" />
              </button>

              {showAddMenu && (
                <div
                  style={{
                    position: 'absolute',
                    top: 34,
                    left: 8,
                    right: 8,
                    zIndex: 50,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: 8,
                    boxShadow: '0 12px 28px rgba(0,0,0,0.45)',
                    padding: 4,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  {CONFIG_TEMPLATES.map((t) => (
                    <button
                      key={t.type}
                      type="button"
                      onClick={() => addTemplate(t.type)}
                      style={{
                        textAlign: 'left',
                        padding: '6px 9px',
                        borderRadius: 5,
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-primary)',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      + {t.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
              {items.map((it, idx) => {
                const active = idx === activeIdx;
                return (
                  <button
                    key={it.id || idx}
                    type="button"
                    onClick={() => selectConfigAt(idx)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '7px 9px',
                      borderRadius: 6,
                      border: 'none',
                      cursor: 'pointer',
                      textAlign: 'left',
                      fontSize: 12,
                      background: active ? 'var(--bg-active)' : 'transparent',
                      color: active ? 'var(--accent-text)' : 'var(--text-primary)',
                      boxShadow: active ? 'inset 2px 0 0 var(--accent)' : 'none',
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: active ? 600 : 400 }}>
                      {it.name || 'Unnamed'}
                    </span>
                    <span style={{ fontSize: 9.5, opacity: 0.75, textTransform: 'uppercase' }}>{it.type}</span>
                  </button>
                );
              })}
              {items.length === 0 && (
                <div style={{ padding: 16, fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'center' }}>
                  点击左上角「+ 新建」添加 Maven / Python / Java / Go / Node 运行配置
                </div>
              )}
            </div>
          </div>

          {/* Right Editor Form */}
          <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {current ? (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>配置名称 (Name)</span>
                    <input
                      className="input"
                      data-testid="run-config-name-input"
                      value={current.name}
                      onChange={(e) => updateCurrent({ name: e.target.value })}
                      placeholder="例如: Spring Boot API"
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>类型模板 (Type)</span>
                    <select
                      className="select"
                      value={current.type || 'shell'}
                      onChange={(e) => {
                        const t = e.target.value;
                        const tpl = CONFIG_TEMPLATES.find((x) => x.type === t);
                        updateCurrent({
                          type: t,
                          command: tpl ? tpl.command : current.command,
                        });
                        if (tpl && !argsText.trim()) setArgsText(tpl.args);
                      }}
                    >
                      {CONFIG_TEMPLATES.map((t) => (
                        <option key={t.type} value={t.type}>{t.label}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>执行程序 (Command)</span>
                    <input
                      className="input mono"
                      data-testid="run-config-cmd-input"
                      value={current.command}
                      onChange={(e) => updateCurrent({ command: e.target.value })}
                      placeholder="mvn / python3 / go / npm"
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>参数 / Maven Goals (Arguments)</span>
                    <input
                      className="input mono"
                      data-testid="run-config-args-input"
                      value={argsText}
                      onChange={(e) => setArgsText(e.target.value)}
                      placeholder="clean package / main.py / run dev"
                    />
                  </label>
                </div>

                {(current.type === 'maven' || current.type === 'spring-boot' || current.command === 'mvn') && (
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>快捷生命周期:</span>
                    {['clean compile', 'clean test', 'clean package -DskipTests', 'spring-boot:run', 'dependency:tree'].map((g) => (
                      <button
                        key={g}
                        type="button"
                        className="btn btn-sm mono"
                        style={{ height: 22, fontSize: 10.5 }}
                        onClick={() => {
                          setArgsText(g);
                          updateCurrent({ name: `Maven: ${g.split(' ')[0] === 'clean' ? g.split(' ')[1] : g}` });
                        }}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                )}

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>工作目录 (Working Directory)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      value={current.cwd ?? workspaceRoot}
                      onChange={(e) => updateCurrent({ cwd: e.target.value })}
                      placeholder={workspaceRoot || '/path/to/project'}
                    />
                    {window.jetlite?.openFolderDialog && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          const p = await window.jetlite!.openFolderDialog();
                          if (p) updateCurrent({ cwd: p });
                        }}
                      >
                        <FolderOpen size={12.5} />
                      </button>
                    )}
                  </div>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>环境变量 (Environment Variables，每行一个 KEY=VALUE)</span>
                  <textarea
                    className="input mono"
                    rows={3}
                    style={{ resize: 'vertical', padding: '6px 8px', fontSize: 11.5 }}
                    placeholder={'SPRING_PROFILES_ACTIVE=dev\nPORT=8080'}
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                  />
                </label>

                {error && (
                  <div style={{ padding: '6px 10px', borderRadius: 6, background: 'var(--red-soft)', color: 'var(--red)', fontSize: 11.5 }}>
                    {error}
                  </div>
                )}
              </>
            ) : (
              <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--text-muted)' }}>
                <Wrench size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>当前暂无选中的运行配置</div>
                <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 10 }} onClick={() => addTemplate('maven')}>
                  <Plus size={12} /> 立即创建配置
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
          }}
        >
          <button type="button" className="btn" onClick={onClose}>
            取消 (Cancel)
          </button>
          <button
            type="button"
            className="btn"
            data-testid="run-config-save-btn"
            disabled={saving || !current}
            onClick={() => handleSave(false)}
          >
            <Check size={12.5} /> 保存配置 (Save)
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="run-config-save-run-btn"
            disabled={saving || !current}
            onClick={() => handleSave(true)}
          >
            <Play size={12.5} /> 保存并立即运行 (Save &amp; Run)
          </button>
        </div>
      </div>
    </div>
  );
};

export default RunConfigModal;
