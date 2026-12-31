import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, BookOpen, Brain, Bug, Check, CheckCircle2, ChevronDown,
  Copy, ExternalLink, Eye, FileCode2, FileDiff, FilePlus2, FolderOpen, Globe,
  KeyRound, Layers, MessageSquare, Monitor, Paperclip, Plus, RefreshCw, RotateCcw,
  Search, Send, Settings, Sparkles, StopCircle, Terminal, TestTube2, Trash2, Wand2, X,
} from 'lucide-react';
import { api, streamSSE } from '../../api/client';
import {
  AICheckpoint, AIProvider, ApplyPlanResult, DesktopAppDetection, DesktopSyncResult, PlannedFileChange, RollbackResult, VisualEditPlan,
} from '../../types';
import { fmtShortcut } from '../../utils/platform';
import { useDialog } from '../modals/DialogContext';

interface WorkspaceContextInfo {
  workspaceName: string;
  workspaceRoot: string;
  techStack?: string[];
  modules?: string[];
  totalFiles?: number;
  includedFiles?: string[];
  allFiles?: string[];
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  mode?: 'visual-edit' | 'chat';
  provider?: string;
  model?: string;
  thinking?: string;
  contextInfo?: WorkspaceContextInfo | null;
  toolLogs?: string[];
  content: string;
  plan?: VisualEditPlan | null;
  appliedCheckpointId?: string;
  error?: boolean;
}

interface ModelCatalogItem {
  id: string;
  name?: string;
  releaseDate?: string;
  contextLen?: number;
  source?: string;
  isNew?: boolean;
}

interface ModelsPullResponse {
  ok: boolean;
  live: boolean;
  source: string;
  models: string[];
  modelDetails?: ModelCatalogItem[];
  syncedAt?: string;
  message: string;
}

function formatContextBadge(ctx?: number): string {
  if (!ctx || ctx <= 0) return '';
  if (ctx >= 1000000) return `${(ctx / 1000000).toFixed(ctx % 1000000 === 0 ? 0 : 1)}M`;
  if (ctx >= 1000) return `${Math.round(ctx / 1000)}K`;
  return String(ctx);
}

interface AiAssistantPanelProps {
  workspaceRoot: string;
  activeFile?: { path: string; relPath: string; content: string; language: string };
  selectedCode?: string;
  activeDbConnectionId?: string;
  activeDbName?: string;
  pendingRequest?: { action: string; prompt: string; attachments?: any[] } | null;
  onClearPending?: () => void;
  onPreviewDiffApply: (newCode: string, title: string) => void;
  onOpenVisualReview: (plan: VisualEditPlan, initialFilePath?: string, summary?: string) => void;
  onVisualPlanApplied: (res: ApplyPlanResult) => void;
  onVisualRollback: (res: RollbackResult) => void;
  onTriggerInlineEdit?: () => void;
  onOpenInteractiveCLI: (cmd: string, title: string) => void;
  onProviderSelected?: (providerId: string) => void;
}

interface KeylessContextPromptResponse {
  prompt: string;
  summary: WorkspaceContextInfo;
  includedFiles: string[];
  charCount: number;
}

/** Defensive display cleaner in case a legacy/proxy stream ever leaks raw DSML/XML tool tags */
function stripStrayToolMarkup(text: string): string {
  if (!text) return '';
  return text
    .replace(/<[｜|]DSML[｜|](?:function_calls|calls)>[\s\S]*?(?:<\/[｜|]DSML[｜|](?:function_calls|calls)>|$)/g, '')
    .replace(/<[｜|]DSML[｜|]invoke[\s\S]*?(?:<\/[｜|]DSML[｜|]invoke>|$)/g, '')
    .replace(/<minimax:tool_call>[\s\S]*?(?:<\/minimax:tool_call>|$)/g, '')
    .replace(/<[｜|]?tool_call[｜|]?>[\s\S]*?(?:<\/[｜|]?tool_call[｜|]?>|$)/g, '')
    .replace(/<function_calls>[\s\S]*?(?:<\/function_calls>|$)/g, '')
    .trimStart();
}

