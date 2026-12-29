import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Archive, ArrowLeftRight, Check, CheckCircle2, ChevronDown,
  ChevronRight, Clock, Copy, Download, Edit3, FileCode2, FolderGit2, GitBranch, GitCommit, GitMerge,
  Minus, Plus, RefreshCw, RotateCcw, Search, Sparkles, Terminal, Trash2, Upload, X, XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  GitCheckoutResult, GitCommitFile, GitCommitInfo, GitConsoleEntry, GitFileStatus, GitOpResult, GitStatusReport,
} from '../../types';
import { fmtShortcut } from '../../utils/platform';
import { useDialog } from '../modals/DialogContext';

type CommitStyleId = 'dongboot-zh' | 'devhelper-zh' | 'joycode-detailed' | 'single-line-zh' | 'conventional-en';

export function cleanCommitDraft(raw: string): string {
  let s = (raw || '')
    // Strip ANSI escape codes
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // Strip closed and unclosed <think>...</think> reasoning blocks (DeepSeek-R1 / Qwen / MiniMax / Gemini Thinking)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();

  if (!s) return '';

  // If the response contains a fenced code block (either entire string or embedded inside prose), extract its content
  const fencedMatch = s.match(/```(?:text|txt|gitcommit|commit|markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```/i);
  if (fencedMatch && fencedMatch[1].trim()) {
    s = fencedMatch[1].trim();
  }

  // Strip common conversational preamble lines
  const lines = s.replace(/\r\n/g, '\n').split('\n');
  const preambleRe = /^(?:here(?:'s| is)\b.*?:|based on\b.*?:|commit message\s*:|suggested commit message\s*:|conventional commit\s*:|以下是.*?:|提交信息(?:建议)?\s*[:：]|根据.*?(?:diff|改动).*?[:：])/i;
  const trailingRe = /^(?:let me know\b|hope this helps\b|feel free\b|note\s*:|说明\s*[:：]|以上.*)/i;

  while (lines.length > 0 && (!lines[0].trim() || preambleRe.test(lines[0].trim()))) {
    lines.shift();
  }
  while (lines.length > 0 && (!lines[lines.length - 1].trim() || trailingRe.test(lines[lines.length - 1].trim()))) {
    lines.pop();
  }

  s = lines.join('\n').trim();
  // Remove single-line wrapping quotes or backticks
  if (!s.includes('\n')) {
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith('`') && s.endsWith('`'))) {
      s = s.slice(1, -1).trim();
    }
  }
  return s;
}

interface GitCommitPanelProps {
  workspaceRoot: string;
  status: GitStatusReport | null;
  onRefresh: () => void;
  onSelectRepo?: (repoRoot: string) => void;
  onOpenFile?: (relPath: string) => void;
  onOpenDiff: (relPath: string, staged: boolean) => void;
  onShowHistory?: (relPath: string) => void;
  onOpenConflictResolver: (relPath?: string) => void;
  onCompareBranch: (targetBranch: string) => void;
  onOpenPullModal?: () => void;
  onGitCommandLogged?: (entry: { repoRoot: string; command: string; output: string; ok: boolean }) => void;
  focusRequest?: { pathPrefix: string; isDir: boolean; nonce: number } | null;
  refreshBridgeNonce?: number;
  onBeforeGitReadOrMutate?: (paths?: string[]) => Promise<void>;
  onAfterWorkingTreeChanged?: (paths?: string[], forceOverwriteDirty?: boolean) => Promise<void>;
  onAIGenerateCommit: (
    diff: string,
    meta?: {
      amend?: boolean;
      userHint?: string;
      style?: string;
      lang?: 'zh' | 'en';
      ticket?: string;
      customPrompt?: string;
      preferredProviderId?: string;
    },
  ) => Promise<string>;
  onAICodeReview: (diff: string, title: string, mode?: 'review' | 'dongboot-scan') => void;
  theme: string;
  fontSize: number;
}

