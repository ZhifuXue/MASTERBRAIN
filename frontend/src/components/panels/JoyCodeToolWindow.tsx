import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Send, Plus, Sparkles, GitBranch, FileCode2, AlertTriangle, Database,
  Play, Check, RotateCcw, Eye, Square, Cpu, Layers, Slash, AtSign,
  FolderSearch, ChevronDown, Trash2, CheckCircle2, Clock
} from 'lucide-react';
import { api, streamSSE } from '../../api/client';
import { AIProvider, OpenTab, PlannedFileChange, VisualEditPlan } from '../../types';

export interface JoyCodeToolWindowProps {
  workspaceRoot: string;
  activeTab?: OpenTab;
  selectedText?: string;
  pendingPrompt?: { text: string; nonce: number } | null;
  onOpenDiff?: (change: PlannedFileChange) => void;
  onFilesChanged?: (paths: string[]) => void;
  onToast?: (msg: string) => void;
}

type JoyMode = 'agent' | 'plan' | 'ask';

interface JoyContextChip {
  id: string;
  kind: 'file' | 'selection' | 'git-diff' | 'diagnostics' | 'db-schema' | 'workspace-file';
  label: string;
  content?: string;
  path?: string;
}

interface JoyMessage {
  id: string;
  role: 'user' | 'assistant';
  mode: JoyMode;
  text: string;
  ts: number;
  plan?: VisualEditPlan | null;
  appliedCheckpointId?: string;
  approvedPlan?: boolean;
}

interface JoySession {
  id: string;
  title: string;
  mode: JoyMode;
  messages: JoyMessage[];
  createdAt: number;
}

const SLASH_COMMANDS = [
  { cmd: '/explain', label: '解释当前代码逻辑与核心链路', prompt: '请详细解释所附代码的核心架构、数据流与潜在边界条件：' },
  { cmd: '/test', label: '生成完整单元测试（含边界场景）', prompt: '请为当前文件/选中代码生成可直接运行的单元测试（覆盖正常与异常边界）：' },
  { cmd: '/fix', label: '诊断并修复 Bug / 编译错误', prompt: '请分析并修复以下代码中的 Bug 或静态诊断问题，并直接输出可应用的修改代码块：' },
  { cmd: '/review', label: 'AI Code Review（安全 / 性能 / 规范）', prompt: '请对当前改动或文件执行严格的 Code Review（安全性、并发、空指针、性能与可读性）：' },
  { cmd: '/doc', label: '补全函数注释 / Docstring / Javadoc', prompt: '请为当前代码补全规范的文档注释（Javadoc / Google Docstring / JSDoc）：' },
  { cmd: '/commit', label: '基于 Git Diff 生成规范提交信息', prompt: '请根据当前 Git Diff 生成符合 Conventional Commits 规范的中文提交说明：' },
  { cmd: '/plan', label: '拆解多文件改造方案（先规划后执行）', prompt: '请先给出清晰的分步改造方案与涉及文件清单（Plan），确认后再执行修改：' },
];