/** Lightweight live preview while streaming before backend LCS diff runs */
function detectStreamingFileHeaders(text: string): string[] {
  const out: string[] = [];
  const re = /```(?:(?:file|path):|[A-Za-z0-9_+#.-]+:)([^\s`]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1] && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export const AiAssistantPanel: React.FC<AiAssistantPanelProps> = ({
  workspaceRoot,
  activeFile,
  selectedCode,
  activeDbConnectionId,
  activeDbName,
  pendingRequest,
  onClearPending,
  onPreviewDiffApply,
  onOpenVisualReview,
  onVisualPlanApplied,
  onVisualRollback,
  onTriggerInlineEdit,
  onOpenInteractiveCLI,
  onProviderSelected,
}) => {
  const { showAlert, showConfirm } = useDialog();
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [providerId, setProviderId] = useState('deepseek');
  const [activeModel, setActiveModel] = useState('');
  const [aiMode, setAiMode] = useState<'visual-edit' | 'chat' | 'desktop-web'>('visual-edit');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [attachProject, setAttachProject] = useState(true);
  const [attachFile, setAttachFile] = useState(true);
  const [attachSelection, setAttachSelection] = useState(true);
  const [attachGitDiff, setAttachGitDiff] = useState(false);
  const [attachDbSchema, setAttachDbSchema] = useState(false);
  const [wsContext, setWsContext] = useState<WorkspaceContextInfo | null>(null);
  const [pinnedFiles, setPinnedFiles] = useState<string[]>([]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [filePickerFilter, setFilePickerFilter] = useState('');
  const filePickerRef = useRef<HTMLDivElement>(null);
  const [streaming, setStreaming] = useState(false);
  const [checkpoints, setCheckpoints] = useState<AICheckpoint[]>([]);
  const [applyingId, setApplyingId] = useState('');

  // Desktop App Auth Sync & Embedded Zero-Key Session state
  const [desktopApps, setDesktopApps] = useState<DesktopAppDetection[]>([]);
  const [showDesktopSync, setShowDesktopSync] = useState(false);
  const [desktopSyncBusy, setDesktopSyncBusy] = useState(false);
  const [desktopSyncMsg, setDesktopSyncMsg] = useState('');
  const [webSessionUrl, setWebSessionUrl] = useState('');
  const [webContextToast, setWebContextToast] = useState('');
  const [webProjectPrompt, setWebProjectPrompt] = useState('');
  const [webProjectSending, setWebProjectSending] = useState(false);
  const [webAutoSend, setWebAutoSend] = useState(true);
  const webviewRef = useRef<any>(null);

  // Live Remote Model Catalog state
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelDetailsMap, setModelDetailsMap] = useState<Record<string, ModelCatalogItem>>({});
  const [modelsLive, setModelsLive] = useState(false);
  const [modelsPulling, setModelsPulling] = useState(false);
  const [modelsHint, setModelsHint] = useState('');
  const [modelsSyncedAt, setModelsSyncedAt] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState('');
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const pullSeqRef = useRef(0);

  // Quick Login & Configuration state
  const [showSettings, setShowSettings] = useState(false);
  const [editProv, setEditProv] = useState<AIProvider | null>(null);
  const [quickKey, setQuickKey] = useState('');
  const [quickModel, setQuickModel] = useState('');
  const [testBusy, setTestBusy] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadCheckpoints = async () => {
    try {
      const cps = await api<AICheckpoint[]>('/api/ai/checkpoints');
      setCheckpoints(cps || []);
    } catch {}
  };

  const applyProviderSelection = (safeList: AIProvider[]) => {
    setProviders(safeList);
    const cur = safeList.find((p) => p.id === providerId);
    const firstReady = safeList.find((p) => p.detected);
    if (firstReady && (!cur || !cur.detected)) {
      setProviderId(firstReady.id);
      setActiveModel(firstReady.model || firstReady.presetModels?.[0] || '');
      onProviderSelected?.(firstReady.id);
    } else if (cur) {
      setActiveModel((m) => m || cur.model || cur.presetModels?.[0] || '');
    }
  };

  const syncDesktopApps = async (silent = false) => {
    if (!silent) setDesktopSyncBusy(true);
    try {
      const res = await api<DesktopSyncResult>('/api/ai/desktop-sync', { method: 'POST', body: '{}' });
      if (res) {
        setDesktopApps(res.apps || []);
        if (Array.isArray(res.providers) && res.providers.length > 0) {
          applyProviderSelection(res.providers);
        }
        if (!silent || res.syncedCount > 0) {
          setDesktopSyncMsg(res.summary || '');
        }
      }
    } catch {
      try {
        const list = await api<AIProvider[]>('/api/ai/providers?rescan=true');
        applyProviderSelection(list || []);
      } catch {}
    } finally {
      if (!silent) setDesktopSyncBusy(false);
    }
  };

  useEffect(() => {
    api<AIProvider[]>('/api/ai/providers')
      .then((list) => applyProviderSelection(list || []))
      .catch(() => {});
    loadCheckpoints();
    const timer = setTimeout(() => {
      syncDesktopApps(true);
    }, 2500);
    return () => clearTimeout(timer);
  }, []);

  // Automatically bind AI Hub to whichever project is open in the left Project Tree
  useEffect(() => {
    setPinnedFiles([]);
    setFilePickerOpen(false);
    if (!workspaceRoot) {
      setWsContext(null);
      return;
    }
    let cancelled = false;
    api<WorkspaceContextInfo>(`/api/ai/workspace-context?workspace=${encodeURIComponent(workspaceRoot)}`)
      .then((info) => {
        if (!cancelled && info?.workspaceName) setWsContext(info);
      })
      .catch(() => {
        if (!cancelled) {
          setWsContext({
            workspaceName: workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || 'Project',
            workspaceRoot,
          });
        }
      });
    return () => { cancelled = true; };
  }, [workspaceRoot]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
      if (filePickerRef.current && !filePickerRef.current.contains(e.target as Node)) {
        setFilePickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    onProviderSelected?.(providerId);
  }, [providerId]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  const currentProvider = useMemo(
    () => providers.find((p) => p.id === providerId),
    [providers, providerId],
  );

  const pullModelsForProvider = async (prov?: AIProvider | null, overrideKey?: string, forceRefresh = false) => {
    const target = prov || currentProvider;
    if (!target) return;
    const seq = ++pullSeqRef.current;
    setModelsPulling(true);
    try {
      const payload = {
        ...target,
        apiKey: overrideKey !== undefined ? overrideKey : target.apiKey,
        forceRefresh,
      };
      const res = await api<ModelsPullResponse>('/api/ai/models', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (seq !== pullSeqRef.current) return;
      if (res && Array.isArray(res.models) && res.models.length > 0) {
        setAvailableModels(res.models);
        const detailMap: Record<string, ModelCatalogItem> = {};
        for (const it of res.modelDetails || []) {
          if (it?.id) detailMap[it.id] = it;
        }
        setModelDetailsMap(detailMap);
        setModelsLive(Boolean(res.live));
        setModelsHint(res.message || '');
        setModelsSyncedAt(res.syncedAt || '');
        if (!activeModel && res.models[0]) {
          setActiveModel(res.models[0]);
        }
      } else {
        setAvailableModels(target.presetModels || []);
        setModelDetailsMap({});
        setModelsLive(false);
        setModelsHint(res?.message || '');
        setModelsSyncedAt('');
      }
    } catch {
      if (seq !== pullSeqRef.current) return;
      setAvailableModels(target.presetModels || []);
      setModelsLive(false);
    } finally {
      if (seq === pullSeqRef.current) {
        setModelsPulling(false);
      }
    }
  };

  useEffect(() => {
    if (!currentProvider) return;
    const defaultM = currentProvider.model || currentProvider.presetModels?.[0] || '';
    setActiveModel(defaultM);
    setAvailableModels(currentProvider.presetModels || []);
    setModelDetailsMap({});
    setModelsLive(false);
    setModelsSyncedAt('');
    setQuickKey(currentProvider.apiKey || '');
    setQuickModel(defaultM);
    setTestFeedback(null);
    if (showSettings) setEditProv({ ...currentProvider });
    // Always pull live latest model catalog (works zero-key via live global registry + direct /models when key/local is ready!)
    pullModelsForProvider(currentProvider, undefined, false);
  }, [currentProvider?.id]);

  useEffect(() => {
    if (pendingRequest) {
      sendPrompt(pendingRequest.prompt, pendingRequest.action, pendingRequest.attachments);
      onClearPending?.();
    }
  }, [pendingRequest]);

  // Always open provider official websites & API Key consoles in the user's OS default browser
  // so Cloudflare, Aliyun, Volcengine, OAuth, and existing browser login sessions work 100% reliably!
  const openExternalUrlReliable = async (url?: string) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    try {
      if (window.jetlite?.openExternal) {
        await window.jetlite.openExternal(url);
        return;
      }
    } catch {}
    try {
      await api('/api/system/open-url', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      return;
    } catch {}
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const persistSelectedModel = async (nextModel: string) => {
    setActiveModel(nextModel);
    setModelMenuOpen(false);
    if (currentProvider && nextModel && nextModel !== currentProvider.model) {
      try {
        const updated = await api<AIProvider[]>('/api/ai/providers', {
          method: 'POST',
          body: JSON.stringify({ ...currentProvider, model: nextModel }),
        });
        setProviders(updated || []);
      } catch {}
    }
  };

  const saveAndTestProvider = async (draft: AIProvider, closeAfter = false) => {
    setTestBusy(true);
    setTestFeedback(null);
    try {
      const updated = await api<AIProvider[]>('/api/ai/providers', {
        method: 'POST',
        body: JSON.stringify(draft),
      });
      setProviders(updated || []);
      // Pull live models right after saving API Key / Base URL
      await pullModelsForProvider(draft, draft.apiKey);
      const res = await api<{ ok: boolean; latencyMs: number; message: string; models?: string[] }>('/api/ai/test', {
        method: 'POST',
        body: JSON.stringify(draft),
      });
      setTestFeedback({ ok: res.ok, message: res.message });
      if (res.ok && res.models?.length) {
        const mergedModels = Array.from(new Set([...res.models, ...(draft.presetModels || [])]));
        setAvailableModels(mergedModels);
        setModelsLive(true);
        const withModels = { ...draft, presetModels: mergedModels };
        const refreshed = await api<AIProvider[]>('/api/ai/providers', {
          method: 'POST',
          body: JSON.stringify(withModels),
        });
        setProviders(refreshed || []);
      }
      if (res.ok && closeAfter) setTimeout(() => setShowSettings(false), 450);
    } catch (err: any) {
      setTestFeedback({ ok: false, message: err.message || '连接测试失败' });
    } finally {
      setTestBusy(false);
    }
  };

  const resetOrDeleteProvider = async (prov: AIProvider) => {
    const ok = await showConfirm({
      title: '重置 / 删除服务商配置',
      message: `确定要重置或删除「${prov.name}」的已保存密钥与自定义配置吗？`,
      confirmText: '确认重置',
      danger: true,
    });
    if (!ok) return;
    try {
      const list = await api<AIProvider[]>(`/api/ai/providers?id=${encodeURIComponent(prov.id)}`, {
        method: 'DELETE',
      });
      setProviders(list || []);
      setShowSettings(false);
    } catch (e: any) {
      await showAlert({ title: '操作失败', message: e.message || String(e) });
    }
  };

  const parsePlanForOutput = async (outputText: string): Promise<VisualEditPlan | null> => {
    if (!outputText.includes('```')) return null;
    try {
      const plan = await api<VisualEditPlan>('/api/ai/parse-plan', {
        method: 'POST',
        body: JSON.stringify({
          activeRelPath: activeFile?.relPath || '',
          activeContent: activeFile?.content || '',
          aiOutput: outputText,
        }),
      });
      if (plan && plan.changes && plan.changes.length > 0) return plan;
    } catch {}
    return null;
  };

  const applyChangesDirectly = async (msgId: string, changes: PlannedFileChange[], summary: string) => {
    setApplyingId(msgId);
    try {
      const res = await api<ApplyPlanResult>('/api/ai/apply-plan', {
        method: 'POST',
        body: JSON.stringify({
          summary,
          changes: changes.map((c) => ({ path: c.path, content: c.proposed })),
        }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, appliedCheckpointId: res.checkpointId } : m)));
      onVisualPlanApplied(res);
      loadCheckpoints();
    } catch (e: any) {
      await showAlert({ title: '应用失败', message: e.message || String(e) });
    } finally {
      setApplyingId('');
    }
  };

  const handleRollback = async (checkpointId?: string) => {
    try {
      const res = await api<RollbackResult>('/api/ai/rollback', {
        method: 'POST',
        body: JSON.stringify({ checkpointId: checkpointId || '' }),
      });
      onVisualRollback(res);
      loadCheckpoints();
    } catch (e: any) {
      await showAlert({ title: '撤销失败', message: e.message || String(e) });
    }
  };

  const sendPrompt = async (textOverride?: string, actionOverride?: string, extraAttachments?: any[]) => {
    const promptText = (textOverride ?? input).trim();
    if (!promptText || streaming) return;

    const action = actionOverride || (aiMode === 'visual-edit' ? 'visual-edit' : 'chat');
    const attachments: any[] = [...(extraAttachments || [])];
    if (!extraAttachments) {
      if (attachSelection && selectedCode?.trim()) {
        attachments.push({ kind: 'selection', title: `Selection (${activeFile?.relPath || 'editor'})`, path: activeFile?.path, content: selectedCode });
        if (attachFile && activeFile?.content) {
          attachments.push({ kind: 'file', title: activeFile.relPath || activeFile.path, path: activeFile.path, content: activeFile.content });
        }
      } else if (attachFile && activeFile?.content) {
        attachments.push({ kind: 'file', title: activeFile.relPath || activeFile.path, path: activeFile.path, content: activeFile.content });
      }
      if (pinnedFiles.length > 0 && workspaceRoot) {
        const sep = workspaceRoot.includes('\\') ? '\\' : '/';
        const rootTrim = workspaceRoot.replace(/[\\/]+$/, '');
        for (const rel of pinnedFiles) {
          const abs = `${rootTrim}${sep}${rel.replace(/\//g, sep)}`;
          if (attachments.some((a) => a.title === rel || a.path === abs)) continue;
          try {
            const fc = await api<{ content?: string }>(`/api/fs/read?path=${encodeURIComponent(abs)}`);
            if (fc?.content) {
              attachments.push({ kind: 'file', title: rel, path: rel, content: fc.content });
            }
          } catch {}
        }
      }
      if (attachGitDiff) {
        try {
          const d = await api<{ diff: string }>('/api/git/diff-all?staged=false&includeUntracked=true');
          if (d.diff) attachments.push({ kind: 'git-diff', title: 'Working Tree Git Diff', content: d.diff });
        } catch {}
      }
      if (attachDbSchema) {
        try {
          const qs = activeDbConnectionId ? `?id=${encodeURIComponent(activeDbConnectionId)}` : '';
          const s = await api<{ summary: string }>(`/api/db/schema-summary${qs}`);
          if (s.summary) attachments.push({ kind: 'db-schema', title: `Live DB Schema${activeDbName ? ` (${activeDbName})` : ''}`, content: s.summary });
        } catch {}
      }
    }

    const history = messages
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', mode: aiMode === 'visual-edit' ? 'visual-edit' : 'chat', content: promptText };
    const asstId = `a-${Date.now() + 1}`;
    const usedModel = activeModel || currentProvider?.model || undefined;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: asstId, role: 'assistant', mode: action === 'visual-edit' ? 'visual-edit' : 'chat', provider: currentProvider?.shortName || currentProvider?.name || providerId, model: usedModel, thinking: '', contextInfo: null, toolLogs: [], content: '' },
    ]);
    if (!textOverride) setInput('');
    setStreaming(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let accumulated = '';

    try {
      await streamSSE(
        '/api/ai/stream',
        { providerId, model: usedModel, action, prompt: promptText, workspace: workspaceRoot, includeProject: attachProject, attachments, history },
        (evt) => {
          if (evt.type === 'context') {
            try {
              const info = JSON.parse(evt.data) as WorkspaceContextInfo;
              setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, contextInfo: info } : m)));
            } catch {}
          } else if (evt.type === 'tool') {
            setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, toolLogs: [...(m.toolLogs || []), evt.data] } : m)));
          } else if (evt.type === 'thinking') {
            setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, thinking: (m.thinking || '') + evt.data } : m)));
          } else if (evt.type === 'chunk') {
            accumulated += evt.data;
            setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, content: accumulated } : m)));
          } else if (evt.type === 'error') {
            setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, content: (m.content ? m.content + '\n\n' : '') + evt.data, error: true } : m)));
          }
        },
        ctrl.signal,
      );
    } catch (e: any) {
      if (e.name !== 'AbortError') {
        setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, content: `Error: ${e.message}`, error: true } : m)));
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      if (accumulated.trim()) {
        const parsedPlan = await parsePlanForOutput(accumulated);
        if (parsedPlan) {
          setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, plan: parsedPlan } : m)));
        }
      }
    }
  };

  const renderVisualPlanCards = (m: ChatMessage) => {
    const plan = m.plan;
    if (!plan || plan.changes.length === 0) return null;
    const isBusy = applyingId === m.id;
    return (
      <div style={{
        marginTop: 8,
        borderRadius: 9,
        border: '1px solid rgba(59,124,246,0.42)',
        background: 'linear-gradient(160deg, rgba(59,124,246,0.09) 0%, rgba(18,22,30,0.45) 100%)',
        overflow: 'hidden',
      }}>
        <div style={{
          padding: '7px 9px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <Sparkles size={12} color="var(--accent-text)" />
            <span style={{ fontSize: 11.5, fontWeight: 700 }}>可视化代码变更 ({plan.changes.length})</span>
            {plan.newFiles > 0 && <span className="pill pill-green" style={{ fontSize: 9.5 }}>+{plan.newFiles} 新建</span>}
            {plan.modifiedFiles > 0 && <span className="pill pill-blue" style={{ fontSize: 9.5 }}>~{plan.modifiedFiles} 修改</span>}
            <span className="mono" style={{ fontSize: 10.5 }}>
              <span style={{ color: 'var(--green-bright)' }}>+{plan.totalAdditions}</span>
              {'/'}
              <span style={{ color: 'var(--red)' }}>-{plan.totalDeletions}</span>
            </span>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className="btn btn-sm"
              style={{ height: 23, padding: '0 7px', fontSize: 11 }}
              onClick={() => onOpenVisualReview(plan, plan.changes[0]?.path, `AI 变更 (${plan.changes.length} 文件)`)}
            >
              <Eye size={11} color="var(--accent-text)" /> 逐块审查
            </button>
            <button
              className="btn btn-primary btn-sm"
              style={{ height: 23, padding: '0 7px', fontSize: 11 }}
              disabled={isBusy}
              onClick={() => applyChangesDirectly(m.id, plan.changes, `AI 一键应用 ${plan.changes.length} 个文件`)}
            >
              <Check size={11} /> {isBusy ? '写入中...' : '一键应用'}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 7 }}>
          {plan.changes.map((c) => {
            const firstHunk = c.hunks?.[0];
            const total = Math.max(1, c.additions + c.deletions);
            const addPct = Math.round((c.additions / total) * 100);
            return (
              <div key={c.path} style={{ border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden', background: 'var(--bg-panel)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 8px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)' }}>
                  {c.action === 'create'
                    ? <FilePlus2 size={12} color="var(--green-bright)" style={{ flexShrink: 0 }} />
                    : <FileCode2 size={12} color="var(--accent-text)" style={{ flexShrink: 0 }} />}
                  <span className="mono" style={{ fontSize: 11, fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }} title={c.path}>
                    {c.path}
                  </span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--green-bright)' }}>+{c.additions}</span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--red)' }}>-{c.deletions}</span>
                  <div style={{ width: 28, height: 4, borderRadius: 99, background: 'rgba(229,83,96,0.45)', overflow: 'hidden', flexShrink: 0 }}>
                    <div style={{ width: `${addPct}%`, height: '100%', background: 'var(--green-bright)' }} />
                  </div>
                </div>

                {firstHunk && (
                  <div className="mono" style={{ fontSize: 10.5, lineHeight: 1.45, background: 'var(--bg-editor)', padding: '4px 0', maxHeight: 115, overflow: 'hidden' }}>
                    {(firstHunk.removedLines || []).slice(0, 3).map((l, i) => (
                      <div key={`r-${i}`} style={{ padding: '0 8px', background: 'rgba(229,83,96,0.16)', color: '#f79da6', whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        - {l}
                      </div>
                    ))}
                    {(firstHunk.addedLines || []).slice(0, 4).map((l, i) => (
                      <div key={`a-${i}`} style={{ padding: '0 8px', background: 'rgba(94,194,110,0.16)', color: '#9be8a8', whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        + {l}
                      </div>
                    ))}
                    {((c.hunks?.length || 0) > 1 || (firstHunk.addedLines?.length || 0) > 4) && (
                      <div style={{ padding: '2px 8px', fontSize: 10, color: 'var(--text-muted)' }}>
                        … 共 {c.hunks.length} 处变更块，点击下方「审查 Diff」逐块查看
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 4, padding: '4px 7px', borderTop: '1px solid var(--border)', background: 'var(--bg-panel-alt)', justifyContent: 'flex-end' }}>
                  <button className="btn btn-ghost btn-sm" style={{ height: 21, fontSize: 10.5 }} onClick={() => navigator.clipboard.writeText(c.proposed)}>
                    <Copy size={10} /> 复制
                  </button>
                  <button className="btn btn-sm" style={{ height: 21, fontSize: 10.5 }} onClick={() => onOpenVisualReview(plan, c.path, `审查 ${c.path}`)}>
                    <FileDiff size={10} color="var(--accent-text)" /> 审查 Diff
                  </button>
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ height: 21, fontSize: 10.5 }}
                    disabled={isBusy}
                    onClick={() => applyChangesDirectly(m.id, [c], `AI 应用 ${c.path}`)}
                  >
                    <Check size={10} /> {c.action === 'create' ? '创建文件' : '应用'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {m.appliedCheckpointId && (
          <div style={{ padding: '5px 9px', borderTop: '1px solid var(--border)', background: 'rgba(94,194,110,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
            <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>✓ 已应用并写入磁盘</span>
            <button className="btn btn-ghost btn-sm" style={{ height: 21, fontSize: 10.5, color: 'var(--orange)' }} onClick={() => handleRollback(m.appliedCheckpointId)}>
              <RotateCcw size={10} /> 撤销本次改动
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderMessageContent = (m: ChatMessage, isLastStreaming: boolean) => {
    const cleanContent = stripStrayToolMarkup(m.content);
    if (m.plan && m.plan.changes.length > 0) {
      const proseOnly = cleanContent.replace(/```[\s\S]*?```/g, '').trim();
      return (
        <>
          {proseOnly && <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, lineHeight: 1.55 }}>{proseOnly}</div>}
          {renderVisualPlanCards(m)}
        </>
      );
    }

    const streamingFiles = isLastStreaming ? detectStreamingFileHeaders(cleanContent) : [];
    const parts = cleanContent.split(/(```[\s\S]*?```)/g);
    const activeTools = m.toolLogs || [];
    const latestTool = activeTools.length > 0 ? activeTools[activeTools.length - 1] : '';
    return (
      <>
        {isLastStreaming && (
          <div
            data-testid="ai-streaming-status"
            style={{
              marginBottom: 7, padding: '6px 9px', borderRadius: 8,
              border: '1px solid rgba(59,124,246,0.35)', background: 'rgba(59,124,246,0.08)',
              display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-text)', fontWeight: 600 }}>
              <Sparkles size={11.5} />
              {cleanContent
                ? (activeTools.length > 0
                  ? `✍️ 已完成 ${activeTools.length} 次工程检索，正在输出解答...`
                  : '✍️ 正在实时流式编写回答，完成后自动生成逐块红绿 Diff...')
                : activeTools.length > 0
                ? `🔧 正在检索工程源码（第 ${activeTools.length} 步）：${latestTool}`
                : m.thinking
                ? '🧠 模型深度思考中...'
                : '📎 正在分析项目上下文...'}
            </div>
            {activeTools.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {activeTools.slice(-4).map((t, ti) => (
                  <span key={`${t}-${ti}`} className="pill pill-blue" style={{ fontSize: 9.5 }}>
                    🔧 {t}
                  </span>
                ))}
              </div>
            )}
            {streamingFiles.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {streamingFiles.map((f) => (
                  <span key={f} className="pill pill-green" style={{ fontSize: 10 }}>
                    <FileCode2 size={10} /> {f}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        {parts.map((part, idx) => {
          if (part.startsWith('```') && part.endsWith('```')) {
            const firstNL = part.indexOf('\n');
            const lang = firstNL > 0 ? part.slice(3, firstNL).trim() : 'code';
            const code = firstNL > 0 ? part.slice(firstNL + 1, -3) : part.slice(3, -3);
            return (
              <div key={idx} className="ai-code-block">
                <div className="ai-code-header">
                  <span className="mono">{lang || 'code'}</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button className="btn btn-ghost btn-sm" onClick={() => navigator.clipboard.writeText(code)}>
                      <Copy size={11} /> Copy
                    </button>
                    {activeFile && (
                      <button className="btn btn-primary btn-sm" onClick={() => onPreviewDiffApply(code, `AI Proposal → ${activeFile.relPath}`)}>
                        <FileDiff size={11} /> Diff &amp; Apply
                      </button>
                    )}
                  </div>
                </div>
                <pre>{code}</pre>
              </div>
            );
          }
          return <div key={idx} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{part}</div>;
        })}
      </>
    );
  };

  const cloudProviders = providers.filter((p) => p.category === 'cloud' || (p.mode === 'http' && p.id !== 'ollama' && p.id !== 'lmstudio'));
  const cliProviders = providers.filter((p) => p.mode === 'cli');
  const localProviders = providers.filter((p) => p.category === 'local' || p.id === 'ollama' || p.id === 'lmstudio');

  const currentDesktopApp = useMemo(() => {
    if (!currentProvider) return undefined;
    return desktopApps.find((a) => a.providerId === currentProvider.id || a.id === currentProvider.id);
  }, [desktopApps, currentProvider?.id]);

  const authBadgeLabel = (p: AIProvider) => {
    if (p.detected) {
      if (p.authSource === 'desktop-bundled') return '桌面端内嵌 CLI · 免Key';
      if (p.authSource === 'desktop-oauth') return '桌面登录态 · 免Key';
      if (p.authSource === 'desktop-config') return '已同步桌面配置';
      if (p.authSource === 'api-fallback') return 'API Key 直连就绪';
      if (p.authSource?.startsWith('env:')) return `环境变量 ${p.authSource.slice(4)}`;
      if (p.authSource === 'cli') return '本机 CLI 已就绪';
      if (p.authSource === 'local') return '本机免 Key';
      return '已就绪';
    }
    return p.mode === 'cli' ? '待桥接 Desktop / CLI' : '待配置 Key';
  };

  const WEB_SESSION_PRESETS = [
    { id: 'claude', label: 'Claude', url: 'https://claude.ai/' },
    { id: 'codex', label: 'Codex/GPT', url: 'https://chatgpt.com/' },
    { id: 'antigravity', label: 'Antigravity', url: 'https://gemini.google.com/' },
    { id: 'deepseek', label: 'DeepSeek', url: 'https://chat.deepseek.com/' },
    { id: 'doubao', label: '豆包', url: 'https://www.doubao.com/chat/' },
    { id: 'kimi', label: 'Kimi', url: 'https://www.kimi.com/' },
    { id: 'qwen', label: '千问', url: 'https://www.tongyi.com/' },
    { id: 'minimax', label: '海螺', url: 'https://hailuoai.com/' },
  ];

  const activeWebUrl = webSessionUrl || currentProvider?.webChatUrl || 'https://claude.ai/';

  const openEmbeddedDesktopSession = (url?: string, pid?: string) => {
    if (pid) setProviderId(pid);
    setWebSessionUrl(url || currentProvider?.webChatUrl || 'https://claude.ai/');
    setAiMode('desktop-web');
    setShowDesktopSync(false);
  };

  const launchNativeDesktopApp = async (appId: string, copyContext = true) => {
    let copiedDesc = '';
    if (copyContext) {
      let clip = '';
      if (workspaceRoot) {
        try {
          const pkt = await api<KeylessContextPromptResponse>('/api/ai/workspace-context-prompt', {
            method: 'POST',
            body: JSON.stringify({
              workspace: workspaceRoot,
              query: '请结合以上本地项目结构与核心源码协助我分析与开发：',
              pinnedFiles,
              activeFilePath: activeFile?.path || '',
              selection: selectedCode || '',
            }),
          });
          if (pkt?.prompt) {
            clip = pkt.prompt;
            copiedDesc = `（已复制项目 ${pkt.summary?.workspaceName || ''} + ${pkt.includedFiles?.length || 0} 个核心文件到剪贴板，按 ⌘V / Ctrl+V 粘贴）`;
          }
        } catch {}
      }
      if (!clip) {
        if (selectedCode?.trim()) {
          clip = `当前选中代码 (${activeFile?.relPath || 'selection'}):\n\`\`\`${activeFile?.language || ''}\n${selectedCode}\n\`\`\`\n`;
          copiedDesc = '（已复制选中代码到剪贴板，按 ⌘V / Ctrl+V 粘贴）';
        } else if (activeFile?.content) {
          const trimmed = activeFile.content.length > 16000 ? activeFile.content.slice(0, 16000) + '\n// ... truncated' : activeFile.content;
          clip = `当前文件 (${activeFile.relPath || activeFile.path}):\n\`\`\`${activeFile.language || ''}\n${trimmed}\n\`\`\`\n`;
          copiedDesc = '（已复制当前文件到剪贴板，按 ⌘V / Ctrl+V 粘贴）';
        }
      }
      if (clip) {
        try {
          await navigator.clipboard.writeText(clip);
        } catch {}
      }
    }
    try {
      const res = await api<{ ok: boolean; path?: string }>('/api/ai/desktop-launch', {
        method: 'POST',
        body: JSON.stringify({ appId, workspace: workspaceRoot }),
      });
      setDesktopSyncMsg(`✓ 已唤起本机客户端 (${res.path || appId})${copiedDesc}`);
    } catch (err: any) {
      setDesktopSyncMsg(err.message || `未检测到本机 ${appId} 客户端，请改用「免 Key 登录」或安装对应 CLI`);
    }
  };

  const buildWebViewInjectScript = (text: string, autoSend: boolean) => `(() => {
    const text = ${JSON.stringify(text)};
    const autoSend = ${JSON.stringify(autoSend)};
    const isVisible = (el) => {
      if (!el) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 80 && r.height > 16;
    };
    const selectors = [
      '#prompt-textarea',
      '#chat-input',
      '.ProseMirror[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea[placeholder]:not([disabled]):not([readonly])',
      'textarea:not([disabled]):not([readonly])',
      '[contenteditable="true"]'
    ];
    let best = null;
    let bestArea = 0;
    for (const sel of selectors) {
      const nodes = Array.from(document.querySelectorAll(sel));
      for (const n of nodes) {
        if (!isVisible(n)) continue;
        const r = n.getBoundingClientRect();
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          best = n;
        }
      }
      if (best) break;
    }
    if (!best) return { injected: false, sent: false };
    best.focus();
    if (best.tagName === 'TEXTAREA') {
      const proto = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
      const nextVal = best.value ? (best.value.trimEnd() + '\\n\\n' + text) : text;
      if (proto && proto.set) proto.set.call(best, nextVal);
      else best.value = nextVal;
      best.dispatchEvent(new Event('input', { bubbles: true }));
      best.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      const beforeLen = (best.innerText || best.textContent || '').length;
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        best.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      } catch {}
      const afterPasteLen = (best.innerText || best.textContent || '').length;
      if (afterPasteLen <= beforeLen) {
        try {
          document.execCommand('insertText', false, text);
        } catch {
          best.textContent = (best.textContent ? best.textContent + '\\n\\n' : '') + text;
        }
        best.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
    }
    if (!autoSend) return { injected: true, sent: false };
    return new Promise((resolve) => {
      setTimeout(() => {
        const sendSelectors = [
          'button[data-testid="send-button"]:not([disabled])',
          'button[aria-label*="Send" i]:not([disabled])',
          'button[aria-label*="发送"]:not([disabled])',
          'button[type="submit"]:not([disabled])'
        ];
        for (const ssel of sendSelectors) {
          const btn = Array.from(document.querySelectorAll(ssel)).find((b) => isVisible(b));
          if (btn) {
            btn.click();
            resolve({ injected: true, sent: true });
            return;
          }
        }
        best.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        resolve({ injected: true, sent: true });
      }, 140);
    });
  })()`;

  const injectContextIntoWebSession = async (
    kind: 'project' | 'file' | 'selection' | 'diff' | 'custom-prompt',
    opts?: { query?: string; autoSend?: boolean },
  ) => {
    setWebProjectSending(true);
    try {
      let payload = '';
      let contextTag = '';
      const autoSend = Boolean(opts?.autoSend);

      if (kind === 'project' || kind === 'custom-prompt') {
        const q = (opts?.query || '').trim();
        if (kind === 'custom-prompt' && (!workspaceRoot || !attachProject)) {
          payload = q;
          contextTag = '问题';
        } else if (workspaceRoot) {
          let gitDiffText = '';
          if (attachGitDiff) {
            try {
              const d = await api<{ diff: string }>('/api/git/diff-all?staged=false');
              gitDiffText = d?.diff || '';
            } catch {}
          }
          const pkt = await api<KeylessContextPromptResponse>('/api/ai/workspace-context-prompt', {
            method: 'POST',
            body: JSON.stringify({
              workspace: workspaceRoot,
              query: q || '请先基于以上项目结构与核心源码，总结本项目是做什么的、包含哪些模块以及核心入口在哪里：',
              pinnedFiles,
              activeFilePath: attachFile ? (activeFile?.path || '') : '',
              selection: attachSelection ? (selectedCode || '') : '',
              gitDiff: gitDiffText,
            }),
          });
          payload = pkt?.prompt || q;
          const pName = pkt?.summary?.workspaceName || wsContext?.workspaceName || '当前项目';
          const fCnt = pkt?.includedFiles?.length || 0;
          contextTag = fCnt > 0 ? `${pName} (${fCnt} 个源码文件)` : pName;
        }
      } else if (kind === 'selection' && selectedCode?.trim()) {
        payload = `当前选中代码 (${activeFile?.relPath || 'selection'}):\n\`\`\`${activeFile?.language || ''}\n${selectedCode}\n\`\`\`\n请帮我分析或修改以上代码：`;
        contextTag = '选中代码';
      } else if (kind === 'file' && activeFile?.content) {
        const trimmed = activeFile.content.length > 16000 ? activeFile.content.slice(0, 16000) + '\n// ... truncated' : activeFile.content;
        payload = `当前文件 (${activeFile.relPath || activeFile.path}):\n\`\`\`${activeFile.language || ''}\n${trimmed}\n\`\`\`\n`;
        contextTag = activeFile.relPath || '当前文件';
      } else if (kind === 'diff') {
        try {
          const d = await api<{ diff: string }>('/api/git/diff-all?staged=false');
          if (d.diff?.trim()) {
            payload = `当前 Git 变更 Diff:\n\`\`\`diff\n${d.diff.slice(0, 16000)}\n\`\`\`\n请帮我 Review 以上改动：`;
            contextTag = 'Git Diff';
          }
        } catch {}
      }

      if (!payload) {
        setWebContextToast(kind === 'project' ? '请先在左侧打开本地项目目录' : '当前没有可发送的代码内容');
        setTimeout(() => setWebContextToast(''), 2600);
        return;
      }

      // Always mirror to clipboard as a zero-loss fallback
      try {
        await navigator.clipboard.writeText(payload);
      } catch {}

      let injected = false;
      let sent = false;
      try {
        if (webviewRef.current && typeof webviewRef.current.executeJavaScript === 'function') {
          const r = await webviewRef.current.executeJavaScript(buildWebViewInjectScript(payload, autoSend));
          if (r && typeof r === 'object') {
            injected = Boolean(r.injected);
            sent = Boolean(r.sent);
          } else {
            injected = Boolean(r);
          }
        }
      } catch {}

      // If embedded webview isn't mounted/logged-in or user popped out a standalone persistent window, inject there too!
      if (!injected && window.jetlite?.injectToPersistentWebSession) {
        try {
          const r = await window.jetlite.injectToPersistentWebSession(activeWebUrl, payload, autoSend);
          if (r?.injected) {
            injected = true;
            sent = Boolean(r.sent);
          }
        } catch {}
      }

      if (injected) {
        setWebContextToast(
          sent
            ? `✓ 已携带 ${contextTag} 发送至免Key AI`
            : `✓ 已携带 ${contextTag} 填入输入框（按回车发送）`,
        );
      } else {
        setWebContextToast(`✓ 已打包 ${contextTag} 到剪贴板（点击输入框按 ⌘V / Ctrl+V 粘贴）`);
      }
      setTimeout(() => setWebContextToast(''), 4200);
    } catch (err: any) {
      setWebContextToast(`注入失败: ${err?.message || '请重试'}`);
      setTimeout(() => setWebContextToast(''), 3200);
    } finally {
      setWebProjectSending(false);
    }
  };

  const submitWebProjectQuestion = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? webProjectPrompt).trim();
    if (!q || webProjectSending) return;
    if (!overrideQuery) setWebProjectPrompt('');
    await injectContextIntoWebSession('custom-prompt', { query: q, autoSend: webAutoSend });
  };

  const mergedModelOptions = useMemo(() => {
    const base = availableModels.length > 0 ? availableModels : (currentProvider?.presetModels || []);
    const q = modelFilter.trim().toLowerCase();
    if (!q) return base;
    return base.filter((m) => {
      if (m.toLowerCase().includes(q)) return true;
      const meta = modelDetailsMap[m];
      return Boolean(meta?.name && meta.name.toLowerCase().includes(q));
    });
  }, [availableModels, currentProvider?.presetModels, modelFilter, modelDetailsMap]);

  const latestCheckpoint = checkpoints[0];
  const readyDesktopCount = desktopApps.filter((a) => a.authenticated).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Sparkles size={13.5} color="var(--accent-text)" />
          <span>AI Hub</span>
        </span>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <div className="segmented" style={{ height: 23 }}>
            <button
              className={`seg-btn ${aiMode === 'visual-edit' ? 'active' : ''}`}
              style={{ padding: '0 7px', fontSize: 10.5 }}
              onClick={() => setAiMode('visual-edit')}
              title="自动解析多文件代码变更并生成红绿 Diff 审查卡片"
            >
              改代码
            </button>
            <button
              className={`seg-btn ${aiMode === 'chat' ? 'active' : ''}`}
              style={{ padding: '0 7px', fontSize: 10.5 }}
              onClick={() => setAiMode('chat')}
              title="架构问答与分析"
            >
              问答
            </button>
            <button
              className={`seg-btn ${aiMode === 'desktop-web' ? 'active' : ''}`}
              data-testid="ai-mode-desktop-web"
              style={{ padding: '0 7px', fontSize: 10.5 }}
              onClick={() => openEmbeddedDesktopSession(currentProvider?.webChatUrl)}
              title="免 API Key：直接登录 DeepSeek / 豆包 / Claude / ChatGPT 账号，持久保持登录态"
            >
              免Key
            </button>
          </div>
          <button
            className="btn btn-ghost btn-sm"
            style={{ width: 24, height: 23, padding: 0 }}
            title="配置服务商、Base URL 与 API Key"
            onClick={() => {
              setEditProv(currentProvider ? { ...currentProvider } : null);
              setTestFeedback(null);
              setShowSettings(!showSettings);
            }}
          >
            <Settings size={12.5} />
          </button>
          <button className="btn btn-ghost btn-sm" style={{ width: 24, height: 23, padding: 0 }} title="清空当前对话" onClick={() => setMessages([])}>
            <Trash2 size={12.5} />
          </button>
        </div>
      </div>

      {/* Clean, Compact 2-Row Provider & Live Remote Model Bar */}
      <div style={{ padding: '7px 9px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <select
            className="select"
            data-testid="ai-provider-select"
            style={{ flex: 1, minWidth: 0, height: 27, fontSize: 12, fontWeight: 500 }}
            value={providerId}
            onChange={(e) => {
              const nextId = e.target.value;
              setProviderId(nextId);
              const target = providers.find((x) => x.id === nextId);
              if (aiMode === 'desktop-web' && target?.webChatUrl) {
                setWebSessionUrl(target.webChatUrl);
              }
            }}
          >
            <optgroup label="桌面端 / CLI (Claude / Codex / Antigravity)">
              {cliProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.detected ? '● ' : '○ '}{p.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="云端模型">
              {cloudProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.detected ? '● ' : '○ '}{p.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="本地离线模型">
              {localProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.detected ? '● ' : '○ '}{p.name}
                </option>
              ))}
            </optgroup>
          </select>

          <button
            className={`btn btn-sm ${showDesktopSync ? 'btn-primary' : ''}`}
            data-testid="ai-desktop-sync-btn"
            style={{ height: 27, padding: '0 7px', fontSize: 11, flexShrink: 0 }}
            title="自动检测并同步本机 Claude / Codex / Antigravity / Ollama / LM Studio / Continue 桌面登录态与配置"
            onClick={() => {
              const next = !showDesktopSync;
              setShowDesktopSync(next);
              if (next) syncDesktopApps(false);
            }}
          >
            <Monitor size={11} color={showDesktopSync ? undefined : (readyDesktopCount > 0 ? 'var(--green-bright)' : 'var(--accent-text)')} />
            桌面同步{readyDesktopCount > 0 ? ` (${readyDesktopCount})` : ''}
          </button>

          <button
            className="btn btn-sm"
            style={{ height: 27, padding: '0 6px', fontSize: 11, flexShrink: 0 }}
            title="配置 API Key / Base URL / CLI 路径"
            onClick={() => {
              if (currentProvider) {
                setEditProv({ ...currentProvider, model: activeModel || currentProvider.model });
                setTestFeedback(null);
                setShowSettings(!showSettings);
              }
            }}
          >
            <KeyRound size={11} color={currentProvider?.detected ? 'var(--green-bright)' : 'var(--orange)'} />
          </button>

          {currentProvider?.consoleUrl && (
            <button
              className="btn btn-sm"
              data-testid="ai-open-console-btn"
              style={{ height: 27, padding: '0 6px', fontSize: 11, flexShrink: 0 }}
              title={`在系统浏览器打开 ${currentProvider.shortName || currentProvider.name} 控制台获取 API Key`}
              onClick={() => openExternalUrlReliable(currentProvider.consoleUrl)}
            >
              <ExternalLink size={11} color="var(--accent-text)" />
            </button>
          )}

          {currentProvider?.webChatUrl && (
            <button
              className="btn btn-ghost btn-sm"
              data-testid="ai-open-webchat-btn"
              style={{ height: 27, padding: '0 6px', fontSize: 11, flexShrink: 0 }}
              title={`在系统浏览器打开 ${currentProvider.shortName || currentProvider.name} 网页版`}
              onClick={() => openExternalUrlReliable(currentProvider.webChatUrl)}
            >
              <Globe size={11.5} color="var(--cyan)" />
            </button>
          )}

          {currentProvider?.mode === 'cli' && (
            <button
              className="btn btn-sm"
              style={{ height: 27, padding: '0 7px', fontSize: 11, flexShrink: 0 }}
              title="在内置终端开启交互式 CLI 会话或登录"
              onClick={() => onOpenInteractiveCLI(currentProvider.detectedPath || currentProvider.interactiveCmd || currentProvider.command || '', currentProvider.name)}
            >
              <Terminal size={11.5} /> CLI
            </button>
          )}
        </div>

        {/* Real-Time Remote /models Searchable Dropdown */}
        <div ref={modelDropdownRef} style={{ position: 'relative', display: 'flex', gap: 5, alignItems: 'center' }}>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="ai-model-dropdown-trigger"
            onClick={() => {
              const nextOpen = !modelMenuOpen;
              setModelFilter('');
              setModelMenuOpen(nextOpen);
              if (nextOpen && !modelsLive && !modelsPulling && currentProvider) {
                pullModelsForProvider(currentProvider, quickKey || currentProvider.apiKey, false);
              }
            }}
            style={{
              flex: 1,
              height: 26,
              justifyContent: 'space-between',
              padding: '0 8px',
              background: 'var(--bg-input)',
              borderColor: modelMenuOpen ? 'var(--accent)' : 'var(--border-strong)',
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              overflow: 'hidden',
            }}
            title={modelsHint || '点击从实时模型库中选择或输入自定义模型 ID'}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activeModel || currentProvider?.model || '选择或输入模型...'}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
              <span
                data-testid="ai-model-live-pill"
                className={`pill ${modelsLive ? 'pill-green' : 'pill-blue'}`}
                style={{ fontSize: 9.5, padding: '0 5px' }}
              >
                {modelsLive ? `实时 ${(availableModels || []).length}` : `${(availableModels || []).length} 模型`}
              </span>
              <ChevronDown size={11} />
            </span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            data-testid="ai-pull-models-btn"
            disabled={modelsPulling}
            onClick={() => pullModelsForProvider(currentProvider, quickKey || currentProvider?.apiKey, true)}
            style={{ height: 26, padding: '0 7px', fontSize: 10.5, flexShrink: 0 }}
            title="强制实时拉取最新上线模型列表（直连服务商 /models + 全球实时模型库）"
          >
            <RefreshCw size={11} className={modelsPulling ? 'spin' : ''} />
            {modelsPulling ? '拉取中' : '拉取'}
          </button>

          {modelMenuOpen && (
            <div
              data-testid="ai-model-dropdown-menu"
              style={{
                position: 'absolute',
                top: 30,
                left: 0,
                right: 0,
                zIndex: 80,
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-strong)',
                borderRadius: 9,
                boxShadow: '0 14px 32px rgba(0,0,0,0.45)',
                padding: 7,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                <Search size={12} color="var(--text-muted)" />
                <input
                  className="input mono"
                  autoFocus
                  style={{ flex: 1, height: 25, fontSize: 11 }}
                  placeholder="搜索模型或输入自定义模型/Endpoint ID 回车..."
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && modelFilter.trim()) {
                      persistSelectedModel(modelFilter.trim());
                    } else if (e.key === 'Escape') {
                      setModelMenuOpen(false);
                    }
                  }}
                />
                {modelFilter.trim() && (
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ height: 25, fontSize: 10.5 }}
                    onClick={() => persistSelectedModel(modelFilter.trim())}
                  >
                    使用
                  </button>
                )}
              </div>

              {(modelsHint || modelsSyncedAt) && (
                <div
                  data-testid="ai-models-sync-status"
                  style={{ fontSize: 10.5, color: modelsLive ? 'var(--green-bright)' : 'var(--text-muted)', padding: '0 2px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {modelsLive ? '✓ ' : ''}{modelsHint}
                  </span>
                  {modelsSyncedAt && (
                    <span style={{ flexShrink: 0, opacity: 0.78, fontSize: 9.5 }}>{modelsSyncedAt}</span>
                  )}
                </div>
              )}

              <div style={{ maxHeight: 260, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {mergedModelOptions.map((m) => {
                  const isSel = m === activeModel;
                  const meta = modelDetailsMap[m];
                  const ctxLabel = formatContextBadge(meta?.contextLen);
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => persistSelectedModel(m)}
                      className="mono"
                      title={meta?.name ? `${meta.name}${meta.releaseDate ? ` · ${meta.releaseDate}` : ''}${ctxLabel ? ` · ${ctxLabel} ctx` : ''}` : m}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        textAlign: 'left',
                        padding: '5px 8px',
                        borderRadius: 6,
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: 11.5,
                        fontWeight: isSel ? 600 : 400,
                        background: isSel ? 'var(--bg-active)' : 'transparent',
                        color: isSel ? 'var(--accent-text)' : 'var(--text-primary)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m}</span>
                        {meta?.isNew && (
                          <span
                            data-testid="ai-model-new-badge"
                            className="pill pill-green"
                            style={{ fontSize: 8.5, padding: '0 4px', lineHeight: '14px', flexShrink: 0 }}
                          >
                            NEW
                          </span>
                        )}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0, fontSize: 9.5, color: 'var(--text-muted)' }}>
                        {ctxLabel && <span>{ctxLabel}</span>}
                        {meta?.releaseDate && <span>{meta.releaseDate.slice(2)}</span>}
                        {isSel && <Check size={11} color="var(--accent-text)" />}
                      </span>
                    </button>
                  );
                })}
                {mergedModelOptions.length === 0 && (
                  <div style={{ padding: '8px 6px', fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
                    无匹配项，可直接按回车使用「{modelFilter}」
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Linked Left Project Workspace Indicator & Quick File Pin Picker */}
        <div
          ref={filePickerRef}
          data-testid="ai-linked-workspace"
          style={{
            position: 'relative',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            padding: '4px 8px',
            borderRadius: 7,
            background: workspaceRoot && attachProject ? 'rgba(25, 240, 160, 0.06)' : 'var(--bg-panel-alt)',
            border: `1px solid ${workspaceRoot && attachProject ? 'rgba(25, 240, 160, 0.24)' : 'var(--border)'}`,
            fontSize: 11,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: workspaceRoot && attachProject ? 'var(--green-bright)' : 'var(--text-muted)',
                boxShadow: workspaceRoot && attachProject ? '0 0 6px rgba(82, 211, 148, 0.7)' : 'none',
                flexShrink: 0,
              }}
            />
            <FolderOpen size={11.5} color={workspaceRoot ? 'var(--cyan)' : 'var(--text-muted)'} style={{ flexShrink: 0 }} />
            {workspaceRoot ? (
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: 'var(--text-primary)',
                  fontWeight: 600,
                }}
                title={`${workspaceRoot}${wsContext?.techStack?.length ? ` · ${wsContext.techStack.join(', ')}` : ''}`}
              >
                {wsContext?.workspaceName || workspaceRoot.split(/[\\/]/).filter(Boolean).pop()}
              </span>
            ) : (
              <span style={{ color: 'var(--text-muted)' }}>未打开左侧项目</span>
            )}
            {workspaceRoot && wsContext?.techStack && wsContext.techStack.length > 0 && (
              <span
                className="pill pill-blue"
                style={{ fontSize: 9.5, padding: '0 5px', height: 16, flexShrink: 0, maxWidth: 112, overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                {wsContext.techStack.slice(0, 2).join(' · ')}
              </span>
            )}
            {workspaceRoot && typeof wsContext?.totalFiles === 'number' && wsContext.totalFiles > 0 && (
              <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                {wsContext.totalFiles} 文件
              </span>
            )}
          </div>

          {workspaceRoot && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="ai-add-file-btn"
              style={{ height: 20, padding: '0 6px', fontSize: 10.5, color: 'var(--accent-text)', flexShrink: 0 }}
              onClick={() => {
                setFilePickerFilter('');
                setFilePickerOpen((v) => !v);
              }}
              title="从左侧项目树挑选任意文件附带到对话上下文"
            >
              <Plus size={10.5} /> 引用文件
            </button>
          )}

          {filePickerOpen && workspaceRoot && (
            <div
              data-testid="ai-file-picker-popover"
              style={{
                position: 'absolute',
                top: 30,
                left: 0,
                right: 0,
                zIndex: 85,
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-strong)',
                borderRadius: 9,
                boxShadow: '0 14px 32px rgba(0,0,0,0.45)',
                padding: 7,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <Search size={12} color="var(--text-muted)" />
                <input
                  className="input mono"
                  autoFocus
                  data-testid="ai-file-picker-input"
                  style={{ flex: 1, height: 24, fontSize: 11 }}
                  placeholder="搜索项目文件（如 pom.xml / Service / README）..."
                  value={filePickerFilter}
                  onChange={(e) => setFilePickerFilter(e.target.value)}
                />
              </div>
              <div style={{ maxHeight: 200, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {(wsContext?.allFiles || [])
                  .filter((f) => !filePickerFilter.trim() || f.toLowerCase().includes(filePickerFilter.trim().toLowerCase()))
                  .slice(0, 40)
                  .map((rel) => {
                    const already = pinnedFiles.includes(rel);
                    return (
                      <button
                        key={rel}
                        type="button"
                        data-testid="ai-file-picker-item"
                        onClick={() => {
                          setPinnedFiles((prev) => (prev.includes(rel) ? prev.filter((x) => x !== rel) : [...prev.slice(-7), rel]));
                          setFilePickerOpen(false);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '4px 7px',
                          borderRadius: 5,
                          border: 'none',
                          background: already ? 'var(--bg-active)' : 'transparent',
                          color: already ? 'var(--accent-text)' : 'var(--text-primary)',
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontSize: 11,
                          fontFamily: 'var(--font-mono)',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rel}</span>
                        {already && <Check size={11} color="var(--green-bright)" style={{ flexShrink: 0 }} />}
                      </button>
                    );
                  })}
                {((wsContext?.allFiles || []).filter((f) => !filePickerFilter.trim() || f.toLowerCase().includes(filePickerFilter.trim().toLowerCase())).length === 0) && (
                  <div style={{ padding: 8, textAlign: 'center', fontSize: 11, color: 'var(--text-muted)' }}>未匹配到项目文件</div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Detailed Settings / API Key Drawer */}
      {showSettings && editProv && (
        <div style={{ padding: 10, borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 7 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>{editProv.name}</span>
            <span className={`pill ${editProv.detected ? 'pill-green' : 'pill-orange'}`}>{authBadgeLabel(editProv)}</span>
          </div>
          {editProv.mode === 'cli' ? (
            <>
              <input className="input mono" placeholder="CLI 可执行路径 (claude / codex / agy 或桌面内嵌路径)" value={editProv.command || ''} onChange={(e) => setEditProv({ ...editProv, command: e.target.value })} />
              <input className="input mono" placeholder="参数模板 ({{prompt}} 或 stdin)" value={(editProv.argsTemplate || []).join(' ')} onChange={(e) => setEditProv({ ...editProv, argsTemplate: e.target.value ? e.target.value.split(/\s+/) : [] })} />
              <label style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 5, color: 'var(--text-secondary)' }}>
                <input type="checkbox" checked={editProv.useStdin} onChange={(e) => setEditProv({ ...editProv, useStdin: e.target.checked })} /> 通过 stdin 发送 Prompt
              </label>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', paddingTop: 4, borderTop: '1px solid var(--border)' }}>
                可选：备用 API Key 直连（本机未装 CLI 时自动切换为官方 API 直连 + 实时拉取模型）
              </div>
              <input className="input mono" placeholder="备用 API Base URL" value={editProv.baseUrl || ''} onChange={(e) => setEditProv({ ...editProv, baseUrl: e.target.value })} />
              <input className="input mono" type="password" placeholder="粘贴备用 API Key（可选）" value={editProv.apiKey || ''} onChange={(e) => setEditProv({ ...editProv, apiKey: e.target.value })} />
            </>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {editProv.consoleUrl && (
                  <button
                    className="btn btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => openExternalUrlReliable(editProv.consoleUrl)}
                  >
                    <ExternalLink size={11} color="var(--accent-text)" /> 在系统浏览器打开官网获取 Key
                  </button>
                )}
                {editProv.webChatUrl && (
                  <button
                    className="btn btn-sm"
                    onClick={() => openExternalUrlReliable(editProv.webChatUrl)}
                  >
                    <Globe size={11} color="var(--cyan)" /> 网页版
                  </button>
                )}
              </div>
              <input className="input mono" placeholder="API Base URL (如 https://api.deepseek.com/v1)" value={editProv.baseUrl || ''} onChange={(e) => setEditProv({ ...editProv, baseUrl: e.target.value })} />
              <input className="input mono" placeholder={editProv.modelHint || 'Model / Endpoint ID'} value={editProv.model || ''} onChange={(e) => setEditProv({ ...editProv, model: e.target.value })} />
              <input className="input mono" type="password" placeholder="粘贴 API Key（仅加密级 0600 权限存于本机）" value={editProv.apiKey || ''} onChange={(e) => setEditProv({ ...editProv, apiKey: e.target.value })} />
              {editProv.envVars && editProv.envVars.length > 0 && (
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  自动读取环境变量：<code className="mono">{editProv.envVars.join(' / ')}</code>
                </div>
              )}
            </>
          )}
          {testFeedback && (
            <div style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 5, color: testFeedback.ok ? 'var(--green-bright)' : 'var(--red)' }}>
              {testFeedback.ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
              <span style={{ wordBreak: 'break-word' }}>{testFeedback.message}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, justifyContent: 'space-between', alignItems: 'center' }}>
            <button
              className="btn btn-ghost btn-sm"
              style={{ color: 'var(--red)' }}
              onClick={() => resetOrDeleteProvider(editProv)}
              title="清除自定义密钥或删除自定义服务商"
            >
              重置配置
            </button>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-sm" onClick={() => setShowSettings(false)}>取消</button>
              <button
                className="btn btn-primary btn-sm"
                disabled={testBusy}
                onClick={() => {
                  setActiveModel(editProv.model || '');
                  saveAndTestProvider(editProv, true);
                }}
              >
                {testBusy ? '验证中...' : '保存并拉取模型'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Desktop AI Apps & Local Login Session Sync Drawer */}
      {showDesktopSync && (
        <div
          data-testid="ai-desktop-sync-drawer"
          style={{
            padding: 9,
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            maxHeight: 320,
            overflowY: 'auto',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
              <Monitor size={12.5} color="var(--accent-text)" /> 本机桌面 AI 应用 &amp; 登录态桥接
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="btn btn-primary btn-sm"
                data-testid="ai-desktop-rescan-btn"
                disabled={desktopSyncBusy}
                style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                onClick={() => syncDesktopApps(false)}
              >
                <RefreshCw size={10} className={desktopSyncBusy ? 'spin' : ''} /> {desktopSyncBusy ? '同步中...' : '一键同步'}
              </button>
              <button className="btn btn-ghost btn-sm" style={{ height: 22, padding: '0 5px', fontSize: 11 }} onClick={() => setShowDesktopSync(false)}>×</button>
            </div>
          </div>

          {desktopSyncMsg && (
            <div style={{ fontSize: 10.5, color: 'var(--green-bright)', lineHeight: 1.45, padding: '4px 7px', borderRadius: 6, background: 'rgba(94,194,110,0.1)', border: '1px solid rgba(94,194,110,0.28)' }}>
              {desktopSyncMsg}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {desktopApps.map((app) => (
              <div
                key={app.id}
                style={{
                  padding: '6px 8px',
                  borderRadius: 7,
                  border: `1px solid ${app.authenticated ? 'rgba(94,194,110,0.4)' : (app.hasDesktopApp ? 'rgba(59,124,246,0.35)' : 'var(--border)')}`,
                  background: 'var(--bg-panel)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.name}</span>
                    {app.authenticated && app.canDirectConnect ? (
                      <span className="pill pill-green" style={{ fontSize: 9, padding: '0 4px', flexShrink: 0 }}>免 Key 直连</span>
                    ) : app.hasDesktopApp ? (
                      <span className="pill pill-blue" style={{ fontSize: 9, padding: '0 4px', flexShrink: 0 }}>已装 Desktop</span>
                    ) : app.installed ? (
                      <span className="pill pill-blue" style={{ fontSize: 9, padding: '0 4px', flexShrink: 0 }}>已安装 CLI</span>
                    ) : null}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2, lineHeight: 1.35 }}>
                    {app.detail}
                  </div>
                  {!app.authenticated && app.installHint && (
                    <div className="mono" style={{ fontSize: 9.5, color: 'var(--cyan)', marginTop: 2, opacity: 0.85, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={app.installHint}>
                      $ {app.installHint}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  {app.authenticated && app.canDirectConnect && (
                    <button
                      className="btn btn-primary btn-sm"
                      style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                      onClick={() => {
                        setProviderId(app.providerId);
                        setAiMode('visual-edit');
                        setShowDesktopSync(false);
                      }}
                    >
                      立即使用
                    </button>
                  )}
                  {app.hasDesktopApp && (
                    <button
                      className="btn btn-sm"
                      style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
                      title="唤起本机 Desktop 客户端并复制当前代码到剪贴板"
                      onClick={() => launchNativeDesktopApp(app.id, true)}
                    >
                      唤起 App
                    </button>
                  )}
                  {!app.authenticated && app.webChatUrl && (
                    <button
                      className="btn btn-sm"
                      style={{ height: 22, padding: '0 7px', fontSize: 10.5, borderColor: 'rgba(53, 116, 240, 0.4)', color: 'var(--accent-text)' }}
                      onClick={() => openEmbeddedDesktopSession(app.webChatUrl, app.providerId)}
                    >
                      免Key登录
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Embedded Persistent Zero-Key Desktop/Web Session Mode */}
      {aiMode === 'desktop-web' ? (
        <div
          data-testid="ai-desktop-web-session"
          style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-editor)' }}
        >
          {/* Quick Account Switcher Pills */}
          <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
            {WEB_SESSION_PRESETS.map((preset) => {
              const active = activeWebUrl.startsWith(preset.url.replace(/\/chat\/?$/, ''));
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                  style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                  onClick={() => {
                    setProviderId(preset.id);
                    setWebSessionUrl(preset.url);
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 22, padding: '0 6px', fontSize: 10.5, marginLeft: 'auto' }}
              title="用同一持久化登录态打开独立登录窗口（方便微信/Google/扫码弹窗登录）"
              onClick={() => {
                if (window.jetlite?.openPersistentWebSession) {
                  window.jetlite.openPersistentWebSession(activeWebUrl, `MASTERBRAIN · ${currentProvider?.shortName || 'AI'} 免 Key 登录`);
                } else {
                  openExternalUrlReliable(activeWebUrl);
                }
              }}
            >
              <ExternalLink size={10.5} /> 独立窗
            </button>
          </div>

          {/* 1-Click Send IDE Project & Code Context to Web AI Bar */}
          <div style={{ padding: '5px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel)', display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', fontSize: 10.5 }}>
            <button
              type="button"
              data-testid="ai-web-inject-project-btn"
              className={`btn btn-sm ${workspaceRoot ? 'btn-primary' : ''}`}
              disabled={!workspaceRoot || webProjectSending}
              style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
              title="智能提取左侧项目目录树、技术栈与关键源码，一键注入免Key对话框（自动脱敏密码）"
              onClick={() => injectContextIntoWebSession('project', { autoSend: false })}
            >
              <FolderOpen size={10.5} /> {webProjectSending ? '提取中...' : '注入项目全景'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!activeFile || webProjectSending}
              style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
              onClick={() => injectContextIntoWebSession('file')}
            >
              <FileCode2 size={10.5} color="var(--accent-text)" /> 当前文件
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!selectedCode?.trim() || webProjectSending}
              style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
              onClick={() => injectContextIntoWebSession('selection')}
            >
              <Copy size={10.5} color="var(--cyan)" /> 选中代码
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={webProjectSending}
              style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
              onClick={() => injectContextIntoWebSession('diff')}
            >
              <FileDiff size={10.5} color="var(--green-bright)" /> Git Diff
            </button>
            {webContextToast && (
              <span
                data-testid="ai-web-context-toast"
                style={{ color: 'var(--green-bright)', fontWeight: 600, marginLeft: 'auto', fontSize: 10.5 }}
              >
                {webContextToast}
              </span>
            )}
          </div>

          {typeof window !== 'undefined' && window.jetlite ? (
            React.createElement('webview', {
              ref: webviewRef,
              src: activeWebUrl,
              partition: 'persist:masterbrain-ai-web',
              allowpopups: 'true',
              useragent:
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
              style: { flex: 1, minHeight: 0, width: '100%', height: '100%', border: 'none', background: '#0b0f17' },
            })
          ) : (
            <div style={{ flex: 1, padding: 16, display: 'flex', flexDirection: 'column', gap: 10, color: 'var(--text-secondary)', fontSize: 12 }}>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                免 API Key 持久化登录会话（{activeWebUrl}）
              </div>
              <div style={{ lineHeight: 1.55 }}>
                在桌面客户端内可直接内嵌登录并长期保持账号会话；当前为浏览器运行模式，可点击下方按钮打开官方会话页面：
              </div>
              <button className="btn btn-primary btn-sm" onClick={() => openExternalUrlReliable(activeWebUrl)}>
                <Globe size={12} /> 打开 {activeWebUrl}
              </button>
            </div>
          )}

          {/* Keyless Project-Grounded Composer: auto-retrieves relevant project files for any question and injects/sends directly */}
          <div
            data-testid="ai-web-project-composer"
            style={{
              borderTop: '1px solid var(--border-strong)',
              background: 'var(--bg-panel)',
              padding: '7px 8px',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', fontSize: 10.5 }}>
              <button
                type="button"
                data-testid="ai-web-ctx-project"
                className={`ctx-chip ${attachProject && workspaceRoot ? 'active' : ''}`}
                disabled={!workspaceRoot}
                onClick={() => setAttachProject((v) => !v)}
                title="提问时按关键词自动检索左侧工程目录树与核心源码并带入免Key对话"
              >
                <FolderOpen size={10} /> @项目
              </button>
              {pinnedFiles.map((rel) => (
                <span
                  key={rel}
                  className="pill pill-green mono"
                  style={{ fontSize: 9.5, padding: '1px 5px', display: 'inline-flex', alignItems: 'center', gap: 3, maxWidth: 165 }}
                  title={rel}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {rel.split('/').pop()}
                  </span>
                  <button
                    type="button"
                    style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                    onClick={() => setPinnedFiles((prev) => prev.filter((x) => x !== rel))}
                    title="移除引用"
                  >
                    <X size={9} />
                  </button>
                </span>
              ))}
              {workspaceRoot && (
                <button
                  type="button"
                  data-testid="ai-web-ask-overview-btn"
                  className="btn btn-ghost btn-sm"
                  disabled={webProjectSending}
                  style={{ height: 19, padding: '0 6px', fontSize: 10, color: 'var(--cyan)' }}
                  onClick={() => submitWebProjectQuestion('这个项目是做什么的？请结合项目目录结构和核心源码给出清晰模块架构说明。')}
                >
                  <Sparkles size={9.5} /> 解读整个项目
                </button>
              )}
              <label
                style={{
                  marginLeft: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 10,
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
                title="勾选后填入网页输入框并自动触发发送；取消则仅填入输入框供修改"
              >
                <input
                  type="checkbox"
                  checked={webAutoSend}
                  onChange={(e) => setWebAutoSend(e.target.checked)}
                />
                自动发送
              </label>
            </div>
            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <input
                className="input"
                data-testid="ai-web-project-input"
                style={{ flex: 1, height: 28, fontSize: 11.5 }}
                placeholder={
                  workspaceRoot
                    ? `关联「${wsContext?.workspaceName || '当前项目'}」提问，自动检索相关源码发给免Key AI...`
                    : '输入问题并直接发送到免Key AI...'
                }
                value={webProjectPrompt}
                onChange={(e) => setWebProjectPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitWebProjectQuestion();
                  }
                }}
              />
              <button
                type="button"
                data-testid="ai-web-send-project-btn"
                className="btn btn-primary btn-sm"
                disabled={!webProjectPrompt.trim() || webProjectSending}
                style={{ height: 28, padding: '0 10px', fontSize: 11, flexShrink: 0 }}
                onClick={() => submitWebProjectQuestion()}
              >
                <Send size={11} /> {webProjectSending ? '检索中...' : (attachProject && workspaceRoot ? '带项目发送' : '发送')}
              </button>
            </div>
          </div>
        </div>
      ) : (
      <>
      {/* Conversation Stream */}
      <div ref={scrollRef} className="panel-body" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
        {messages.length === 0 && currentProvider && (
          <div style={{ padding: '4px 2px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {currentProvider.mode === 'cli' ? (
              <div
                data-testid="ai-desktop-bridge-card"
                style={{
                  padding: 12, borderRadius: 10,
                  border: `1px solid ${currentProvider.detected ? 'rgba(94,194,110,0.42)' : 'var(--border-strong)'}`,
                  background: 'linear-gradient(155deg, rgba(59,124,246,0.10) 0%, rgba(79,192,207,0.03) 100%)',
                  display: 'flex', flexDirection: 'column', gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <Monitor size={13.5} color="var(--accent-text)" style={{ flexShrink: 0 }} />
                    <div style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {currentProvider.name}
                    </div>
                  </div>
                  <span className={`pill ${currentProvider.detected ? 'pill-green' : 'pill-orange'}`} style={{ flexShrink: 0 }}>
                    {authBadgeLabel(currentProvider)}
                  </span>
                </div>

                {currentProvider.detectedPath && (
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--green-bright)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={currentProvider.detectedPath}>
                    ✓ 桥接路径: {currentProvider.detectedPath}
                  </div>
                )}

                {currentDesktopApp && (
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    {currentDesktopApp.detail}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    disabled={desktopSyncBusy}
                    onClick={() => syncDesktopApps(false)}
                  >
                    <RefreshCw size={11} className={desktopSyncBusy ? 'spin' : ''} /> 同步桌面登录态
                  </button>
                  <button
                    className="btn btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => launchNativeDesktopApp(currentProvider.id, true)}
                    title="唤起本机 Claude / Codex / Antigravity Desktop 客户端，并自动复制当前代码到剪贴板"
                  >
                    <Monitor size={11} color="var(--cyan)" /> 唤起 Desktop 带入代码
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => onOpenInteractiveCLI(currentProvider.detectedPath || currentProvider.interactiveCmd || currentProvider.command || '', currentProvider.name)}
                  >
                    <Terminal size={11} color="var(--accent-text)" /> 终端登录 / CLI
                  </button>
                  {currentProvider.webChatUrl && (
                    <button
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      onClick={() => openEmbeddedDesktopSession(currentProvider.webChatUrl, currentProvider.id)}
                    >
                      <Globe size={11} color="var(--green-bright)" /> 免 Key 内嵌登录
                    </button>
                  )}
                </div>

                {desktopSyncMsg && (
                  <div style={{ fontSize: 10.5, color: 'var(--green-bright)', lineHeight: 1.4 }}>
                    {desktopSyncMsg}
                  </div>
                )}

                {!currentProvider.detected && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      若暂未安装 CLI，也可直接填入官方 API Key 无缝启用可视化改代码 + 实时拉取模型：
                    </div>
                    <div style={{ display: 'flex', gap: 5 }}>
                      <input
                        className="input mono"
                        type="password"
                        style={{ flex: 1, fontSize: 11 }}
                        placeholder={`可选：粘贴 ${currentProvider.shortName} 官方 API Key...`}
                        value={quickKey}
                        onChange={(e) => setQuickKey(e.target.value)}
                      />
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={testBusy || !quickKey.trim()}
                        onClick={() => {
                          const next = {
                            ...currentProvider,
                            apiKey: quickKey.trim(),
                            model: activeModel.trim() || currentProvider.model,
                          };
                          saveAndTestProvider(next, false);
                        }}
                      >
                        {testBusy ? '验证中' : '直连'}
                      </button>
                    </div>
                    {testFeedback && (
                      <div style={{ fontSize: 10.5, display: 'flex', alignItems: 'center', gap: 5, color: testFeedback.ok ? 'var(--green-bright)' : 'var(--red)' }}>
                        {testFeedback.ok ? <CheckCircle2 size={11.5} /> : <AlertCircle size={11.5} />}
                        <span>{testFeedback.message}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : currentProvider.mode === 'http' && currentProvider.requiresKey && !currentProvider.detected ? (
              <div style={{
                padding: '12px 12px 11px',
                borderRadius: 11,
                border: '1px solid var(--border-strong)',
                background: 'linear-gradient(155deg, rgba(66,130,246,0.11) 0%, rgba(88,184,248,0.025) 100%), var(--bg-panel-alt)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-bright)' }}>
                    接入 {currentProvider.shortName || currentProvider.name}
                  </span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {currentProvider.consoleUrl && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ height: 21, padding: '0 6px', fontSize: 10.5, color: 'var(--accent-text)' }}
                        onClick={() => openExternalUrlReliable(currentProvider.consoleUrl)}
                        title="打开官网获取 API Key"
                      >
                        <ExternalLink size={10.5} /> 获取 Key
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ height: 21, padding: '0 6px', fontSize: 10.5, color: 'var(--green-bright)' }}
                      onClick={() => {
                        setShowDesktopSync(true);
                        syncDesktopApps(false);
                      }}
                      title="自动同步本机桌面端登录态"
                    >
                      <RefreshCw size={10.5} /> 桌面同步
                    </button>
                  </div>
                </div>

                {currentProvider.webChatUrl && (
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ height: 29, width: '100%' }}
                    onClick={() => openEmbeddedDesktopSession(currentProvider.webChatUrl, currentProvider.id)}
                  >
                    <Monitor size={12} /> 免 Key 直接登录账号
                  </button>
                )}

                <div style={{ display: 'flex', gap: 5 }}>
                  <input
                    className="input mono"
                    type="password"
                    style={{ flex: 1, height: 28, fontSize: 11 }}
                    placeholder={`或粘贴 ${currentProvider.shortName || currentProvider.name} API Key...`}
                    value={quickKey}
                    onChange={(e) => setQuickKey(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && quickKey.trim() && !testBusy) {
                        const next = {
                          ...currentProvider,
                          apiKey: quickKey.trim(),
                          model: activeModel.trim() || quickModel.trim() || currentProvider.model,
                        };
                        setActiveModel(next.model || '');
                        saveAndTestProvider(next, false);
                      }
                    }}
                  />
                  <button
                    className="btn btn-sm"
                    style={{ height: 28, padding: '0 10px' }}
                    disabled={testBusy || !quickKey.trim()}
                    onClick={() => {
                      const next = {
                        ...currentProvider,
                        apiKey: quickKey.trim(),
                        model: activeModel.trim() || quickModel.trim() || currentProvider.model,
                      };
                      setActiveModel(next.model || '');
                      saveAndTestProvider(next, false);
                    }}
                  >
                    {testBusy ? '验证中' : '保存'}
                  </button>
                </div>

                {testFeedback && (
                  <div style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 5, color: testFeedback.ok ? 'var(--green-bright)' : 'var(--red)' }}>
                    {testFeedback.ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                    <span>{testFeedback.message}</span>
                  </div>
                )}
              </div>
            ) : (
              <div style={{
                padding: '9px 11px', borderRadius: 10, border: '1px solid var(--border)',
                background: 'var(--bg-panel-alt)',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <Sparkles size={13} color="var(--accent-text)" style={{ flexShrink: 0 }} />
                  <span style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{currentProvider.name}</span>
                </div>
                <span className={`pill ${currentProvider.detected ? 'pill-green' : 'pill-orange'}`} style={{ flexShrink: 0 }}>
                  {authBadgeLabel(currentProvider)}
                </span>
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <button
                className="ai-prompt-chip"
                data-testid="ai-quick-explain-project"
                disabled={!workspaceRoot}
                onClick={() => sendPrompt(`请结合当前打开项目「${wsContext?.workspaceName || '当前工程'}」的真实目录结构、配置文件与核心源码，介绍这个项目是干啥的、包含哪些模块以及核心入口与启动方式。`, 'explain')}
              >
                <FolderOpen size={12} color="var(--green-bright)" />
                <span>解读整个项目</span>
              </button>
              <button
                className="ai-prompt-chip"
                disabled={!activeFile}
                onClick={() => onTriggerInlineEdit?.()}
              >
                <Wand2 size={12} color="var(--accent-text)" />
                <span>内联改写 {fmtShortcut('⌘I')}</span>
              </button>
              <button
                className="ai-prompt-chip"
                disabled={!activeFile}
                onClick={() => sendPrompt('重构当前文件代码，提升清晰度与性能，并以完整文件代码块输出以便逐块可视化审查。', 'visual-edit')}
              >
                <Layers size={12} color="var(--cyan)" />
                <span>代码重构</span>
              </button>
              <button
                className="ai-prompt-chip"
                disabled={!activeFile}
                onClick={() => sendPrompt('排查当前文件的潜在 Bug、空指针与边界问题，并给出可直接应用的可视化修复代码。', 'visual-edit')}
              >
                <Bug size={12} color="var(--orange)" />
                <span>排查 Bug</span>
              </button>
              <button
                className="ai-prompt-chip"
                disabled={!activeFile}
                onClick={() => sendPrompt('为当前文件编写完整的单元测试文件（使用准确的新建测试文件路径输出代码块）。', 'visual-edit')}
              >
                <TestTube2 size={12} color="var(--green-bright)" />
                <span>生成单测</span>
              </button>
              <button
                className="ai-prompt-chip"
                disabled={!activeFile}
                onClick={() => sendPrompt('清晰拆解这个文件的核心架构、数据流与关键函数逻辑。', 'explain')}
              >
                <BookOpen size={12} color="var(--accent-text)" />
                <span>解释当前文件</span>
              </button>
            </div>
          </div>
        )}

        {messages.map((m, idx) => {
          const isLastStreaming = streaming && idx === messages.length - 1 && m.role === 'assistant';
          return (
            <div key={m.id} className={`ai-msg ${m.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'}`} style={m.error ? { borderColor: 'var(--red)' } : undefined}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 600, color: m.error ? 'var(--red)' : 'var(--text-secondary)', marginBottom: 4 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  {m.role === 'user' ? 'You' : (m.provider || 'AI Hub')}
                  {m.role === 'assistant' && m.mode === 'visual-edit' && (
                    <span className="pill pill-blue" style={{ fontSize: 9, padding: '0 4px' }}>Visual Edit</span>
                  )}
                </span>
                {m.model && <span className="mono" style={{ fontSize: 10, opacity: 0.75 }}>{m.model}</span>}
              </div>
              {m.role === 'assistant' && (m.contextInfo || (m.toolLogs && m.toolLogs.length > 0)) && (
                <details
                  data-testid="ai-msg-context-pill"
                  style={{
                    marginBottom: 6,
                    padding: '4px 8px',
                    borderRadius: 6,
                    border: '1px solid rgba(25, 240, 160, 0.24)',
                    background: 'rgba(25, 240, 160, 0.05)',
                    fontSize: 10.5,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <summary style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, listStyle: 'none' }}>
                    <FolderOpen size={11} color="var(--green-bright)" style={{ flexShrink: 0 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                      已关联项目 <strong style={{ color: 'var(--text-primary)' }}>{m.contextInfo?.workspaceName}</strong>
                      {m.contextInfo?.includedFiles && m.contextInfo.includedFiles.length > 0
                        ? ` · 自动读取 ${m.contextInfo.includedFiles.slice(0, 3).join(', ')}${m.contextInfo.includedFiles.length > 3 ? ` (+${m.contextInfo.includedFiles.length - 3})` : ''}`
                        : ''}
                      {m.toolLogs && m.toolLogs.length > 0 ? ` · 工具调用 ${m.toolLogs.length} 次` : ''}
                    </span>
                    <ChevronDown size={10} style={{ flexShrink: 0 }} />
                  </summary>
                  <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 3, fontFamily: 'var(--font-mono)', fontSize: 10 }}>
                    {m.contextInfo?.techStack && m.contextInfo.techStack.length > 0 && (
                      <div>技术栈: {m.contextInfo.techStack.join(' · ')}{m.contextInfo.modules?.length ? ` | 模块: ${m.contextInfo.modules.join(', ')}` : ''}</div>
                    )}
                    {m.contextInfo?.includedFiles && m.contextInfo.includedFiles.length > 0 && (
                      <div style={{ color: 'var(--cyan)', wordBreak: 'break-all' }}>
                        已注入文件: {m.contextInfo.includedFiles.join(', ')}
                      </div>
                    )}
                    {m.toolLogs && m.toolLogs.length > 0 && (
                      <div style={{ color: 'var(--green-bright)' }}>
                        实时检索: {m.toolLogs.join(' → ')}
                      </div>
                    )}
                  </div>
                </details>
              )}
              {m.thinking && (
                <details
                  style={{
                    marginBottom: 7,
                    padding: '6px 8px',
                    borderRadius: 7,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-panel-alt)',
                    fontSize: 11.5,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <summary style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, fontWeight: 600, color: 'var(--cyan)', listStyle: 'none' }}>
                    <Brain size={12} /> 思考过程 ({m.thinking.length} 字) <ChevronDown size={11} style={{ marginLeft: 'auto' }} />
                  </summary>
                  <div style={{ marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5, opacity: 0.88 }}>
                    {m.thinking}
                  </div>
                </details>
              )}
              {renderMessageContent(m, isLastStreaming)}
            </div>
          );
        })}
      </div>

      {/* Latest AI Checkpoint Rollback Bar */}
      {latestCheckpoint && (
        <div style={{
          padding: '5px 10px',
          borderTop: '1px solid var(--border)',
          background: 'rgba(94,194,110,0.09)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          fontSize: 11,
        }}>
          <span style={{ color: 'var(--green-bright)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={latestCheckpoint.summary}>
            ✓ 检查点: {latestCheckpoint.summary}
          </span>
          <button
            className="btn btn-ghost btn-sm"
            style={{ height: 21, padding: '0 6px', fontSize: 10.5, color: 'var(--orange)', flexShrink: 0 }}
            onClick={() => handleRollback(latestCheckpoint.id)}
          >
            <RotateCcw size={10.5} /> 撤销改动
          </button>
        </div>
      )}

      {/* Cursor-Grade Floating AI Composer */}
      <div style={{ padding: '8px 9px 9px', borderTop: '1px solid var(--border)', background: 'var(--bg-panel)' }}>
        <div className="ai-composer-box" data-testid="ai-composer-box">
          {pinnedFiles.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 4 }}>
              {pinnedFiles.map((rel) => (
                <span
                  key={rel}
                  data-testid="ai-pinned-file-chip"
                  className="pill pill-blue"
                  style={{ fontSize: 10, padding: '1px 6px', gap: 4, maxWidth: '100%' }}
                >
                  <FileCode2 size={10} />
                  <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 }}>{rel}</span>
                  <X
                    size={10}
                    style={{ cursor: 'pointer', flexShrink: 0 }}
                    onClick={() => setPinnedFiles((prev) => prev.filter((x) => x !== rel))}
                  />
                </span>
              ))}
            </div>
          )}
          <textarea
            rows={2}
            data-testid="ai-composer-textarea"
            style={{
              width: '100%', resize: 'none', background: 'transparent', border: 'none', outline: 'none',
              color: 'var(--text-primary)', fontSize: 12.5, fontFamily: 'inherit', lineHeight: 1.48,
              padding: 0,
            }}
            placeholder={
              workspaceRoot
                ? `已关联「${wsContext?.workspaceName || workspaceRoot.split(/[\\/]/).filter(Boolean).pop()}」，直接提问或让 ${currentProvider?.shortName || 'AI'} 改代码...`
                : aiMode === 'visual-edit'
                  ? `让 ${currentProvider?.shortName || 'AI'} 可视化写代码或重构多文件...`
                  : `向 ${currentProvider?.shortName || 'AI'} 提问（解读 / 排查 / SQL）...`
            }
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendPrompt();
              }
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingTop: 2 }}>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 }}>
              <Paperclip size={11} color="var(--text-muted)" style={{ flexShrink: 0, marginRight: 1 }} />
              <button
                type="button"
                data-testid="ai-ctx-project"
                className={`ctx-chip ${attachProject && workspaceRoot ? 'active' : ''}`}
                aria-pressed={Boolean(attachProject && workspaceRoot)}
                onClick={() => setAttachProject((v) => !v)}
                title={workspaceRoot ? `自动关联左侧项目「${wsContext?.workspaceName || ''}」的目录树、配置与相关源码` : '打开左侧项目后自动启用全项目上下文'}
              >
                @项目
              </button>
              <button
                type="button"
                data-testid="ai-ctx-file"
                className={`ctx-chip ${attachFile ? 'active' : ''}`}
                aria-pressed={attachFile}
                onClick={() => setAttachFile((v) => !v)}
                title="附带当前打开的编辑器文件作为上下文"
              >
                @文件
              </button>
              <button
                type="button"
                data-testid="ai-ctx-selection"
                className={`ctx-chip ${attachSelection ? 'active' : ''}`}
                aria-pressed={attachSelection}
                onClick={() => setAttachSelection((v) => !v)}
                title="仅附带编辑器中选中的代码片段"
              >
                @选区
              </button>
              <button
                type="button"
                data-testid="ai-ctx-gitdiff"
                className={`ctx-chip ${attachGitDiff ? 'active' : ''}`}
                aria-pressed={attachGitDiff}
                onClick={() => setAttachGitDiff((v) => !v)}
                title="附带当前仓库 Git Diff 变更"
              >
                @Diff
              </button>
              <button
                type="button"
                data-testid="ai-ctx-dbschema"
                className={`ctx-chip ${attachDbSchema ? 'active-orange' : ''}`}
                aria-pressed={attachDbSchema}
                onClick={() => setAttachDbSchema((v) => !v)}
                title={activeDbName ? `附带数据库 ${activeDbName} 表结构` : '附带当前连接数据库表结构'}
              >
                @DB
              </button>
            </div>
            {streaming ? (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                style={{ height: 27, width: 27, padding: 0, borderRadius: 8, flexShrink: 0 }}
                onClick={() => abortRef.current?.abort()}
                title="停止生成"
              >
                <StopCircle size={13.5} />
              </button>
            ) : (
              <button
                type="button"
                data-testid="ai-composer-send-btn"
                className="btn btn-primary btn-sm"
                style={{ height: 27, width: 27, padding: 0, borderRadius: 8, flexShrink: 0 }}
                disabled={!input.trim()}
                onClick={() => sendPrompt()}
                title="发送 (Enter)"
              >
                <Send size={12.5} />
              </button>
            )}
          </div>
        </div>
      </div>
      </>
      )}
    </div>
  );
};