export const GitCommitPanel: React.FC<GitCommitPanelProps> = React.memo(({
  workspaceRoot,
  status,
  onRefresh,
  onSelectRepo,
  onOpenFile,
  onOpenDiff,
  onShowHistory,
  onOpenConflictResolver,
  onCompareBranch,
  onOpenPullModal,
  onGitCommandLogged,
  focusRequest,
  refreshBridgeNonce = 0,
  onBeforeGitReadOrMutate,
  onAfterWorkingTreeChanged,
  onAIGenerateCommit,
  onAICodeReview,
}) => {
  const { showConfirm } = useDialog();
  const [message, setMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  // Authentic JetBrains Commit UX: Changes expanded, Unversioned Files collapsed by default
  const [changesOpen, setChangesOpen] = useState(true);
  const [untrackedOpen, setUntrackedOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [aiAction, setAiAction] = useState<'summary' | 'scan' | null>(null);
  const [notice, setNotice] = useState('');
  const [pushRecovery, setPushRecovery] = useState<'rejected' | 'no-upstream' | null>(null);
  const [fileCtxMenu, setFileCtxMenu] = useState<{ x: number; y: number; file: GitFileStatus } | null>(null);
  const [hunkModal, setHunkModal] = useState<{
    path: string; staged: boolean; hunks: any[];
  } | null>(null);
  const [commitStyle, setCommitStyle] = useState<CommitStyleId>('dongboot-zh');
  const [autoTicket, setAutoTicket] = useState(true);
  const [ticketPrefix, setTicketPrefix] = useState('');
  const [customCommitPrompt, setCustomCommitPrompt] = useState('');
  const [showStylePopover, setShowStylePopover] = useState(false);
  const [showHistoryPopover, setShowHistoryPopover] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [recentHistory, setRecentHistory] = useState<Array<{ key: string; subject: string; meta: string }>>([]);
  const [sessionHistory, setSessionHistory] = useState<string[]>([]);
  const [commitBridge, setCommitBridge] = useState<{
    dongBootDetected?: boolean;
    devHelperDetected?: boolean;
    joyCodeDetected?: boolean;
    gatewayBaseUrl?: string;
    gatewayModel?: string;
    gatewayHasKey?: boolean;
    plugins?: Array<{ name: string; kind: string; source: string }>;
  } | null>(null);
  const lastRepoRef = useRef<string>('');
  const seenPathsRef = useRef<Set<string>>(new Set());

  const loadCommitBridge = async () => {
    try {
      const res = await api<any>('/api/jetbrains/commit-plugins');
      if (res) {
        setCommitBridge(res);
        if (res.style) setCommitStyle(res.style);
        if (typeof res.autoTicket === 'boolean') setAutoTicket(res.autoTicket);
        if (typeof res.ticketPrefix === 'string') setTicketPrefix(res.ticketPrefix);
        if (typeof res.customPrompt === 'string') setCustomCommitPrompt(res.customPrompt);
      }
    } catch {}
  };

  useEffect(() => {
    loadCommitBridge();
  }, [refreshBridgeNonce]);

  useEffect(() => {
    onRefresh();
  }, []);

  const toggleHistoryPopover = async () => {
    const nextOpen = !showHistoryPopover;
    setShowStylePopover(false);
    setShowHistoryPopover(nextOpen);
    if (!nextOpen) return;
    setHistoryLoading(true);
    try {
      const log = await api<GitCommitInfo[]>('/api/git/log?limit=12');
      const items: Array<{ key: string; subject: string; meta: string }> = [];
      const seen = new Set<string>();
      for (const s of sessionHistory) {
        const clean = s.trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        items.push({ key: `sess-${items.length}`, subject: clean, meta: '本次提交' });
      }
      for (const c of Array.isArray(log) ? log : []) {
        const clean = (c.subject || '').trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        items.push({
          key: c.hash || `git-${items.length}`,
          subject: clean,
          meta: [c.shortHash, c.relDate].filter(Boolean).join(' · '),
        });
      }
      setRecentHistory(items);
    } catch {
      setRecentHistory(
        sessionHistory.map((s, i) => ({ key: `sess-${i}`, subject: s, meta: '本次提交' })),
      );
    } finally {
      setHistoryLoading(false);
    }
  };

  const persistCommitPrefs = async (next: {
    style?: CommitStyleId;
    autoTicket?: boolean;
    ticketPrefix?: string;
    customPrompt?: string;
  }) => {
    const s = next.style ?? commitStyle;
    const at = next.autoTicket ?? autoTicket;
    const tp = next.ticketPrefix ?? ticketPrefix;
    const cp = next.customPrompt ?? customCommitPrompt;
    setCommitStyle(s);
    setAutoTicket(at);
    setTicketPrefix(tp);
    setCustomCommitPrompt(cp);
    try {
      const res = await api<any>('/api/jetbrains/commit-plugins', {
        method: 'POST',
        body: JSON.stringify({
          style: s,
          lang: s === 'conventional-en' ? 'en' : 'zh',
          autoTicket: at,
          ticketPrefix: tp,
          customPrompt: cp,
        }),
      });
      if (res) setCommitBridge(res);
    } catch {}
  };

  const extractBranchTicket = (branch?: string): string => {
    if (!branch) return '';
    const m = branch.match(/\b([A-Za-z]{2,10}-\d+)\b|#(\d{2,8})/);
    if (!m) return '';
    return m[1] ? m[1].toUpperCase() : `#${m[2]}`;
  };

  const applyCommitTypeChip = (t: string) => {
    setMessage((prev) => {
      const trimmed = prev.trimStart();
      if (/^(?:feat|fix|refactor|perf|docs|test|chore|style)(?:\([^)]+\))?:\s*/i.test(trimmed)) {
        return trimmed.replace(/^(?:feat|fix|refactor|perf|docs|test|chore|style)(\([^)]+\))?:\s*/i, `${t}$1: `);
      }
      return `${t}: ${trimmed}`;
    });
  };

  const repoKey = status?.activeRepo || status?.root || '';
  const filesSignature = (status?.files || [])
    .map((f) => `${f.path}|${f.status}|${f.staged ? 1 : 0}`)
    .join('\n');

  // Sync checked paths accurately across repo switches and status refreshes without overriding deliberate unchecks
  useEffect(() => {
    if (!status?.files) return;
    const isNewRepo = lastRepoRef.current !== repoKey;
    if (isNewRepo) {
      lastRepoRef.current = repoKey;
      seenPathsRef.current = new Set();
    }
    const valid = new Set(status.files.map((f) => f.path));
    setCheckedPaths((prev) => {
      const next = new Set<string>();
      if (!isNewRepo) {
        for (const p of prev) {
          if (valid.has(p)) next.add(p);
        }
      }
      for (const f of status.files) {
        if (!seenPathsRef.current.has(f.path)) {
          if (f.staged || f.status !== 'untracked') {
            next.add(f.path);
          }
        }
      }
      return next;
    });
    seenPathsRef.current = valid;
  }, [repoKey, filesSignature]);

  useEffect(() => {
    if (!focusRequest || !status?.files) return;
    const prefix = (focusRequest.pathPrefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const matched = new Set<string>();
    let hasUntracked = false;
    for (const f of status.files) {
      const fp = f.path.replace(/\\/g, '/');
      const hit = !prefix || prefix === '.'
        ? true
        : focusRequest.isDir
          ? (fp === prefix || fp.startsWith(`${prefix}/`))
          : fp === prefix;
      if (hit) {
        matched.add(f.path);
        if (f.status === 'untracked') hasUntracked = true;
      }
    }
    setChangesOpen(true);
    if (hasUntracked) setUntrackedOpen(true);
    if (matched.size > 0) {
      setCheckedPaths(matched);
      setNotice(`已聚焦 ${prefix || '仓库'} (${matched.size} 个变更文件)`);
    } else if (prefix && prefix !== '.') {
      setNotice(`目录 ${prefix} 下当前无待提交改动`);
    }
  }, [focusRequest?.nonce]);

  useEffect(() => {
    const onGlobalClose = (ev: Event) => {
      const src = (ev as CustomEvent)?.detail?.source;
      if (src !== 'git') setFileCtxMenu(null);
    };
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => window.removeEventListener('mb:close-menus', onGlobalClose);
  }, []);

  useEffect(() => {
    if (!fileCtxMenu) return;
    window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'git' } }));
    const close = () => setFileCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFileCtxMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [fileCtxMenu]);

  const toggleCheck = (path: string) => {
    setCheckedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const runAction = async (fn: () => Promise<any>, okMsg?: string, afterSync?: { paths?: string[]; force?: boolean }) => {
    setBusy(true);
    setNotice('');
    try {
      const res = await fn();
      if (okMsg) setNotice(okMsg);
      else if (res?.output) setNotice(res.output);
      if (afterSync) {
        await onAfterWorkingTreeChanged?.(afterSync.paths, afterSync.force);
      }
      onRefresh();
      return true;
    } catch (e: any) {
      setNotice(`Error: ${e.message}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const runSmartGitOp = async (op: string, okMsg?: string) => {
    setBusy(true);
    setNotice('');
    setPushRecovery(null);
    const mutatesTree = op === 'pull' || op === 'pull-rebase' || op.startsWith('abort-') || op.startsWith('continue-');
    try {
      if (mutatesTree || op === 'push' || op === 'push-set-upstream') {
        await onBeforeGitReadOrMutate?.();
      }
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op, repo: status?.activeRepo || status?.root || '' }),
      });
      onGitCommandLogged?.({
        repoRoot: status?.activeRepo || status?.root || '',
        command: res.command || `git ${op}`,
        output: res.output || res.errorMessage || '',
        ok: Boolean(res.ok),
      });
      if (mutatesTree) {
        await onAfterWorkingTreeChanged?.(undefined, op.startsWith('abort-'));
      }
      onRefresh();
      if (res.ok) {
        setNotice(res.summary || okMsg || `${op} succeeded`);
        return true;
      }
      if (res.hasConflicts) {
        setNotice(`检测到合并冲突 (${res.conflictList?.length || 1} 个文件)，已自动打开三路冲突解决器。`);
        onOpenConflictResolver(res.conflictList?.[0]);
        return false;
      }
      if (res.noUpstream) {
        setPushRecovery('no-upstream');
        setNotice('当前分支尚未关联远程上游分支，点击上方一键设置并推送。');
        return false;
      }
      if (res.pushRejected) {
        setPushRecovery('rejected');
        setNotice('远端存在新提交导致 Push 被拒绝，请选择下方安全同步方案。');
        return false;
      }
      setNotice(`Error: ${res.summary || res.errorMessage || 'Git operation failed'}`);
      return false;
    } catch (e: any) {
      setNotice(`Error: ${e.message}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handlePullAndPush = async (rebase: boolean) => {
    setBusy(true);
    setNotice(rebase ? '正在执行 Pull --rebase...' : '正在执行 Pull (Merge)...');
    setPushRecovery(null);
    try {
      await onBeforeGitReadOrMutate?.();
      const pullRes = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op: rebase ? 'pull-rebase' : 'pull' }),
      });
      await onAfterWorkingTreeChanged?.();
      onRefresh();
      if (!pullRes.ok) {
        if (pullRes.hasConflicts) {
          setNotice('拉取时发生冲突，解决冲突后即可继续 Push。');
          onOpenConflictResolver(pullRes.conflictList?.[0]);
        } else {
          setNotice(`Error: ${pullRes.errorMessage || pullRes.output}`);
        }
        return;
      }
      setNotice('同步成功，正在自动 Push...');
      const pushRes = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op: 'push' }),
      });
      onRefresh();
      if (pushRes.ok) {
        setNotice(rebase ? 'Pull (Rebase) & Push 成功！' : 'Pull (Merge) & Push 成功！');
      } else if (pushRes.pushRejected) {
        setPushRecovery('rejected');
        setNotice('Push 再次被拒绝，远端可能又有新提交。');
      } else {
        setNotice(`Error: ${pushRes.errorMessage || pushRes.output}`);
      }
    } catch (e: any) {
      setNotice(`Error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  // Authentic IntelliJ Atomic Commit: flushes unsaved buffers and commits STRICTLY the checked files!
  const handleCommit = async (andPush: boolean) => {
    if (!message.trim()) return;
    const selected = Array.from(checkedPaths);
    const inProgState = status?.inProgressState || '';
    if (!amend && !inProgState && selected.length === 0) {
      setNotice('请至少勾选一个要提交的文件。');
      return;
    }
    setBusy(true);
    setNotice('');
    setPushRecovery(null);
    try {
      await onBeforeGitReadOrMutate?.(selected.length > 0 ? selected : undefined);
      await api<any>('/api/git/commit', {
        method: 'POST',
        body: JSON.stringify({
          message,
          amend,
          stageAll: false,
          paths: selected,
        }),
      });
      const committedMsg = message.trim();
      if (committedMsg) {
        setSessionHistory((prev) => [committedMsg, ...prev.filter((x) => x !== committedMsg)].slice(0, 15));
      }
      setMessage('');
      onRefresh();
      if (andPush) {
        const pushRes = await api<GitOpResult>('/api/git/smart-op', {
          method: 'POST',
          body: JSON.stringify({ op: 'push' }),
        });
        onRefresh();
        if (pushRes.ok) {
          setNotice('Commit & Push 成功！');
        } else if (pushRes.noUpstream) {
          setPushRecovery('no-upstream');
          setNotice('本地提交已完成！当前分支尚未绑定远程上游，请点击上方一键推送。');
        } else if (pushRes.pushRejected) {
          setPushRecovery('rejected');
          setNotice('本地提交已完成，但远端有新提交导致 Push 被拒绝，请点击上方一键 Pull & Push。');
        } else {
          setNotice(`已提交本地，但 Push 失败: ${pushRes.errorMessage || pushRes.output}`);
        }
      } else {
        setNotice('Committed successfully!');
      }
    } catch (e: any) {
      setNotice(`Error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAICommitMsg = async () => {
    setBusy(true);
    setAiAction('summary');
    const selected = Array.from(checkedPaths);
    const userHint = message.trim();
    const lang: 'zh' | 'en' = commitStyle === 'conventional-en' ? 'en' : 'zh';
    const effectiveTicket = ticketPrefix.trim() || (autoTicket ? extractBranchTicket(status?.branch) : '');
    const draftPayload = {
      paths: selected,
      lang,
      style: commitStyle,
      branch: status?.branch || '',
      ticketPrefix: ticketPrefix.trim(),
      autoTicket,
    };
    const styleLabel =
      commitStyle === 'dongboot-zh' ? 'DongBoot AI总结'
        : commitStyle === 'devhelper-zh' ? 'DevHelper 中文'
          : commitStyle === 'joycode-detailed' ? 'JoyCode 详述'
            : commitStyle === 'single-line-zh' ? '单行中文'
              : 'EN';
    setNotice(selected.length > 0 ? `正在按「${styleLabel}」分析已勾选的 ${selected.length} 个文件 Diff...` : `正在按「${styleLabel}」分析当前工作区改动...`);
    try {
      // Flush unsaved Monaco edits so AI analyzes the exact code on screen!
      await onBeforeGitReadOrMutate?.(selected.length > 0 ? selected : undefined);
      const diffRes = await api<{ diff: string }>('/api/git/diff-all', {
        method: 'POST',
        body: JSON.stringify({
          paths: selected,
          staged: false,
          includeUntracked: true,
        }),
      });
      if (!diffRes.diff?.trim()) {
        setNotice('当前没有可总结的改动（请先修改或勾选文件）。');
        return;
      }
      try {
        const generated = cleanCommitDraft(await onAIGenerateCommit(diffRes.diff, {
          amend,
          userHint,
          style: commitStyle,
          lang,
          ticket: effectiveTicket || undefined,
          customPrompt: customCommitPrompt.trim() || undefined,
          preferredProviderId: commitBridge?.gatewayBaseUrl && commitBridge?.gatewayHasKey ? 'jd-devhelper' : undefined,
        }));
        if (generated) {
          setMessage(generated);
          setNotice(`✓ 已按「${styleLabel}」根据${selected.length > 0 ? `已勾选的 ${selected.length} 个文件` : '工作区改动'}生成提交说明`);
          return;
        }
      } catch (aiErr: any) {
        const draftRes = await api<{ message: string }>('/api/git/draft-commit-msg', {
          method: 'POST',
          body: JSON.stringify({ diff: diffRes.diff, ...draftPayload }),
        });
        if (draftRes?.message?.trim()) {
          setMessage(draftRes.message.trim());
          setNotice(`✓ 已按「${styleLabel}」生成提交说明（AI 未就绪: ${String(aiErr?.message || '').slice(0, 60)}，已自动本地总结）`);
          return;
        }
        throw aiErr;
      }
      const draftRes = await api<{ message: string }>('/api/git/draft-commit-msg', {
        method: 'POST',
        body: JSON.stringify({ diff: diffRes.diff, ...draftPayload }),
      });
      if (draftRes?.message?.trim()) {
        setMessage(draftRes.message.trim());
        setNotice(`✓ 已按「${styleLabel}」自动生成提交说明`);
      } else {
        setNotice('未能生成 Commit Message，请重试或手动输入。');
      }
    } catch (e: any) {
      setNotice(`AI error: ${e.message}`);
    } finally {
      setBusy(false);
      setAiAction(null);
    }
  };

  const handleAIReview = async (mode: 'review' | 'dongboot-scan' = 'review') => {
    setBusy(true);
    setAiAction('scan');
    try {
      const selected = Array.from(checkedPaths);
      await onBeforeGitReadOrMutate?.(selected.length > 0 ? selected : undefined);
      const diffRes = await api<{ diff: string }>('/api/git/diff-all', {
        method: 'POST',
        body: JSON.stringify({
          paths: selected,
          staged: false,
          includeUntracked: true,
        }),
      });
      if (!diffRes.diff?.trim()) {
        setNotice(mode === 'dongboot-scan'
          ? '当前没有可扫描的改动（请先修改或勾选文件）。'
          : 'No diff available for review.');
        return;
      }
      const title = mode === 'dongboot-scan'
        ? (selected.length > 0
          ? `DongBoot AI扫描 · 已勾选 ${selected.length} 个文件 (${status?.branch || 'HEAD'})`
          : `DongBoot AI扫描 · 工作区改动 (${status?.branch || 'HEAD'})`)
        : (selected.length > 0
          ? `Selected ${selected.length} File(s) Diff (${status?.branch || 'HEAD'})`
          : `Working Tree Diff (${status?.branch || 'HEAD'})`);
      setNotice(mode === 'dongboot-scan'
        ? `✓ 已将${selected.length > 0 ? `已勾选的 ${selected.length} 个文件` : '工作区改动'}提交给 AI 扫描`
        : '');
      onAICodeReview(diffRes.diff, title, mode);
    } catch (e: any) {
      setNotice(`Error: ${e.message}`);
    } finally {
      setBusy(false);
      setAiAction(null);
    }
  };

  const openHunks = async (file: GitFileStatus, staged: boolean) => {
    const fd = await api<any>(`/api/git/diff?path=${encodeURIComponent(file.path)}&staged=${staged}`);
    setHunkModal({ path: file.path, staged, hunks: fd.hunks || [] });
  };

  if (!status?.isRepo) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div className="panel-header"><span>Commit</span></div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.55 }}>
            This workspace is not yet under Git version control.
          </div>
          {workspaceRoot && (
            <button className="btn btn-primary" onClick={() => runAction(() => api('/api/git/init', { method: 'POST' }), 'Initialized Git repository')}>
              <FolderGit2 size={14} /> Enable Git Integration
            </button>
          )}
        </div>
      </div>
    );
  }

  const conflicted = status.files.filter((f) => f.conflicted);
  const trackedChanges = status.files.filter((f) => !f.conflicted && f.status !== 'untracked');
  const untrackedFiles = status.files.filter((f) => !f.conflicted && f.status === 'untracked');
  const inProg = status.inProgressState || '';

  const continueOp = inProg === 'REBASE' ? 'continue-rebase'
    : inProg === 'CHERRY-PICK' ? 'continue-cherry-pick'
      : inProg === 'REVERT' ? 'continue-revert'
        : 'continue-merge';
  const abortOp = inProg === 'REBASE' ? 'abort-rebase'
    : inProg === 'CHERRY-PICK' ? 'abort-cherry-pick'
      : inProg === 'REVERT' ? 'abort-revert'
        : 'abort-merge';

  const statusColor = (f: GitFileStatus) => {
    if (f.conflicted) return 'var(--red)';
    if (f.status === 'untracked' || f.status === 'added') return 'var(--git-added)';
    if (f.status === 'deleted') return 'var(--git-deleted)';
    return 'var(--git-modified)';
  };

  const renderFileRow = (f: GitFileStatus) => {
    const checked = checkedPaths.has(f.path);
    const parts = f.path.split('/');
    const name = parts.pop();
    const dir = parts.join('/');
    return (
      <div
        key={`${f.path}-${f.indexCode}${f.workCode}`}
        className="tree-row"
        data-testid="git-file-row"
        data-file-path={f.path}
        style={{ paddingLeft: 18, height: 26 }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const menuW = 220;
          const menuH = 190;
          setFileCtxMenu({
            x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
            y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
            file: f,
          });
        }}
      >
        <input
          type="checkbox"
          data-testid="git-file-checkbox"
          data-file-path={f.path}
          checked={checked}
          onChange={() => toggleCheck(f.path)}
          onClick={(e) => e.stopPropagation()}
          style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
        />
        <div
          style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 5, overflow: 'hidden' }}
          onClick={() => onOpenDiff(f.path, f.staged && !f.unstaged)}
          title={`${f.path} — 单击预览 Diff · 右键更多操作`}
        >
          <span style={{ color: statusColor(f), fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
          {dir && <span style={{ color: 'var(--text-muted)', fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis' }}>{dir}</span>}
        </div>
        {f.staged && <span className="pill pill-green" style={{ fontSize: 9.5, padding: '0 4px' }}>S</span>}
        <button className="btn btn-ghost btn-sm" style={{ padding: '1px 4px' }} title="Stage / Unstage Hunks" onClick={() => openHunks(f, f.staged && !f.unstaged)}>
          H
        </button>
        {f.staged ? (
          <button className="btn btn-ghost btn-sm" style={{ padding: '1px 4px' }} title="Unstage" onClick={() => runAction(() => api('/api/git/unstage', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }))}>
            <Minus size={11} />
          </button>
        ) : (
          <button className="btn btn-ghost btn-sm" style={{ padding: '1px 4px' }} title="Stage" onClick={() => runAction(async () => {
            await onBeforeGitReadOrMutate?.([f.path]);
            return api('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) });
          })}>
            <Plus size={11} />
          </button>
        )}
        <button
          className="btn btn-ghost btn-sm"
          data-testid="git-file-rollback-btn"
          data-file-path={f.path}
          style={{ padding: '1px 4px' }}
          title={f.status === 'untracked' ? 'Delete Untracked File' : f.status === 'added' ? 'Unstage Newly Added File (keeps file on disk)' : 'Rollback File to HEAD'}
          onClick={async () => {
            const ok = await showConfirm({
              title: f.status === 'untracked' ? '删除未跟踪文件' : f.status === 'added' ? '取消暂存新文件' : '回滚文件改动 · Rollback',
              message: f.status === 'added'
                ? `确定将新文件 ${f.path} 退回未跟踪状态吗？（不会删除磁盘上的源码文件）`
                : `确定${f.status === 'untracked' ? '删除' : '丢弃'} ${f.path} 的未提交改动并恢复至 HEAD 吗？`,
              confirmText: f.status === 'untracked' ? '确认删除' : f.status === 'added' ? '取消暂存' : '回滚改动',
              danger: f.status !== 'added',
            });
            if (ok) {
              runAction(
                () => api('/api/git/discard', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }),
                undefined,
                { paths: [f.path], force: true },
              );
            }
          }}
        >
          <RotateCcw size={11} />
        </button>
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          Commit <span className="pill pill-blue">{status.branch}</span>
          {(status.ahead > 0 || status.behind > 0) && (
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              {status.ahead > 0 ? `↑${status.ahead}` : ''}{status.behind > 0 ? ` ↓${status.behind}` : ''}
            </span>
          )}
        </span>
        <div style={{ display: 'flex', gap: 1 }}>
          <button className="btn btn-ghost btn-sm" title="AI Code Review Working Diff" onClick={() => handleAIReview('review')}>
            <Sparkles size={13} color="var(--accent-text)" />
          </button>
          <button className="btn btn-ghost btn-sm" title="Fetch All" onClick={() => runSmartGitOp('fetch', 'Fetched remotes')}>
            <RefreshCw size={12} />
          </button>
          <button
            className="btn btn-ghost btn-sm"
            data-testid="git-panel-pull-btn"
            title={`Pull... (${fmtShortcut('⌘T')})`}
            onClick={() => (onOpenPullModal ? onOpenPullModal() : runSmartGitOp('pull', 'Pulled latest changes'))}
          >
            <Download size={12} />
          </button>
          <button className="btn btn-ghost btn-sm" title={`Push (${fmtShortcut('⌘⇧K')})`} onClick={() => runSmartGitOp('push', 'Pushed to remote!')}>
            <Upload size={12} />
          </button>
        </div>
      </div>

      {/* Multi-Repo Switcher Bar (shows when workspace has nested/multiple Git repositories) */}
      {status.repos && status.repos.length > 0 && (status.repos.length > 1 || status.repos[0].relPath !== '.') && (
        <div
          data-testid="git-repo-switcher-bar"
          style={{
            padding: '5px 8px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11,
          }}
        >
          <FolderGit2 size={12} color="var(--green-bright)" style={{ flexShrink: 0 }} />
          {status.repos.length > 1 ? (
            <select
              className="select"
              data-testid="git-repo-select"
              style={{ flex: 1, height: 24, fontSize: 11 }}
              value={status.activeRepo || status.root}
              onChange={(e) => onSelectRepo?.(e.target.value)}
            >
              {status.repos.map((r) => (
                <option key={r.root} value={r.root}>
                  {r.relPath === '.' ? r.name : r.relPath} ({r.branch}{r.changedCount > 0 ? ` · ${r.changedCount}` : ''})
                </option>
              ))}
            </select>
          ) : (
            <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--text-secondary)' }}>
              {status.repos[0].relPath} ({status.repos[0].branch})
            </span>
          )}
          <span className="pill pill-green" style={{ fontSize: 9.5, flexShrink: 0 }}>
            {status.repos.length} 仓库
          </span>
        </div>
      )}

      {/* In-Progress MERGE / REBASE / CHERRY-PICK Humanized Control Banner */}
      {inProg && (
        <div style={{
          margin: '8px 8px 2px',
          padding: '8px 10px',
          borderRadius: 8,
          border: `1px solid ${conflicted.length > 0 ? 'rgba(229,83,96,0.5)' : 'rgba(95,173,101,0.5)'}`,
          background: conflicted.length > 0 ? 'rgba(229,83,96,0.1)' : 'rgba(95,173,101,0.1)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: conflicted.length > 0 ? 'var(--red)' : 'var(--green-bright)', display: 'flex', alignItems: 'center', gap: 5 }}>
              {conflicted.length > 0 ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />}
              {inProg} 进行中
            </span>
            <span className={`pill ${conflicted.length > 0 ? 'pill-red' : 'pill-green'}`}>
              {conflicted.length > 0 ? `${conflicted.length} 个冲突待处理` : '冲突已全部解决'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {conflicted.length > 0 ? (
              <button className="btn btn-danger btn-sm" onClick={() => onOpenConflictResolver(conflicted[0]?.path)}>
                <GitMerge size={11} /> 打开三路冲突解决器
              </button>
            ) : (
              <button
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => runSmartGitOp(continueOp, `${inProg} 已完成！`)}
              >
                <CheckCircle2 size={11} /> {inProg === 'MERGE' ? '完成 Merge 提交' : `继续 ${inProg}`}
              </button>
            )}
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={async () => {
                const ok = await showConfirm({
                  title: `中止 ${inProg}`,
                  message: `确定要中止当前的 ${inProg} 并还原工作区吗？`,
                  confirmText: `中止 ${inProg}`,
                  danger: true,
                });
                if (ok) {
                  runSmartGitOp(abortOp, `已中止 ${inProg}`);
                }
              }}
            >
              <XCircle size={11} /> 中止 {inProg}
            </button>
          </div>
        </div>
      )}

      {/* Push Rejected / No Upstream Humanized Recovery Card */}
      {pushRecovery && (
        <div style={{
          margin: '8px 8px 2px',
          padding: '9px 10px',
          borderRadius: 8,
          border: '1px solid rgba(217,140,74,0.55)',
          background: 'rgba(217,140,74,0.12)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--orange)', display: 'flex', alignItems: 'center', gap: 5 }}>
              <AlertTriangle size={13} />
              {pushRecovery === 'no-upstream' ? '未设置远程上游分支' : 'Push 被远端拒绝（存在冲突/新提交）'}
            </span>
            <button className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={() => setPushRecovery(null)}><X size={11} /></button>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            {pushRecovery === 'no-upstream'
              ? `分支 ${status.branch} 还没有推送过远端。点击下方按钮将自动绑定 origin/${status.branch} 并推送：`
              : '远端分支已有其他人提交的新代码。推荐先安全拉取合并，若有冲突将自动进入三路解决器：'}
          </div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {pushRecovery === 'no-upstream' ? (
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => runSmartGitOp('push-set-upstream', '已设置上游并成功 Push！')}>
                <Upload size={11} /> 绑定上游并推送 (-u)
              </button>
            ) : (
              <>
                <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handlePullAndPush(false)}>
                  <Download size={11} /> Pull (Merge) &amp; Push
                </button>
                <button className="btn btn-sm" disabled={busy} onClick={() => handlePullAndPush(true)}>
                  Pull (Rebase) &amp; Push
                </button>
                {status.upstream && (
                  <button className="btn btn-sm" onClick={() => onCompareBranch(status.upstream)}>
                    <ArrowLeftRight size={11} /> 对比远端差异
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* IntelliJ-style Changelists Tree (Top Half) */}
      <div className="panel-body" style={{ padding: '6px 2px' }}>
        {conflicted.length > 0 && (
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--red)', padding: '2px 10px', display: 'flex', alignItems: 'center', gap: 5 }}>
              <AlertTriangle size={12} /> Merge Conflicts ({conflicted.length})
            </div>
            {conflicted.map((f) => (
              <div key={`c-${f.path}`} className="tree-row" style={{ paddingLeft: 10 }} onClick={() => onOpenConflictResolver(f.path)}>
                <span style={{ flex: 1, color: 'var(--red)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.path}</span>
                <button className="btn btn-danger btn-sm">逐块三路合并</button>
              </div>
            ))}
          </div>
        )}

        {/* Collapsible Changes Group (Expanded by Default like IntelliJ IDEA) */}
        <div style={{ marginBottom: 4 }}>
          <div className="git-group-header" data-testid="git-changes-header">
            <button
              type="button"
              className="git-group-toggle"
              data-testid="git-changes-toggle"
              aria-expanded={changesOpen}
              onClick={() => setChangesOpen((v) => !v)}
            >
              {changesOpen ? <ChevronDown size={13} color="var(--text-secondary)" /> : <ChevronRight size={13} color="var(--text-secondary)" />}
              <span>Changes</span>
              <span className="git-group-count">
                {(() => {
                  const sel = trackedChanges.filter((f) => checkedPaths.has(f.path)).length;
                  return sel > 0 && sel < trackedChanges.length
                    ? `${sel}/${trackedChanges.length} files`
                    : `${trackedChanges.length} ${trackedChanges.length === 1 ? 'file' : 'files'}`;
                })()}
              </span>
            </button>
            {trackedChanges.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ fontSize: 10.5, padding: '1px 5px' }}
                onClick={(e) => {
                  e.stopPropagation();
                  const allSelected = trackedChanges.every((f) => checkedPaths.has(f.path));
                  setCheckedPaths((prev) => {
                    const next = new Set(prev);
                    trackedChanges.forEach((f) => (allSelected ? next.delete(f.path) : next.add(f.path)));
                    return next;
                  });
                }}
              >
                {trackedChanges.every((f) => checkedPaths.has(f.path)) ? 'Uncheck' : 'Check All'}
              </button>
            )}
          </div>
          {changesOpen && trackedChanges.map(renderFileRow)}
        </div>

        {/* Collapsible Unversioned Files Group (Collapsed by Default like IntelliJ IDEA!) */}
        {untrackedFiles.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            <div className="git-group-header" data-testid="git-untracked-header">
              <button
                type="button"
                className="git-group-toggle"
                data-testid="git-untracked-toggle"
                aria-expanded={untrackedOpen}
                onClick={() => setUntrackedOpen((v) => !v)}
              >
                {untrackedOpen ? <ChevronDown size={13} color="var(--text-secondary)" /> : <ChevronRight size={13} color="var(--text-secondary)" />}
                <span style={{ color: 'var(--text-secondary)' }}>Unversioned Files</span>
                <span className="git-group-count">
                  {(() => {
                    const sel = untrackedFiles.filter((f) => checkedPaths.has(f.path)).length;
                    return sel > 0
                      ? `${sel}/${untrackedFiles.length}`
                      : `${untrackedFiles.length}`;
                  })()}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ fontSize: 10.5, padding: '1px 5px' }}
                onClick={(e) => {
                  e.stopPropagation();
                  const allSelected = untrackedFiles.every((f) => checkedPaths.has(f.path));
                  if (!allSelected) setUntrackedOpen(true);
                  setCheckedPaths((prev) => {
                    const next = new Set(prev);
                    untrackedFiles.forEach((f) => (allSelected ? next.delete(f.path) : next.add(f.path)));
                    return next;
                  });
                }}
              >
                {untrackedFiles.every((f) => checkedPaths.has(f.path)) ? 'Uncheck' : 'Include All'}
              </button>
            </div>
            {untrackedOpen && untrackedFiles.map(renderFileRow)}
          </div>
        )}

        {status.files.length === 0 && !inProg && (
          <div style={{ padding: '24px 14px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7, textAlign: 'center' }}>
            <span className="pill pill-green" style={{ padding: '3px 9px' }}>
              <Check size={12} /> Working Tree Clean
            </span>
            <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
              No local changes on <code className="mono">{status.branch}</code>.
            </span>
          </div>
        )}
      </div>

      {/* Authentic IntelliJ + DongBoot / JD DevHelper / JoyCode Bottom Commit Composer */}
      <div style={{ padding: 9, borderTop: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 7, position: 'relative' }}>
        <div className="git-dongboot-bar" data-testid="git-dongboot-toolbar">
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer', flexShrink: 0 }}>
            <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} style={{ accentColor: 'var(--accent)' }} />
            Amend
          </label>
          <button
            type="button"
            className="git-dongboot-summary-btn"
            data-testid="git-ai-commit-btn"
            disabled={busy}
            onClick={handleAICommitMsg}
            title="DongBoot: 基于当前勾选的变更自动生成提交说明"
          >
            {busy && aiAction === 'summary' ? '总结中...' : 'AI总结'}
          </button>
          <button
            type="button"
            className="git-dongboot-scan-btn"
            data-testid="git-dongboot-scan-btn"
            disabled={busy}
            onClick={() => handleAIReview('dongboot-scan')}
            title="DongBoot: 基于当前勾选的变更执行 AI 代码缺陷与安全扫描"
          >
            {busy && aiAction === 'scan' ? '扫描中...' : 'AI扫描'}
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2, marginLeft: 'auto', flexShrink: 0 }}>
            <button
              type="button"
              className="git-dongboot-icon-btn"
              data-testid="git-commit-history-btn"
              title="历史提交说明 (Commit Message History)"
              onClick={toggleHistoryPopover}
            >
              <Clock size={13} />
            </button>
            <button
              type="button"
              className="git-dongboot-icon-btn"
              data-testid="git-commit-style-btn"
              title="DongBoot / DevHelper / JoyCode 提交规范模板设置"
              style={{ padding: '0 5px', gap: 3, fontSize: 10.5 }}
              onClick={() => {
                setShowHistoryPopover(false);
                setShowStylePopover((v) => !v);
              }}
            >
              <Edit3 size={11} color="var(--cyan)" />
              <span>
                {commitStyle === 'dongboot-zh' ? '模板'
                  : commitStyle === 'devhelper-zh' ? 'DevHelper'
                    : commitStyle === 'joycode-detailed' ? 'JoyCode'
                      : commitStyle === 'single-line-zh' ? '单行' : 'EN'}
              </span>
            </button>
          </div>
        </div>

        {showHistoryPopover && (
          <div
            data-testid="git-commit-history-popover"
            style={{
              padding: 8,
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-panel)',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              fontSize: 11.5,
              maxHeight: 190,
              overflowY: 'auto',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Clock size={12} color="var(--cyan)" /> 历史提交说明
              </span>
              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={() => setShowHistoryPopover(false)}>
                <X size={11} />
              </button>
            </div>
            {historyLoading ? (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '6px 2px' }}>正在加载最近提交...</div>
            ) : recentHistory.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '6px 2px' }}>暂无历史提交记录</div>
            ) : (
              recentHistory.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  data-testid="git-commit-history-item"
                  className="tree-row"
                  style={{
                    width: '100%',
                    border: 'none',
                    background: 'transparent',
                    textAlign: 'left',
                    padding: '4px 6px',
                    borderRadius: 5,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                  title={item.subject}
                  onClick={() => {
                    setMessage(item.subject);
                    setShowHistoryPopover(false);
                  }}
                >
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)', fontSize: 11 }}>
                    {item.subject}
                  </span>
                  {item.meta && (
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}>
                      {item.meta}
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        )}

        {showStylePopover && (
          <div
            data-testid="git-devhelper-popover"
            style={{
              padding: 10,
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-panel)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              fontSize: 11.5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Sparkles size={12} color="var(--accent-text)" /> DongBoot / DevHelper / JoyCode 兼容
              </span>
              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={() => setShowStylePopover(false)}>
                <X size={11} />
              </button>
            </div>

            <div
              data-testid="git-commit-bridge-status"
              style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.4, background: 'var(--bg-editor)', padding: '4px 7px', borderRadius: 5, border: '1px solid var(--border)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {commitBridge?.dongBootDetected || commitBridge?.devHelperDetected || commitBridge?.joyCodeDetected
                ? `已接入 ${[commitBridge.dongBootDetected ? 'DongBoot' : '', commitBridge.devHelperDetected ? 'JD DevHelper' : '', commitBridge.joyCodeDetected ? 'JoyCode' : ''].filter(Boolean).join(' / ')}`
                : 'DongBoot / DevHelper / JoyCode 提交规范已就绪'}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
              {([
                { id: 'dongboot-zh', label: 'DongBoot AI总结', full: true },
                { id: 'devhelper-zh', label: 'DevHelper 中文', full: false },
                { id: 'joycode-detailed', label: 'JoyCode 详述', full: false },
                { id: 'single-line-zh', label: '单行中文', full: false },
                { id: 'conventional-en', label: 'Conventional EN', full: false },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`git-style-opt-${opt.id}`}
                  className={`btn btn-sm ${commitStyle === opt.id ? 'btn-primary' : ''}`}
                  style={{ fontSize: 11, justifyContent: 'center', ...(opt.full ? { gridColumn: '1 / -1' } : {}) }}
                  onClick={() => persistCommitPrefs({ style: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 4 }}>快速插入提交类型 (Commit Type)</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                {['feat', 'fix', 'refactor', 'perf', 'docs', 'test', 'chore', 'style'].map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    data-testid={`git-type-chip-${tp}`}
                    className="btn btn-sm mono"
                    style={{ fontSize: 10.5, padding: '1px 6px' }}
                    onClick={() => applyCommitTypeChip(tp)}
                  >
                    {tp}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer', flexShrink: 0 }}>
                <input
                  type="checkbox"
                  checked={autoTicket}
                  onChange={(e) => persistCommitPrefs({ autoTicket: e.target.checked })}
                  style={{ accentColor: 'var(--accent)' }}
                />
                自动提取分支单号
              </label>
              <input
                className="input mono"
                style={{ flex: 1, fontSize: 11, padding: '2px 6px' }}
                placeholder="单号前缀 如 JD-1024"
                value={ticketPrefix}
                onChange={(e) => setTicketPrefix(e.target.value)}
                onBlur={() => persistCommitPrefs({ ticketPrefix })}
              />
            </div>

            <textarea
              className="textarea"
              rows={2}
              style={{ fontSize: 11 }}
              placeholder="自定义 DongBoot / DevHelper Prompt（选填，例如：用简洁中文列出核心改动和影响范围）"
              value={customCommitPrompt}
              onChange={(e) => setCustomCommitPrompt(e.target.value)}
              onBlur={() => persistCommitPrefs({ customPrompt: customCommitPrompt })}
            />
          </div>
        )}

        <textarea
          className="textarea"
          data-testid="git-commit-textarea"
          rows={3}
          placeholder="Commit message (⌘Enter to commit)..."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              handleCommit(false);
            }
          }}
        />

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button
            className="btn btn-primary"
            data-testid="git-commit-submit-btn"
            disabled={busy || !message.trim() || (!amend && !inProg && checkedPaths.size === 0)}
            onClick={() => handleCommit(false)}
          >
            <Check size={13} /> Commit ({checkedPaths.size})
          </button>
          <button
            className="btn"
            data-testid="git-commit-push-btn"
            disabled={busy || !message.trim() || (!amend && !inProg && checkedPaths.size === 0)}
            onClick={() => handleCommit(true)}
          >
            <Upload size={12} /> Commit &amp; Push
          </button>
        </div>

        {notice && (
          <div
            data-testid="git-commit-notice"
            style={{ fontSize: 11, color: notice.startsWith('Error') || notice.startsWith('AI error') ? 'var(--red)' : 'var(--green-bright)', wordBreak: 'break-word' }}
          >
            {notice}
          </div>
        )}
      </div>

      {/* Partial Hunk Staging Modal */}
      {hunkModal && (
        <div className="modal-backdrop" onClick={() => setHunkModal(null)}>
          <div className="modal-box" style={{ width: '760px' }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span>Partial Hunk Staging — {hunkModal.path}</span>
              <button className="btn btn-sm" onClick={() => setHunkModal(null)}>Close</button>
            </div>
            <div className="panel-body" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {hunkModal.hunks.length === 0 ? (
                <div style={{ color: 'var(--text-secondary)' }}>No diff hunks available (untracked or binary file).</div>
              ) : hunkModal.hunks.map((h, idx) => (
                <div key={idx} style={{ border: '1px solid var(--border-strong)', borderRadius: 7, overflow: 'hidden' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '5px 10px', background: 'var(--bg-panel-alt)' }}>
                    <code className="mono" style={{ fontSize: 11, color: 'var(--cyan)' }}>{h.header}</code>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={async () => {
                        await onBeforeGitReadOrMutate?.([hunkModal.path]);
                        await api('/api/git/apply-hunk', {
                          method: 'POST',
                          body: JSON.stringify({ path: hunkModal.path, patch: h.patch, reverse: hunkModal.staged }),
                        });
                        onRefresh();
                        setHunkModal(null);
                      }}
                    >
                      {hunkModal.staged ? 'Unstage Hunk' : 'Stage Hunk'}
                    </button>
                  </div>
                  <pre className="mono" style={{ padding: 9, fontSize: 11.5, overflowX: 'auto', margin: 0, background: 'var(--bg-editor)' }}>
                    {h.lines.map((l: string, i: number) => (
                      <div key={i} style={{
                        background: l.startsWith('+') ? 'rgba(95,173,101,0.2)' : l.startsWith('-') ? 'rgba(229,83,96,0.2)' : undefined,
                      }}>{l}</div>
                    ))}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* IntelliJ-style Commit File Right-Click Context Menu */}
      {fileCtxMenu && (
        <div
          className="context-menu"
          data-testid="git-file-context-menu"
          style={{ left: fileCtxMenu.x, top: fileCtxMenu.y, minWidth: 210 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            onClick={() => {
              const f = fileCtxMenu.file;
              setFileCtxMenu(null);
              onOpenDiff(f.path, f.staged && !f.unstaged);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ArrowLeftRight size={13} /> 显示差异 (Show Diff)
            </span>
          </div>
          {onShowHistory && (
            <div
              className="ctx-item"
              onClick={() => {
                const f = fileCtxMenu.file;
                setFileCtxMenu(null);
                onShowHistory(f.path);
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <GitCommit size={13} /> 查看历史 (Show History)
              </span>
            </div>
          )}
          {onOpenFile && (
            <div
              className="ctx-item"
              onClick={() => {
                const f = fileCtxMenu.file;
                setFileCtxMenu(null);
                onOpenFile(f.path);
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <FileCode2 size={13} /> 在编辑器中打开 (Jump to Source)
              </span>
            </div>
          )}
          <div className="ctx-sep" />
          <div
            className="ctx-item"
            onClick={() => {
              const f = fileCtxMenu.file;
              setFileCtxMenu(null);
              if (f.staged) {
                runAction(() => api('/api/git/unstage', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }));
              } else {
                runAction(async () => {
                  await onBeforeGitReadOrMutate?.([f.path]);
                  return api('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) });
                });
              }
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              {fileCtxMenu.file.staged ? <Minus size={13} /> : <Plus size={13} />}
              {fileCtxMenu.file.staged ? '取消暂存 (Unstage)' : '暂存更改 (Stage)'}
            </span>
          </div>
          {fileCtxMenu.file.status === 'untracked' && (
            <div
              className="ctx-item"
              onClick={() => {
                const f = fileCtxMenu.file;
                setFileCtxMenu(null);
                runAction(async () => {
                  const res = await api<{ pattern: string; added: boolean }>('/api/git/gitignore', {
                    method: 'POST',
                    body: JSON.stringify({ path: f.path, isDir: false }),
                  });
                  setNotice(res.added ? `已添加到 .gitignore: ${res.pattern}` : `已在 .gitignore 中: ${res.pattern}`);
                });
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <XCircle size={13} /> 添加到 .gitignore
              </span>
            </div>
          )}
          <div
            className="ctx-item"
            onClick={() => {
              const p = fileCtxMenu.file.path;
              setFileCtxMenu(null);
              navigator.clipboard?.writeText(p).catch(() => {});
              setNotice(`已复制路径: ${p}`);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} /> 复制相对路径
            </span>
          </div>
          <div className="ctx-sep" />
          <div
            className="ctx-item danger"
            onClick={async () => {
              const f = fileCtxMenu.file;
              setFileCtxMenu(null);
              const ok = await showConfirm({
                title: f.status === 'untracked' ? '删除未跟踪文件' : f.status === 'added' ? '取消暂存新文件' : '回滚文件改动 · Rollback',
                message: f.status === 'added'
                  ? `确定将新文件 ${f.path} 退回未跟踪状态吗？（不会删除磁盘文件）`
                  : `确定${f.status === 'untracked' ? '删除' : '丢弃'} ${f.path} 吗？`,
                confirmText: f.status === 'untracked' ? '确认删除' : f.status === 'added' ? '取消暂存' : '回滚改动',
                danger: f.status !== 'added',
              });
              if (ok) {
                runAction(
                  () => api('/api/git/discard', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }),
                  undefined,
                  { paths: [f.path], force: true },
                );
              }
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              {fileCtxMenu.file.status === 'untracked' ? <Trash2 size={13} /> : <RotateCcw size={13} />}
              {fileCtxMenu.file.status === 'untracked' ? '删除文件 (Delete)' : fileCtxMenu.file.status === 'added' ? '取消暂存 (Unstage New File)' : '回滚改动 (Rollback)'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
});

interface GitLogPanelProps {
  workspaceRoot: string;
  fileFilter?: string;
  initialSubTab?: 'log' | 'branches' | 'stash' | 'console';
  consoleEntries?: GitConsoleEntry[];
  onClearConsole?: () => void;
  onClearFileFilter?: () => void;
  onRefreshGit: () => void;
  onBeforeGitReadOrMutate?: (paths?: string[]) => Promise<void>;
  onAfterWorkingTreeChanged?: (paths?: string[], forceOverwriteDirty?: boolean) => Promise<void>;
  onOpenCommitFileDiff: (hash: string, relPath: string) => void;
  onOpenStashFileDiff: (ref: string, relPath: string) => void;
  onOpenConflictResolver: (relPath?: string) => void;
  onCompareBranch: (targetBranch: string) => void;
  onAICodeReview: (diff: string, title: string) => void;
}

export const GitLogPanel: React.FC<GitLogPanelProps> = React.memo(({
  workspaceRoot,
  fileFilter,
  initialSubTab,
  consoleEntries = [],
  onClearConsole,
  onClearFileFilter,
  onRefreshGit,
  onBeforeGitReadOrMutate,
  onAfterWorkingTreeChanged,
  onOpenCommitFileDiff,
  onOpenStashFileDiff,
  onOpenConflictResolver,
  onCompareBranch,
  onAICodeReview,
}) => {
  const { showPrompt, showConfirm } = useDialog();
  const [subTab, setSubTab] = useState<'log' | 'branches' | 'stash' | 'console'>(initialSubTab || 'log');
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);
  const [search, setSearch] = useState('');
  const [selectedCommit, setSelectedCommit] = useState<GitCommitInfo | null>(null);
  const [commitFiles, setCommitFiles] = useState<GitCommitFile[]>([]);
  const [branches, setBranches] = useState<any[]>([]);
  const [branchFilter, setBranchFilter] = useState('');
  const [stashes, setStashes] = useState<any[]>([]);
  const [expandedStash, setExpandedStash] = useState<string | null>(null);
  const [stashFilesMap, setStashFilesMap] = useState<Record<string, GitCommitFile[]>>({});
  const [newBranch, setNewBranch] = useState('');
  const [stashMsg, setStashMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [dirtyCheckout, setDirtyCheckout] = useState<{ branch: string; err: string } | null>(null);
  const [commitCtxMenu, setCommitCtxMenu] = useState<{ x: number; y: number; commit: GitCommitInfo } | null>(null);
  const [commitFileCtxMenu, setCommitFileCtxMenu] = useState<{ x: number; y: number; hash: string; file: GitCommitFile } | null>(null);
  const [resetModalCommit, setResetModalCommit] = useState<GitCommitInfo | null>(null);
  const [resetMode, setResetMode] = useState<'soft' | 'mixed' | 'hard'>('mixed');

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    const onGlobalClose = (ev: Event) => {
      const src = (ev as CustomEvent)?.detail?.source;
      if (src !== 'git-log') {
        setCommitCtxMenu(null);
        setCommitFileCtxMenu(null);
      }
    };
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => window.removeEventListener('mb:close-menus', onGlobalClose);
  }, []);

  useEffect(() => {
    if (!commitCtxMenu && !commitFileCtxMenu) return;
    window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'git-log' } }));
    const close = () => {
      setCommitCtxMenu(null);
      setCommitFileCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [commitCtxMenu, commitFileCtxMenu]);

  const loadAll = async () => {
    if (!workspaceRoot) return;
    try {
      const [c, b, st] = await Promise.all([
        api<GitCommitInfo[]>(`/api/git/log?limit=150&search=${encodeURIComponent(search)}&file=${encodeURIComponent(fileFilter || '')}`),
        api<any[]>('/api/git/branches'),
        api<any[]>('/api/git/stash'),
      ]);
      setCommits(c || []);
      setBranches(b || []);
      setStashes(st || []);
    } catch {
      setCommits([]);
    }
  };

  useEffect(() => {
    loadAll();
  }, [workspaceRoot, fileFilter]);

  const selectCommit = async (c: GitCommitInfo) => {
    setSelectedCommit(c);
    try {
      const files = await api<GitCommitFile[]>(`/api/git/commit-files?hash=${c.hash}`);
      setCommitFiles(files || []);
    } catch {
      setCommitFiles([]);
    }
  };

  const handleSmartCheckout = async (branch: string, create = false, smartStash = false, force = false, startPoint = '') => {
    setDirtyCheckout(null);
    setStatusMsg('');
    try {
      await onBeforeGitReadOrMutate?.();
      const res = await api<GitCheckoutResult>('/api/git/smart-checkout', {
        method: 'POST',
        body: JSON.stringify({ branch, create, startPoint, smartStash, force }),
      });
      await onAfterWorkingTreeChanged?.(undefined, force);
      loadAll();
      onRefreshGit();
      if (res.ok) {
        setStatusMsg(res.output || `已切换到 ${branch}`);
        if (res.popConflict) {
          onOpenConflictResolver();
        }
      } else if (res.dirtyTree) {
        setDirtyCheckout({ branch, err: res.errorMessage || '本地有未提交的修改会与目标分支冲突' });
      } else {
        setStatusMsg(`切换失败: ${res.errorMessage || res.output}`);
      }
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    }
  };

  const handleSmartBranchOp = async (op: string, target: string, newName = '', label?: string) => {
    setStatusMsg('');
    const mutatesTree = op === 'merge' || op === 'merge-no-ff' || op === 'rebase' || op === 'cherry-pick' || op === 'revert' || op.startsWith('reset-');
    try {
      if (mutatesTree) {
        await onBeforeGitReadOrMutate?.();
      }
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op, target, newName }),
      });
      if (mutatesTree) {
        await onAfterWorkingTreeChanged?.(undefined, op === 'reset-hard');
      }
      loadAll();
      onRefreshGit();
      if (res.ok) {
        setStatusMsg(res.output || `${label || op} 成功`);
      } else if (res.hasConflicts) {
        setStatusMsg(`${label || op} 产生冲突 (${res.conflictList?.length || 1} 个文件)，已自动打开三路冲突解决器。`);
        onOpenConflictResolver(res.conflictList?.[0]);
      } else {
        setStatusMsg(`${label || op} 失败: ${res.errorMessage || res.output}`);
      }
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    }
  };

  const handleCreateBranchFromCommit = async (c: GitCommitInfo) => {
    const bname = await showPrompt({
      title: '从提交创建新分支 · New Branch from Commit',
      message: `基于提交 ${c.shortHash} (${c.subject}) 创建并检出新分支：`,
      defaultValue: `fix/${c.shortHash}`,
      confirmText: '创建并切换',
    });
    if (bname && bname.trim()) {
      await handleSmartCheckout(bname.trim(), true, false, false, c.hash);
    }
  };

  const toggleStashExpand = async (ref: string) => {
    if (expandedStash === ref) {
      setExpandedStash(null);
      return;
    }
    setExpandedStash(ref);
    try {
      const files = await api<GitCommitFile[]>(`/api/git/stash-files?ref=${encodeURIComponent(ref)}`);
      setStashFilesMap((prev) => ({ ...prev, [ref]: files || [] }));
    } catch {
      setStashFilesMap((prev) => ({ ...prev, [ref]: [] }));
    }
  };

  const filteredBranches = branches.filter((b) =>
    !branchFilter.trim() || b.name.toLowerCase().includes(branchFilter.trim().toLowerCase()),
  );

  // Authentic JetBrains VCS branch lane colors (Cobalt, Emerald, Amber, Cyan, Coral)
  const laneColors = ['#4b85f7', '#5fad65', '#d98c4a', '#4db0c0', '#e55360'];

  const initials = (name: string) =>
    name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '5px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="segmented">
            <button className={`seg-btn ${subTab === 'log' ? 'active' : ''}`} onClick={() => setSubTab('log')}><GitCommit size={12} /> Log Graph</button>
            <button className={`seg-btn ${subTab === 'branches' ? 'active' : ''}`} onClick={() => setSubTab('branches')}><GitBranch size={12} /> Branches ({branches.length})</button>
            <button className={`seg-btn ${subTab === 'stash' ? 'active' : ''}`} onClick={() => setSubTab('stash')}><Archive size={12} /> Stashes ({stashes.length})</button>
            <button
              className={`seg-btn ${subTab === 'console' ? 'active' : ''}`}
              data-testid="git-log-tab-console"
              onClick={() => setSubTab('console')}
            >
              <Terminal size={12} /> Console{consoleEntries.length > 0 ? ` (${consoleEntries.length})` : ''}
            </button>
          </div>
          {fileFilter && (
            <span className="pill pill-blue" style={{ gap: 5 }}>
              History: {fileFilter}
              <X size={11} style={{ cursor: 'pointer' }} onClick={onClearFileFilter} />
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {subTab === 'log' && (
            <div style={{ display: 'flex', gap: 4 }}>
              <input className="input" style={{ width: 210, padding: '3px 8px' }} placeholder="Search commits or messages..." value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && loadAll()} />
              <button className="btn btn-sm" onClick={loadAll}><Search size={12} /></button>
            </div>
          )}
          <button className="btn btn-ghost btn-sm" onClick={loadAll}><RefreshCw size={12} /></button>
        </div>
      </div>

      {statusMsg && (
        <div style={{
          padding: '5px 10px',
          fontSize: 11.5,
          background: statusMsg.includes('失败') || statusMsg.includes('Error') ? 'rgba(229,83,96,0.14)' : 'var(--green-soft)',
          color: statusMsg.includes('失败') || statusMsg.includes('Error') ? 'var(--red)' : 'var(--green-bright)',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <span>{statusMsg}</span>
          <X size={12} style={{ cursor: 'pointer' }} onClick={() => setStatusMsg('')} />
        </div>
      )}

      {subTab === 'log' && (
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1.65fr 1fr', minHeight: 0 }}>
          <div style={{ overflow: 'auto', borderRight: '1px solid var(--border)', padding: '3px 0' }}>
            {commits.map((c, idx) => {
              const isMerge = (c.parents?.length || 0) > 1;
              const lane = isMerge ? 1 : 0;
              const color = laneColors[(idx === 0 ? 0 : lane) % laneColors.length];
              return (
                <div
                  key={c.hash}
                  data-testid="git-log-commit-row"
                  data-commit-hash={c.hash}
                  className={`tree-row ${selectedCommit?.hash === c.hash ? 'selected' : ''}`}
                  style={{ padding: '0 8px', height: 27, gap: 8 }}
                  onClick={() => selectCommit(c)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    selectCommit(c);
                    const menuW = 225;
                    const menuH = 220;
                    setCommitCtxMenu({
                      x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
                      y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
                      commit: c,
                    });
                  }}
                >
                  <svg width="28" height="27" style={{ flexShrink: 0 }}>
                    <line x1={10} y1={idx === 0 ? 13.5 : 0} x2={10} y2={idx === commits.length - 1 ? 13.5 : 27} stroke="#4b85f7" strokeWidth="1.8" opacity="0.65" />
                    {isMerge && <path d="M 10 13 C 18 13, 22 18, 22 27" fill="none" stroke="#5ec26e" strokeWidth="1.8" />}
                    {idx === 0 && <circle cx={10 + lane * 10} cy="13.5" r="7.5" fill={color} opacity="0.22" />}
                    <circle cx={10 + lane * 10} cy="13.5" r={idx === 0 ? '4.5' : '3.8'} fill={color} stroke="var(--bg-panel)" strokeWidth="1.6" />
                  </svg>
                  <span className="mono" style={{ fontSize: 11, color: selectedCommit?.hash === c.hash ? 'var(--accent-text)' : 'var(--cyan)', width: 60, flexShrink: 0 }}>{c.shortHash}</span>
                  {c.refs?.slice(0, 2).map((r) => (
                    <span key={r} className={`pill ${r.includes('HEAD') ? 'pill-green' : 'pill-blue'}`} style={{ fontSize: 10 }}>{r}</span>
                  ))}
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: idx === 0 ? 600 : 400 }}>{c.subject}</span>
                  <span style={{
                    width: 18, height: 18, borderRadius: '50%', background: 'var(--bg-badge)',
                    fontSize: 9, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  }}>{initials(c.author)}</span>
                  <span style={{ color: 'var(--text-secondary)', fontSize: 11, flexShrink: 0 }}>{c.author}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11, width: 86, textAlign: 'right', flexShrink: 0 }}>{c.relDate}</span>
                </div>
              );
            })}
            {commits.length === 0 && <div style={{ padding: 14, color: 'var(--text-muted)' }}>No commits found.</div>}
          </div>
          <div style={{ overflow: 'auto', padding: 10 }}>
            {selectedCommit ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{selectedCommit.subject}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                      <code className="mono">{selectedCommit.hash.slice(0, 12)}</code> · {selectedCommit.author} · {selectedCommit.relDate}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <button className="btn btn-sm" title="Copy Full Commit Hash" onClick={() => { navigator.clipboard.writeText(selectedCommit.hash); setStatusMsg(`Copied ${selectedCommit.shortHash}`); }}>
                      Copy SHA
                    </button>
                    <button className="btn btn-sm" data-testid="git-log-cherrypick-btn" title="Cherry-Pick Commit onto Current Branch" onClick={() => handleSmartBranchOp('cherry-pick', selectedCommit.hash, '', `Cherry-Pick ${selectedCommit.shortHash}`)}>
                      Cherry-Pick
                    </button>
                    <button
                      className="btn btn-sm"
                      data-testid="git-log-revert-btn"
                      title="Revert Commit (creates a new inverse commit)"
                      onClick={async () => {
                        const ok = await showConfirm({
                          title: '回滚提交 · Revert Commit',
                          message: `确定创建反向提交以撤销 ${selectedCommit.shortHash} (${selectedCommit.subject}) 的改动吗？`,
                          confirmText: '执行 Revert',
                        });
                        if (ok) {
                          handleSmartBranchOp('revert', selectedCommit.hash, '', `Revert ${selectedCommit.shortHash}`);
                        }
                      }}
                    >
                      Revert
                    </button>
                    <button
                      className="btn btn-sm"
                      data-testid="git-log-reset-btn"
                      title="Reset Current Branch to Here (Soft / Mixed / Hard)"
                      onClick={() => { setResetMode('mixed'); setResetModalCommit(selectedCommit); }}
                    >
                      Reset...
                    </button>
                    <button className="btn btn-sm" title="New Branch from Commit" onClick={() => handleCreateBranchFromCommit(selectedCommit)}>
                      <GitBranch size={11} /> 建分支
                    </button>
                    <button className="btn btn-sm" onClick={async () => {
                      const diffs = await Promise.all(commitFiles.slice(0, 8).map((f) => api<any>(`/api/git/commit-diff?hash=${selectedCommit.hash}&path=${encodeURIComponent(f.path)}`)));
                      onAICodeReview(diffs.map((d) => d.unified).join('\n'), `Commit ${selectedCommit.shortHash}: ${selectedCommit.subject}`);
                    }}>
                      <Sparkles size={12} color="var(--accent-text)" /> AI Review
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>
                  Changed Files ({commitFiles.length}) — click to view Diff
                </div>
                {commitFiles.map((f) => (
                  <div
                    key={f.path}
                    className="tree-row"
                    style={{ paddingLeft: 6 }}
                    onClick={() => onOpenCommitFileDiff(selectedCommit.hash, f.path)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCommitCtxMenu(null);
                      setCommitFileCtxMenu({
                        x: Math.max(8, Math.min(e.clientX, window.innerWidth - 210)),
                        y: Math.max(8, Math.min(e.clientY, window.innerHeight - 150)),
                        hash: selectedCommit.hash,
                        file: f,
                      });
                    }}
                  >
                    <span className={`pill ${f.status.startsWith('A') ? 'pill-green' : f.status.startsWith('D') ? 'pill-red' : 'pill-blue'}`} style={{ width: 20, justifyContent: 'center' }}>{f.status[0]}</span>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.path}</span>
                    <span className="mono" style={{ color: 'var(--green-bright)', fontSize: 11 }}>+{f.adds}</span>
                    <span className="mono" style={{ color: 'var(--red)', fontSize: 11 }}>-{f.dels}</span>
                  </div>
                ))}
              </>
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Select any commit row to inspect changed files, revert, reset, or view side-by-side diffs.</div>
            )}
          </div>
        </div>
      )}

      {subTab === 'branches' && (
        <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="input"
              style={{ width: 230 }}
              placeholder="New branch name (e.g. feat/auth)..."
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newBranch.trim()) {
                  handleSmartCheckout(newBranch.trim(), true);
                  setNewBranch('');
                }
              }}
            />
            <button className="btn btn-primary btn-sm" disabled={!newBranch.trim()} onClick={() => {
              handleSmartCheckout(newBranch.trim(), true);
              setNewBranch('');
            }}>
              Create &amp; Checkout
            </button>
            <div style={{ flex: 1 }} />
            <input
              className="input"
              style={{ width: 210 }}
              placeholder="Filter branches..."
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
            />
          </div>

          {/* Humanized Smart Checkout Recovery Banner when local changes block branch switch */}
          {dirtyCheckout && (
            <div style={{
              marginBottom: 10,
              padding: '9px 12px',
              borderRadius: 8,
              border: '1px solid rgba(217,140,74,0.55)',
              background: 'rgba(217,140,74,0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--orange)', display: 'flex', alignItems: 'center', gap: 5 }}>
                  <AlertTriangle size={13} /> 切换到 <code className="mono">{dirtyCheckout.branch}</code> 时本地未提交改动会产生覆盖
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                  推荐使用 IntelliJ Smart Checkout：自动暂存本地改动 → 切换分支 → 自动恢复改动
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn btn-primary btn-sm" onClick={() => handleSmartCheckout(dirtyCheckout.branch, false, true, false)}>
                  Smart Checkout (自动暂存并恢复)
                </button>
                <button className="btn btn-danger btn-sm" onClick={async () => {
                  const ok = await showConfirm({
                    title: '强制切换分支 · Force Checkout',
                    message: `强制切换将丢弃与 ${dirtyCheckout.branch} 冲突的本地改动，确定继续吗？`,
                    confirmText: '强制切换',
                    danger: true,
                  });
                  if (ok) {
                    handleSmartCheckout(dirtyCheckout.branch, false, false, true);
                  }
                }}>
                  Force Checkout
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => setDirtyCheckout(null)}><X size={12} /></button>
              </div>
            </div>
          )}

          {filteredBranches.map((b) => (
            <div key={b.fullName} className="tree-row" style={{ padding: '0 8px', height: 31, gap: 6 }}>
              <GitBranch size={13} color={b.current ? 'var(--green-bright)' : b.remote ? 'var(--cyan)' : 'var(--text-secondary)'} />
              <span style={{ fontWeight: b.current ? 700 : 500, minWidth: 165 }}>{b.name}</span>
              {b.current && <span className="pill pill-green">Current</span>}
              {b.remote && <span className="pill pill-blue">Remote</span>}
              <span className="mono" style={{ fontSize: 11, color: 'var(--cyan)', width: 62 }}>{b.hash}</span>
              <span style={{ flex: 1, color: 'var(--text-secondary)', fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.subject}</span>
              {!b.current && (
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  <button className="btn btn-sm" title={`Compare ${b.name} with current branch`} onClick={() => onCompareBranch(b.name)}>
                    <ArrowLeftRight size={11} /> Compare
                  </button>
                  <button className="btn btn-sm" onClick={() => handleSmartCheckout(b.name, false)}>
                    Checkout
                  </button>
                  <button className="btn btn-sm" onClick={() => handleSmartBranchOp('merge', b.name, '', `Merge ${b.name}`)}>
                    <GitMerge size={11} /> Merge
                  </button>
                  <button className="btn btn-sm" onClick={() => handleSmartBranchOp('rebase', b.name, '', `Rebase onto ${b.name}`)}>
                    Rebase
                  </button>
                  {!b.remote && (
                    <>
                      <button
                        className="btn btn-ghost btn-sm"
                        title="Rename Branch"
                        onClick={async () => {
                          const nextName = await showPrompt({
                            title: '重命名分支 · Rename Branch',
                            message: `重命名本地分支 "${b.name}" 为：`,
                            defaultValue: b.name,
                            confirmText: '重命名',
                          });
                          if (nextName && nextName.trim() && nextName.trim() !== b.name) {
                            handleSmartBranchOp('rename', b.name, nextName.trim(), `Rename ${b.name}`);
                          }
                        }}
                      >
                        <Edit3 size={11} />
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        title="Delete Branch"
                        onClick={async () => {
                          const ok = await showConfirm({
                            title: '删除本地分支 · Delete Branch',
                            message: `确定删除本地分支 "${b.name}" 吗？`,
                            confirmText: '删除分支',
                            danger: true,
                          });
                          if (ok) {
                            handleSmartBranchOp('delete', b.name, '', `Delete ${b.name}`);
                          }
                        }}
                      >
                        <Trash2 size={11} color="var(--red)" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {subTab === 'stash' && (
        <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="Stash 备注（自动包含未跟踪文件 git stash push -u）..."
              value={stashMsg}
              onChange={(e) => setStashMsg(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key === 'Enter') {
                  try {
                    await onBeforeGitReadOrMutate?.();
                    const r = await api<any>('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'save', message: stashMsg }) });
                    await onAfterWorkingTreeChanged?.(undefined, true);
                    setStatusMsg(r.output || 'Changes stashed');
                    setStashMsg('');
                    loadAll();
                    onRefreshGit();
                  } catch (err: any) { setStatusMsg(`Stash 失败: ${err.message}`); }
                }
              }}
            />
            <button className="btn btn-primary btn-sm" onClick={async () => {
              try {
                await onBeforeGitReadOrMutate?.();
                const r = await api<any>('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'save', message: stashMsg }) });
                await onAfterWorkingTreeChanged?.(undefined, true);
                setStatusMsg(r.output || 'Changes stashed');
                setStashMsg('');
                loadAll();
                onRefreshGit();
              } catch (err: any) { setStatusMsg(`Stash 失败: ${err.message}`); }
            }}>
              Stash Changes
            </button>
          </div>
          {stashes.map((s) => {
            const expanded = expandedStash === s.ref;
            const sFiles = stashFilesMap[s.ref] || [];
            return (
              <div key={s.ref} style={{ border: '1px solid var(--border)', borderRadius: 7, marginBottom: 7, overflow: 'hidden', background: 'var(--bg-panel-alt)' }}>
                <div
                  className="tree-row"
                  style={{ padding: '0 8px', height: 32, gap: 6 }}
                  onClick={() => toggleStashExpand(s.ref)}
                >
                  {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span className="pill pill-orange">{s.ref}</span>
                  <span style={{ flex: 1, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.message}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{s.date}</span>
                  <div style={{ display: 'flex', gap: 4 }} onClick={(e) => e.stopPropagation()}>
                    <button className="btn btn-sm" title="Apply without removing stash" onClick={async () => {
                      try {
                        await onBeforeGitReadOrMutate?.();
                        await api('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'apply', ref: s.ref }) });
                        await onAfterWorkingTreeChanged?.();
                        setStatusMsg(`已应用 ${s.ref}`);
                        loadAll(); onRefreshGit();
                      } catch (err: any) {
                        await onAfterWorkingTreeChanged?.();
                        setStatusMsg(`Apply 出现冲突或错误: ${err.message}`);
                        onRefreshGit();
                        if (err.message?.toLowerCase().includes('conflict')) onOpenConflictResolver();
                      }
                    }}>Apply</button>
                    <button className="btn btn-primary btn-sm" title="Apply and remove stash" onClick={async () => {
                      try {
                        await onBeforeGitReadOrMutate?.();
                        await api('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'pop', ref: s.ref }) });
                        await onAfterWorkingTreeChanged?.();
                        setStatusMsg(`已弹出 ${s.ref}`);
                        loadAll(); onRefreshGit();
                      } catch (err: any) {
                        await onAfterWorkingTreeChanged?.();
                        setStatusMsg(`Pop 出现冲突或错误: ${err.message}`);
                        onRefreshGit();
                        if (err.message?.toLowerCase().includes('conflict')) onOpenConflictResolver();
                      }
                    }}>Pop</button>
                    <button className="btn btn-sm" title="Create a new branch from this stash (git stash branch)" onClick={async () => {
                      const bname = await showPrompt({
                        title: '从 Stash 创建新分支',
                        message: `输入基于 ${s.ref} 创建并检出的新分支名：`,
                        defaultValue: `stash/${s.ref.replace(/[^\w]/g, '')}`,
                        confirmText: '创建分支',
                      });
                      if (!bname || !bname.trim()) return;
                      try {
                        await onBeforeGitReadOrMutate?.();
                        const r = await api<any>('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'branch', ref: s.ref, message: bname.trim() }) });
                        await onAfterWorkingTreeChanged?.();
                        setStatusMsg(r.output || `已基于 ${s.ref} 创建分支 ${bname.trim()}`);
                        loadAll(); onRefreshGit();
                      } catch (err: any) { setStatusMsg(`创建分支失败: ${err.message}`); }
                    }}>
                      <GitBranch size={11} /> 建分支
                    </button>
                    <button className="btn btn-danger btn-sm" onClick={async () => {
                      const ok = await showConfirm({
                        title: '删除暂存记录 · Drop Stash',
                        message: `确定永久删除暂存记录 ${s.ref} (${s.message}) 吗？`,
                        confirmText: '删除暂存',
                        danger: true,
                      });
                      if (!ok) return;
                      await api('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'drop', ref: s.ref }) });
                      setStatusMsg(`已删除 ${s.ref}`);
                      loadAll();
                    }}>Drop</button>
                  </div>
                </div>
                {expanded && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: '6px 10px 8px 26px', background: 'var(--bg-editor)' }}>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>
                      暂存变更文件 ({sFiles.length}) — 点击任意文件可在应用前预览双栏 Diff
                    </div>
                    {sFiles.map((f) => (
                      <div
                        key={f.path}
                        className="tree-row"
                        style={{ paddingLeft: 6, height: 25 }}
                        onClick={() => onOpenStashFileDiff(s.ref, f.path)}
                      >
                        <span className={`pill ${f.status.startsWith('A') ? 'pill-green' : f.status.startsWith('D') ? 'pill-red' : 'pill-blue'}`} style={{ width: 18, justifyContent: 'center' }}>{f.status[0]}</span>
                        <span style={{ flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.path}</span>
                        <span className="mono" style={{ color: 'var(--green-bright)', fontSize: 10.5 }}>+{f.adds}</span>
                        <span className="mono" style={{ color: 'var(--red)', fontSize: 10.5 }}>-{f.dels}</span>
                      </div>
                    ))}
                    {sFiles.length === 0 && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>未读取到文件差异。</div>}
                  </div>
                )}
              </div>
            );
          })}
          {stashes.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>No stashes saved.</div>}
        </div>
      )}

      {subTab === 'console' && (
        <div
          data-testid="git-console-view"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            background: 'var(--bg-editor)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 10px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--bg-panel-alt)',
              fontSize: 11,
              color: 'var(--text-secondary)',
            }}
          >
            <span>Git Command Console（对齐 IntelliJ IDEA：详细命令行输出自动记录于此）</span>
            {consoleEntries.length > 0 && onClearConsole && (
              <button className="btn btn-ghost btn-sm" style={{ fontSize: 11, height: 22 }} onClick={onClearConsole}>
                <Trash2 size={11} /> 清空日志
              </button>
            )}
          </div>
          <div
            className="mono"
            style={{
              flex: 1,
              overflow: 'auto',
              padding: '8px 12px',
              fontSize: 11.5,
              lineHeight: 1.55,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            {consoleEntries.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-ui)', fontSize: 12 }}>
                暂无 Git 命令执行记录。执行 Pull / Fetch / Push / Merge / Rebase 后，命令与完整输出会按时间记录在此。
              </div>
            ) : (
              consoleEntries.map((entry) => (
                <div
                  key={entry.id}
                  data-testid="git-console-entry"
                  style={{
                    borderLeft: `2px solid ${entry.ok ? 'var(--accent)' : 'var(--red)'}`,
                    paddingLeft: 9,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--text-muted)' }}>{entry.time}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>[{entry.repoName}]</span>
                    <span style={{ color: entry.ok ? 'var(--cyan)' : 'var(--red)', fontWeight: 600 }}>
                      {entry.command}
                    </span>
                  </div>
                  {entry.output && (
                    <pre
                      style={{
                        margin: '4px 0 0',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        color: entry.ok ? 'var(--text-secondary)' : 'var(--red)',
                        fontFamily: 'inherit',
                        fontSize: 11,
                        lineHeight: 1.45,
                      }}
                    >
                      {entry.output}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* IntelliJ Git Log Changed File Right-Click Context Menu */}
      {commitFileCtxMenu && (
        <div
          className="context-menu"
          data-testid="git-log-file-context-menu"
          style={{ left: commitFileCtxMenu.x, top: commitFileCtxMenu.y, minWidth: 205 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            onClick={() => {
              const m = commitFileCtxMenu;
              setCommitFileCtxMenu(null);
              onOpenCommitFileDiff(m.hash, m.file.path);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ArrowLeftRight size={13} /> 显示此提交差异 (Show Diff)
            </span>
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              navigator.clipboard?.writeText(commitFileCtxMenu.file.path).catch(() => {});
              setStatusMsg(`已复制路径: ${commitFileCtxMenu.file.path}`);
              setCommitFileCtxMenu(null);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} /> 复制相对路径 (Copy Path)
            </span>
          </div>
        </div>
      )}

      {/* IntelliJ Git Log Right-Click Commit Context Menu */}
      {commitCtxMenu && (
        <div
          className="context-menu"
          data-testid="git-log-context-menu"
          style={{ left: commitCtxMenu.x, top: commitCtxMenu.y, minWidth: 225 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            onClick={() => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              navigator.clipboard?.writeText(c.hash).catch(() => {});
              setStatusMsg(`已复制提交 SHA: ${c.shortHash}`);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><Copy size={13} /> 复制提交哈希 (Copy SHA)</span>
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              navigator.clipboard?.writeText(c.subject).catch(() => {});
              setStatusMsg('已复制提交信息');
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><Copy size={13} /> 复制提交信息 (Copy Message)</span>
          </div>
          <div className="ctx-sep" />
          <div
            className="ctx-item"
            onClick={() => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              handleSmartBranchOp('cherry-pick', c.hash, '', `Cherry-Pick ${c.shortHash}`);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><GitCommit size={13} /> Cherry-Pick 到当前分支</span>
          </div>
          <div
            className="ctx-item"
            onClick={async () => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              const ok = await showConfirm({
                title: '回滚提交 · Revert Commit',
                message: `确定创建反向提交以撤销 ${c.shortHash} (${c.subject}) 吗？`,
                confirmText: '执行 Revert',
              });
              if (ok) {
                handleSmartBranchOp('revert', c.hash, '', `Revert ${c.shortHash}`);
              }
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><RotateCcw size={13} /> 撤销提交 (Revert Commit)</span>
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              handleCreateBranchFromCommit(c);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><GitBranch size={13} /> 从此提交创建分支 (New Branch...)</span>
          </div>
          <div
            className="ctx-item"
            data-testid="git-log-ctx-new-tag"
            onClick={async () => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              const tag = await showPrompt({
                title: `为提交 ${c.shortHash} 创建标签 (New Tag)`,
                placeholder: '例如 v2.1.0',
                confirmText: '创建标签',
              });
              if (tag && tag.trim()) {
                try {
                  await api('/api/git/tags', {
                    method: 'POST',
                    body: JSON.stringify({ op: 'create', name: tag.trim(), ref: c.hash }),
                  });
                  setStatusMsg(`已创建标签 ${tag.trim()} → ${c.shortHash}`);
                  loadAll();
                  onRefreshGit();
                } catch (err: any) {
                  setStatusMsg(`创建标签失败: ${err.message}`);
                }
              }
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><GitCommit size={13} /> 在此提交打标签 (New Tag...)</span>
          </div>
          <div
            className="ctx-item"
            data-testid="git-log-ctx-compare-local"
            onClick={() => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              onCompareBranch(c.hash);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><ArrowLeftRight size={13} /> 与本地对比 (Compare with Local)</span>
          </div>
          <div className="ctx-sep" />
          <div
            className="ctx-item danger"
            onClick={() => {
              const c = commitCtxMenu.commit;
              setCommitCtxMenu(null);
              setResetMode('mixed');
              setResetModalCommit(c);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><RotateCcw size={13} /> 重置当前分支到此提交 (Reset...)</span>
          </div>
        </div>
      )}

      {/* IntelliJ "Reset Current Branch to Here" Modal (Soft / Mixed / Hard) */}
      {resetModalCommit && (
        <div className="modal-backdrop" onClick={() => setResetModalCommit(null)}>
          <div className="modal-box" data-testid="git-reset-modal" style={{ width: 470 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span>Reset Current Branch to Here — {resetModalCommit.shortHash}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setResetModalCommit(null)}><X size={13} /></button>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
              <div style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                目标提交：<code className="mono">{resetModalCommit.shortHash}</code> · {resetModalCommit.subject}
              </div>
              {[
                { id: 'soft' as const, title: 'Soft (--soft)', desc: '仅移动分支指针，保留所有工作区改动和已暂存(Staged)状态。' },
                { id: 'mixed' as const, title: 'Mixed (--mixed · 默认)', desc: '移动分支指针并取消暂存，保留工作区文件改动。' },
                { id: 'hard' as const, title: 'Hard (--hard · 危险)', desc: '彻底丢弃未提交改动并将工作区和暂存区强制同步至该提交。' },
              ].map((opt) => (
                <label
                  key={opt.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 7,
                    border: `1px solid ${resetMode === opt.id ? (opt.id === 'hard' ? 'var(--red)' : 'var(--accent)') : 'var(--border)'}`,
                    background: resetMode === opt.id ? (opt.id === 'hard' ? 'rgba(229,83,96,0.12)' : 'var(--accent-soft)') : 'var(--bg-panel-alt)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="radio"
                    name="mb-git-reset-mode"
                    checked={resetMode === opt.id}
                    onChange={() => setResetMode(opt.id)}
                    style={{ marginTop: 2 }}
                  />
                  <div>
                    <div style={{ fontWeight: 600, color: opt.id === 'hard' ? 'var(--red)' : 'var(--text-primary)' }}>{opt.title}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{opt.desc}</div>
                  </div>
                </label>
              ))}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button className="btn btn-sm" onClick={() => setResetModalCommit(null)}>取消</button>
                <button
                  className={`btn btn-sm ${resetMode === 'hard' ? 'btn-danger' : 'btn-primary'}`}
                  data-testid="git-reset-confirm-btn"
                  onClick={async () => {
                    const target = resetModalCommit;
                    setResetModalCommit(null);
                    await handleSmartBranchOp(`reset-${resetMode}`, target.hash, '', `Reset (${resetMode}) -> ${target.shortHash}`);
                  }}
                >
                  执行 Reset ({resetMode})
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