export const JoyCodeToolWindow: React.FC<JoyCodeToolWindowProps> = React.memo(({
  workspaceRoot,
  activeTab,
  selectedText,
  pendingPrompt,
  onOpenDiff,
  onFilesChanged,
  onToast,
}) => {
  const [sessions, setSessions] = useState<JoySession[]>(() => [{
    id: 'jc-1',
    title: '任务 #1',
    mode: 'agent',
    messages: [],
    createdAt: Date.now(),
  }]);
  const [activeSessionId, setActiveSessionId] = useState('jc-1');
  const [mode, setMode] = useState<JoyMode>('agent');
  const [input, setInput] = useState('');
  const [chips, setChips] = useState<JoyContextChip[]>([]);
  const [showAtMenu, setShowAtMenu] = useState(false);
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const [fileQuery, setFileQuery] = useState('');
  const [fileResults, setFileResults] = useState<any[]>([]);
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [showGatewayBar, setShowGatewayBar] = useState(false);
  const [commitPluginInfo, setCommitPluginInfo] = useState<any>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0],
    [sessions, activeSessionId]
  );

  useEffect(() => {
    if (!showAtMenu && !showSlashMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAtMenu(false);
        setShowSlashMenu(false);
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('[data-testid="joycode-at-popover"]') || el?.closest?.('[data-testid="joycode-slash-popover"]')) return;
      if (el?.closest?.('button[title="引用 @ 上下文"]') || el?.closest?.('button[title="快捷 / 斜杠命令"]')) return;
      setShowAtMenu(false);
      setShowSlashMenu(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClickOutside);
    };
  }, [showAtMenu, showSlashMenu]);

  useEffect(() => {
    api<AIProvider[]>('/api/ai/providers').then((list) => {
      const arr = list || [];
      setProviders(arr);
      const preferred =
        arr.find((p) => p.id === 'jd-devhelper' && (p.detected || p.apiKey)) ||
        arr.find((p) => p.detected || p.apiKey) ||
        arr[0];
      if (preferred) setSelectedProviderId(preferred.id);
    }).catch(() => {});
    api<any>('/api/jetbrains/commit-plugins').then(setCommitPluginInfo).catch(() => {});
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.messages.length, streaming]);

  // Search project files for @ file mention
  useEffect(() => {
    if (!showAtMenu) return;
    const t = setTimeout(async () => {
      try {
        const res = await api<any>(`/api/search/everywhere?q=${encodeURIComponent(fileQuery || '')}&limit=8`);
        setFileResults(res?.files || []);
      } catch {
        setFileResults([]);
      }
    }, 120);
    return () => clearTimeout(t);
  }, [showAtMenu, fileQuery]);

  const addChip = (chip: JoyContextChip) => {
    setChips((prev) => (prev.some((c) => c.id === chip.id) ? prev : [...prev, chip]));
    setShowAtMenu(false);
  };

  const attachGitDiff = async () => {
    try {
      const res = await api<{ diff: string }>('/api/git/diff-all?includeUntracked=true');
      addChip({
        id: 'git-diff',
        kind: 'git-diff',
        label: 'Git Diff',
        content: (res?.diff || '').slice(0, 12000),
      });
    } catch {
      onToast?.('未检测到 Git 变更');
    }
  };

  const attachDiagnostics = async () => {
    if (!activeTab?.path) {
      onToast?.('请先打开一个代码文件');
      return;
    }
    try {
      const diags = await api<any[]>('/api/diagnostics/check', {
        method: 'POST',
        body: JSON.stringify({ path: activeTab.path, content: activeTab.content }),
      });
      addChip({
        id: 'diagnostics',
        kind: 'diagnostics',
        label: `诊断 (${diags?.length || 0})`,
        content: JSON.stringify(diags || [], null, 2).slice(0, 6000),
      });
    } catch {}
  };

  const attachDBSchema = async () => {
    try {
      const res = await api<{ summary: string }>('/api/db/schema-summary');
      if (!res?.summary) {
        onToast?.('尚未连接数据库');
        return;
      }
      addChip({
        id: 'db-schema',
        kind: 'db-schema',
        label: 'DB Schema',
        content: res.summary.slice(0, 8000),
      });
    } catch {
      onToast?.('获取数据库 Schema 失败');
    }
  };

  const attachWorkspaceFile = async (f: any) => {
    try {
      const fc = await api<{ content: string }>(`/api/fs/read?path=${encodeURIComponent(f.path)}`);
      addChip({
        id: `file:${f.path}`,
        kind: 'workspace-file',
        label: f.relPath || f.name,
        path: f.path,
        content: (fc?.content || '').slice(0, 12000),
      });
    } catch {}
  };

  const createNewSession = () => {
    const id = `jc-${Date.now()}`;
    const num = sessions.length + 1;
    const ns: JoySession = { id, title: `任务 #${num}`, mode, messages: [], createdAt: Date.now() };
    setSessions((prev) => [...prev, ns]);
    setActiveSessionId(id);
    setChips([]);
  };

  const updateSessionMessages = (sid: string, fn: (msgs: JoyMessage[]) => JoyMessage[]) => {
    setSessions((prev) => prev.map((s) => (s.id === sid ? { ...s, messages: fn(s.messages) } : s)));
  };

  const sendPrompt = async (overrideText?: string, forceMode?: JoyMode) => {
    const promptText = (overrideText ?? input).trim();
    if (!promptText || streaming) return;
    const runMode = forceMode || mode;
    const sid = activeSession.id;

    // Build structured ContextAttachment payload matching backend ai.PromptRequest
    const attachments: Array<{ kind: string; title: string; path?: string; content: string }> = [];
    if (activeTab?.path && !chips.some((c) => c.id === 'active-file')) {
      attachments.push({
        kind: 'file',
        title: activeTab.relPath || activeTab.title || 'Active File',
        path: activeTab.path,
        content: (activeTab.content || '').slice(0, 12000),
      });
    }
    if (selectedText?.trim()) {
      attachments.push({
        kind: 'selection',
        title: 'Selected Code',
        path: activeTab?.path || '',
        content: selectedText.slice(0, 6000),
      });
    }
    for (const c of chips) {
      attachments.push({
        kind: c.kind === 'git-diff' ? 'git-diff' : c.kind === 'db-schema' ? 'db-schema' : 'file',
        title: c.label,
        path: c.path || '',
        content: c.content || '',
      });
    }
    const modePrefix =
      runMode === 'plan'
        ? '[JoyCode Plan 模式] 请先输出分步骤实施计划（涉及文件、改造点、风险与验证步骤），等待开发者确认后再输出完整改动代码。\n\n'
        : runMode === 'agent'
        ? '[JoyCode Agent 模式] 请直接分析工程上下文并给出精准可落地的代码修改方案（使用带文件路径标题的 fenced code block 如 ```ts:path/to/file.ts 方便一键 Diff 与应用）。\n\n'
        : '[JoyCode Ask 模式] 仅解答与分析代码问题，不修改文件。\n\n';

    const userMsg: JoyMessage = {
      id: `m-${Date.now()}-u`,
      role: 'user',
      mode: runMode,
      text: promptText,
      ts: Date.now(),
    };
    const asstId = `m-${Date.now()}-a`;
    const asstMsg: JoyMessage = {
      id: asstId,
      role: 'assistant',
      mode: runMode,
      text: '',
      ts: Date.now(),
    };

    updateSessionMessages(sid, (prev) => [...prev, userMsg, asstMsg]);
    if (activeSession.messages.length === 0) {
      setSessions((prev) => prev.map((s) => (s.id === sid ? { ...s, title: promptText.slice(0, 14) } : s)));
    }
    if (!overrideText) setInput('');
    setShowSlashMenu(false);
    setShowAtMenu(false);

    const provider = providers.find((p) => p.id === selectedProviderId) || providers[0];
    if (!provider || (!provider.detected && !provider.apiKey && provider.requiresKey)) {
      const localSummary =
        `[JoyCode 本地离线响应 · ${runMode.toUpperCase()} 模式]\n` +
        `已接收任务：「${promptText}」\n` +
        `附带上下文：${chips.length > 0 ? chips.map((c) => '@' + c.label).join('、') : (activeTab?.relPath || '当前工作区')}\n\n` +
        `提示：点击顶部「网关」配置或同步京东 DevHelper / JoyCode / DeepSeek / Claude / Codex 凭证后，即可实时流式执行多文件 Agent 改码与计划审批。`;
      updateSessionMessages(sid, (prev) =>
        prev.map((m) => (m.id === asstId ? { ...m, text: localSummary } : m))
      );
      return;
    }

    setStreaming(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let acc = '';
    const toolLogs: string[] = [];
    try {
      await streamSSE(
        '/api/ai/stream',
        {
          providerId: provider.id,
          model: provider.model,
          action: runMode === 'agent' ? 'visual-edit' : 'chat',
          prompt: modePrefix + promptText,
          workspace: workspaceRoot,
          includeProject: Boolean(workspaceRoot),
          attachments,
        },
        (evt) => {
          if (evt.type === 'chunk' || evt.type === 'text') {
            acc += evt.data;
            updateSessionMessages(sid, (prev) =>
              prev.map((m) => (m.id === asstId ? { ...m, text: acc } : m))
            );
          } else if (evt.type === 'tool') {
            toolLogs.push(evt.data);
            if (!acc) {
              updateSessionMessages(sid, (prev) =>
                prev.map((m) => (m.id === asstId ? { ...m, text: `🔧 正在检索项目：${toolLogs.join(' → ')}...` } : m))
              );
            }
          } else if (evt.type === 'error') {
            acc += `\n[Error] ${evt.data}`;
            updateSessionMessages(sid, (prev) =>
              prev.map((m) => (m.id === asstId ? { ...m, text: acc } : m))
            );
          }
        },
        ctrl.signal
      );

      // Parse visual multi-file edit plan in Agent mode
      if (acc.includes('```') && runMode === 'agent') {
        try {
          const plan = await api<VisualEditPlan>('/api/ai/parse-plan', {
            method: 'POST',
            body: JSON.stringify({
              activeRelPath: activeTab?.relPath || '',
              activeContent: activeTab?.content || '',
              aiOutput: acc,
            }),
          });
          if (plan?.changes?.length > 0) {
            updateSessionMessages(sid, (prev) =>
              prev.map((m) => (m.id === asstId ? { ...m, plan } : m))
            );
          }
        } catch {}
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        updateSessionMessages(sid, (prev) =>
          prev.map((m) => (m.id === asstId ? { ...m, text: acc || `请求失败: ${err?.message || err}` } : m))
        );
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const sendPromptRef = useRef(sendPrompt);
  sendPromptRef.current = sendPrompt;
  useEffect(() => {
    if (pendingPrompt?.text) {
      sendPromptRef.current(pendingPrompt.text);
    }
  }, [pendingPrompt?.nonce]);

  const applyPlan = async (msgId: string, plan: VisualEditPlan) => {
    try {
      const res = await api<any>('/api/ai/apply-plan', {
        method: 'POST',
        body: JSON.stringify({
          summary: `JoyCode Agent (${plan.changes.length} files)`,
          changes: plan.changes.map((c) => ({ path: c.path, content: c.proposed })),
        }),
      });
      updateSessionMessages(activeSession.id, (prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, appliedCheckpointId: res.checkpointId } : m))
      );
      onFilesChanged?.(res.appliedPaths || []);
      onToast?.(`JoyCode 已应用 ${plan.changes.length} 处文件修改`);
    } catch (err: any) {
      onToast?.(`应用失败: ${err.message}`);
    }
  };

  const rollbackPlan = async (msgId: string, checkpointId: string) => {
    try {
      const res = await api<any>('/api/ai/rollback', {
        method: 'POST',
        body: JSON.stringify({ checkpointId }),
      });
      updateSessionMessages(activeSession.id, (prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, appliedCheckpointId: undefined } : m))
      );
      onFilesChanged?.(res.restoredPaths || []);
      onToast?.('已回滚 JoyCode 修改');
    } catch (err: any) {
      onToast?.(`回滚失败: ${err.message}`);
    }
  };

  const handleInputChange = (val: string) => {
    setInput(val);
    setShowSlashMenu(val.startsWith('/') && !val.includes(' '));
    if (val.endsWith('@')) setShowAtMenu(true);
  };

  const modeMeta: Record<JoyMode, { label: string; desc: string; color: string }> = {
    agent: { label: 'Agent', desc: '自主规划与多文件改码', color: '#ff6b4a' },
    plan: { label: 'Plan', desc: '先出方案，确认后执行', color: '#4b85f7' },
    ask: { label: 'Ask', desc: '代码问答与原理解析', color: '#38bdf8' },
  };

  return (
    <div
      data-testid="joycode-toolwindow"
      style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg-panel)' }}
    >
      {/* JoyCode Authentic Top Header */}
      <div
        style={{
          padding: '8px 10px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: 'linear-gradient(135deg, rgba(229,57,53,0.08) 0%, rgba(75,133,247,0.08) 100%)',
        }}
      >
        <div
          style={{
            width: 22, height: 22, borderRadius: 6, flexShrink: 0,
            background: 'linear-gradient(135deg, #e53935 0%, #ff6b4a 55%, #4b85f7 100%)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: '#fff', fontWeight: 800, fontSize: 11, letterSpacing: -0.5,
          }}
        >
          JC
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ fontWeight: 700, fontSize: 12.5 }}>JoyCode</span>
            <span className="pill" style={{ fontSize: 9.5, padding: '1px 5px', background: 'rgba(255,107,74,0.16)', color: '#ff8a6b' }}>
              IDEA 插件
            </span>
          </div>
        </div>
        <button
          className="btn btn-ghost btn-sm"
          title="新建并行会话"
          data-testid="joycode-new-session"
          onClick={createNewSession}
        >
          <Plus size={12} /> 新会话
        </button>
        <button
          className={`btn btn-sm ${showGatewayBar ? 'btn-primary' : 'btn-ghost'}`}
          title="JoyCode / DevHelper 模型网关与 Skills"
          onClick={() => setShowGatewayBar((v) => !v)}
        >
          <Cpu size={12} /> 网关
        </button>
      </div>

      {/* Parallel Multi-Session Strip */}
      <div
        style={{
          display: 'flex', alignItems: 'center', gap: 4, padding: '5px 8px',
          borderBottom: '1px solid var(--border)', overflowX: 'auto', background: 'var(--bg-panel-alt)',
        }}
      >
        {sessions.map((s) => (
          <div
            key={s.id}
            onClick={() => { setActiveSessionId(s.id); setMode(s.mode); }}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 5,
              padding: '3px 8px', borderRadius: 6, fontSize: 11, cursor: 'pointer', flexShrink: 0,
              background: s.id === activeSession.id ? 'var(--bg-selected)' : 'transparent',
              border: `1px solid ${s.id === activeSession.id ? 'var(--accent)' : 'var(--border)'}`,
              color: s.id === activeSession.id ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <Clock size={10} />
            <span>{s.title}</span>
            {sessions.length > 1 && (
              <Trash2
                size={10}
                onClick={(e) => {
                  e.stopPropagation();
                  const next = sessions.filter((x) => x.id !== s.id);
                  setSessions(next);
                  if (activeSessionId === s.id && next[0]) setActiveSessionId(next[0].id);
                }}
              />
            )}
          </div>
        ))}
      </div>

      {/* Optional Gateway & Skills Settings Bar */}
      {showGatewayBar && (
        <div
          style={{
            padding: '8px 10px', borderBottom: '1px solid var(--border)',
            background: 'var(--bg-editor)', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ color: 'var(--text-secondary)', minWidth: 52 }}>引擎:</span>
            <select
              className="select"
              style={{ flex: 1, fontSize: 11.5 }}
              value={selectedProviderId}
              onChange={(e) => setSelectedProviderId(e.target.value)}
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.model ? `(${p.model})` : ''} {p.detected || p.apiKey ? '✓' : ''}
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', color: 'var(--text-secondary)' }}>
            <span className="pill pill-green">Skills 就绪</span>
            <span className="pill pill-blue">MCP / Hooks</span>
            {commitPluginInfo?.gatewayBaseUrl && (
              <span className="pill pill-orange">已同步 DevHelper 网关</span>
            )}
          </div>
        </div>
      )}

      {/* Messages & Welcome Empty State */}
      <div className="panel-body" style={{ flex: 1, padding: 10, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto' }}>
        {activeSession.messages.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 12 }}>
            <div style={{ textAlign: 'center', padding: '12px 6px' }}>
              <div
                style={{
                  width: 38, height: 38, borderRadius: 11, margin: '0 auto 8px',
                  background: 'linear-gradient(135deg, #e53935 0%, #ff6b4a 55%, #4b85f7 100%)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 800, fontSize: 16,
                }}
              >
                JC
              </div>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>JoyCode 智能研发工作台</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                {modeMeta[mode].label} 模式 · {modeMeta[mode].desc}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {SLASH_COMMANDS.slice(0, 6).map((sc) => (
                <button
                  key={sc.cmd}
                  className="btn btn-sm"
                  style={{ justifyContent: 'flex-start', padding: '7px 8px', height: 'auto', textAlign: 'left', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}
                  onClick={() => sendPrompt(`${sc.cmd} ${sc.prompt}`)}
                >
                  <span className="mono" style={{ color: '#ff8a6b', fontWeight: 700, fontSize: 11 }}>{sc.cmd}</span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-secondary)', whiteSpace: 'normal', lineHeight: 1.3 }}>{sc.label}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          activeSession.messages.map((m) => (
            <div
              key={m.id}
              style={{
                borderRadius: 9,
                padding: '9px 11px',
                border: `1px solid ${m.role === 'user' ? 'var(--accent)' : 'var(--border)'}`,
                background: m.role === 'user' ? 'rgba(59,124,246,0.1)' : 'var(--bg-panel-alt)',
                fontSize: 12,
                lineHeight: 1.55,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, fontSize: 10.5, color: 'var(--text-secondary)' }}>
                <span style={{ fontWeight: 700, color: m.role === 'user' ? 'var(--accent-text)' : '#ff8a6b' }}>
                  {m.role === 'user' ? 'You' : 'JoyCode'}
                </span>
                <span className="pill" style={{ fontSize: 9.5, padding: '0 5px' }}>{m.mode.toUpperCase()}</span>
              </div>
              <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {m.text || (streaming ? '思考中...' : '')}
              </div>

              {/* Plan Mode Confirmation CTA */}
              {m.role === 'assistant' && m.mode === 'plan' && m.text && !m.approvedPlan && !streaming && (
                <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      updateSessionMessages(activeSession.id, (prev) =>
                        prev.map((x) => (x.id === m.id ? { ...x, approvedPlan: true } : x))
                      );
                      setMode('agent');
                      sendPrompt('方案已确认，请按上述 Plan 开始执行代码修改并输出完整改动代码块。', 'agent');
                    }}
                  >
                    <Play size={11} /> 确认方案并转为 Agent 执行
                  </button>
                </div>
              )}

              {/* Visual Multi-File Diff Cards */}
              {m.plan && m.plan.changes.length > 0 && (
                <div style={{ marginTop: 9, borderTop: '1px solid var(--border)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                    <span style={{ fontWeight: 600 }}>
                      待审查改动 ({m.plan.changes.length} 文件 · +{m.plan.totalAdditions}/-{m.plan.totalDeletions})
                    </span>
                    {m.appliedCheckpointId ? (
                      <button className="btn btn-sm" onClick={() => rollbackPlan(m.id, m.appliedCheckpointId!)}>
                        <RotateCcw size={11} /> 撤销全部
                      </button>
                    ) : (
                      <button className="btn btn-success btn-sm" onClick={() => applyPlan(m.id, m.plan!)}>
                        <Check size={11} /> 一键应用
                      </button>
                    )}
                  </div>
                  {m.plan.changes.map((chg) => (
                    <div
                      key={chg.id}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6, padding: '5px 7px',
                        borderRadius: 6, background: 'var(--bg-editor)', border: '1px solid var(--border)', fontSize: 11,
                      }}
                    >
                      <FileCode2 size={12} color="var(--cyan)" />
                      <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{chg.path}</span>
                      <span style={{ color: 'var(--green-bright)' }}>+{chg.additions}</span>
                      <span style={{ color: 'var(--red)' }}>-{chg.deletions}</span>
                      {onOpenDiff && (
                        <button className="btn btn-ghost btn-sm" style={{ padding: '2px 5px' }} onClick={() => onOpenDiff(chg)}>
                          <Eye size={11} /> Diff
                        </button>
                      )}
                    </div>
                  ))}
                  {m.appliedCheckpointId && (
                    <div style={{ fontSize: 10.5, color: 'var(--green-bright)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={11} /> 已安全写入工作区（支持随时一键回滚）
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Bottom Composer with 3-Mode Switcher + @ Context + / Slash Popovers */}
      <div style={{ padding: 8, borderTop: '1px solid var(--border)', background: 'var(--bg-panel-alt)', position: 'relative' }}>
        {/* @ Context Picker Popover */}
        {showAtMenu && (
          <div
            data-testid="joycode-at-popover"
            style={{
              position: 'absolute', left: 8, right: 8, bottom: '100%', marginBottom: 6,
              background: 'var(--bg-panel)', border: '1px solid var(--border-strong)',
              borderRadius: 9, boxShadow: 'var(--shadow-lg)', padding: 6, zIndex: 40,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)', padding: '2px 4px 5px' }}>
              添加 @ 上下文引用
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
              {activeTab?.path && (
                <button
                  className="btn btn-sm"
                  onClick={() => addChip({ id: 'active-file', kind: 'file', label: activeTab.relPath || activeTab.title, path: activeTab.path, content: (activeTab.content || '').slice(0, 12000) })}
                >
                  <FileCode2 size={11} /> 当前文件
                </button>
              )}
              {selectedText?.trim() && (
                <button
                  className="btn btn-sm"
                  onClick={() => addChip({ id: 'selection', kind: 'selection', label: '选中代码', content: selectedText.slice(0, 6000) })}
                >
                  <Sparkles size={11} /> 选中代码
                </button>
              )}
              <button className="btn btn-sm" onClick={attachGitDiff}><GitBranch size={11} /> Git Diff</button>
              <button className="btn btn-sm" onClick={attachDiagnostics}><AlertTriangle size={11} /> 代码诊断</button>
              <button className="btn btn-sm" onClick={attachDBSchema}><Database size={11} /> DB Schema</button>
            </div>
            <input
              className="input"
              style={{ width: '100%', fontSize: 11.5, padding: '4px 7px', marginBottom: 4 }}
              placeholder="搜索工程文件添加上下文..."
              value={fileQuery}
              onChange={(e) => setFileQuery(e.target.value)}
            />
            <div style={{ maxHeight: 130, overflowY: 'auto' }}>
              {fileResults.map((f) => (
                <div key={f.path} className="tree-row" style={{ fontSize: 11.5 }} onClick={() => attachWorkspaceFile(f)}>
                  <FolderSearch size={11} color="var(--cyan)" />
                  <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.relPath || f.name}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* / Slash Commands Popover */}
        {showSlashMenu && (
          <div
            data-testid="joycode-slash-popover"
            style={{
              position: 'absolute', left: 8, right: 8, bottom: '100%', marginBottom: 6,
              background: 'var(--bg-panel)', border: '1px solid var(--border-strong)',
              borderRadius: 9, boxShadow: 'var(--shadow-lg)', padding: 5, zIndex: 40,
            }}
          >
            {SLASH_COMMANDS.filter((s) => s.cmd.startsWith(input.trim() || '/')).map((sc) => (
              <div
                key={sc.cmd}
                className="tree-row"
                style={{ justifyContent: 'space-between', padding: '5px 7px' }}
                onClick={() => {
                  setInput(`${sc.cmd} ${sc.prompt}`);
                  setShowSlashMenu(false);
                }}
              >
                <span className="mono" style={{ color: '#ff8a6b', fontWeight: 700, fontSize: 11.5 }}>{sc.cmd}</span>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{sc.label}</span>
              </div>
            ))}
          </div>
        )}

        {/* Attached Context Chips */}
        {chips.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            {chips.map((c) => (
              <span
                key={c.id}
                className="pill pill-blue"
                style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                onClick={() => setChips((prev) => prev.filter((x) => x.id !== c.id))}
                title="点击移除上下文"
              >
                @{c.label} ×
              </span>
            ))}
          </div>
        )}

        <textarea
          className="textarea"
          rows={3}
          data-testid="joycode-input"
          placeholder={`输入需求（@ 引用文件/Diff/Schema，/ 触发快捷指令，Enter 发送）...`}
          value={input}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendPrompt();
            }
          }}
        />

        {/* Mode Switcher + Action Controls */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, gap: 6 }}>
          <div className="segmented" data-testid="joycode-mode-switcher">
            {(['agent', 'plan', 'ask'] as JoyMode[]).map((m) => (
              <button
                key={m}
                data-testid={`joycode-mode-${m}`}
                className={`seg-btn ${mode === m ? 'active' : ''}`}
                style={{ padding: '2px 8px', fontSize: 11 }}
                onClick={() => setMode(m)}
              >
                {modeMeta[m].label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              className="btn btn-ghost btn-sm"
              style={{ padding: '3px 6px' }}
              title="引用 @ 上下文"
              onClick={() => { setShowAtMenu((v) => !v); setShowSlashMenu(false); }}
            >
              <AtSign size={12} />
            </button>
            <button
              className="btn btn-ghost btn-sm"
              style={{ padding: '3px 6px' }}
              title="快捷 / 斜杠命令"
              onClick={() => { setShowSlashMenu((v) => !v); setShowAtMenu(false); }}
            >
              <Slash size={12} />
            </button>
            {streaming ? (
              <button className="btn btn-danger btn-sm" onClick={() => abortRef.current?.abort()}>
                <Square size={11} /> 停止
              </button>
            ) : (
              <button className="btn btn-primary btn-sm" data-testid="joycode-send-btn" onClick={() => sendPrompt()}>
                <Send size={11} /> 发送
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
