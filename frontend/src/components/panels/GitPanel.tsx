import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Archive, ArrowLeftRight, Check, CheckCircle2, ChevronDown,
  ChevronRight, Copy, Download, Edit3, FileCode2, FolderGit2, GitBranch, GitCommit, GitMerge,
  Minus, Plus, RefreshCw, RotateCcw, Search, Sparkles, Trash2, Upload, X, XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  GitCheckoutResult, GitCommitFile, GitCommitInfo, GitFileStatus, GitOpResult, GitStatusReport,
} from '../../types';
import { fmtShortcut } from '../../utils/platform';
import { useDialog } from '../modals/DialogContext';

interface GitCommitPanelProps {
  workspaceRoot: string;
  status: GitStatusReport | null;
  onRefresh: () => void;
  onSelectRepo?: (repoRoot: string) => void;
  onOpenFile?: (relPath: string) => void;
  onOpenDiff: (relPath: string, staged: boolean) => void;
  onOpenConflictResolver: (relPath?: string) => void;
  onCompareBranch: (targetBranch: string) => void;
  onAIGenerateCommit: (diff: string) => Promise<string>;
  onAICodeReview: (diff: string, title: string) => void;
  theme: string;
  fontSize: number;
}

export const GitCommitPanel: React.FC<GitCommitPanelProps> = ({
  workspaceRoot,
  status,
  onRefresh,
  onSelectRepo,
  onOpenFile,
  onOpenDiff,
  onOpenConflictResolver,
  onCompareBranch,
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
  const [notice, setNotice] = useState('');
  const [pushRecovery, setPushRecovery] = useState<'rejected' | 'no-upstream' | null>(null);
  const [fileCtxMenu, setFileCtxMenu] = useState<{ x: number; y: number; file: GitFileStatus } | null>(null);
  const [hunkModal, setHunkModal] = useState<{
    path: string; staged: boolean; hunks: any[];
  } | null>(null);
  const lastRepoRef = useRef<string>('');
  const seenPathsRef = useRef<Set<string>>(new Set());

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

  const runAction = async (fn: () => Promise<any>, okMsg?: string) => {
    setBusy(true);
    setNotice('');
    try {
      const res = await fn();
      if (okMsg) setNotice(okMsg);
      else if (res?.output) setNotice(res.output);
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
    try {
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op }),
      });
      onRefresh();
      if (res.ok) {
        setNotice(okMsg || res.output || `${op} succeeded`);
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
      setNotice(`Error: ${res.errorMessage || res.output || 'Git operation failed'}`);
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
      const pullRes = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op: rebase ? 'pull-rebase' : 'pull' }),
      });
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

  // Authentic IntelliJ Commit: stages checked files automatically before committing!
  const handleCommit = async (andPush: boolean) => {
    if (!message.trim()) return;
    const selected = Array.from(checkedPaths);
    setBusy(true);
    setNotice('');
    setPushRecovery(null);
    try {
      if (selected.length > 0) {
        await api('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths: selected }) });
      }
      await api<any>('/api/git/commit', {
        method: 'POST',
        body: JSON.stringify({
          message,
          amend,
          stageAll: selected.length === 0 && !status?.files.some((f) => f.staged),
        }),
      });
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

  const cleanCommitDraft = (raw: string): string => {
    let s = (raw || '').trim();
    const fenceMatch = s.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
    if (fenceMatch) s = fenceMatch[1].trim();
    return s;
  };

  const handleAICommitMsg = async () => {
    setBusy(true);
    const selected = Array.from(checkedPaths);
    setNotice(selected.length > 0 ? `正在分析已勾选的 ${selected.length} 个文件 Diff...` : '正在分析当前工作区改动...');
    try {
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
        const generated = cleanCommitDraft(await onAIGenerateCommit(diffRes.diff));
        if (generated) {
          setMessage(generated);
          setNotice(`✓ 已根据${selected.length > 0 ? `已勾选的 ${selected.length} 个文件` : '工作区改动'}生成 Commit Message`);
          return;
        }
      } catch (aiErr: any) {
        const draftRes = await api<{ message: string }>('/api/git/draft-commit-msg', {
          method: 'POST',
          body: JSON.stringify({ diff: diffRes.diff, paths: selected }),
        });
        if (draftRes?.message?.trim()) {
          setMessage(draftRes.message.trim());
          setNotice(`✓ 已基于勾选文件 Diff 生成提交说明（AI 未就绪: ${String(aiErr?.message || '').slice(0, 60)}，已自动本地总结）`);
          return;
        }
        throw aiErr;
      }
      const draftRes = await api<{ message: string }>('/api/git/draft-commit-msg', {
        method: 'POST',
        body: JSON.stringify({ diff: diffRes.diff, paths: selected }),
      });
      if (draftRes?.message?.trim()) {
        setMessage(draftRes.message.trim());
        setNotice('✓ 已基于勾选文件 Diff 自动生成提交说明');
      } else {
        setNotice('未能生成 Commit Message，请重试或手动输入。');
      }
    } catch (e: any) {
      setNotice(`AI error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAIReview = async () => {
    try {
      const selected = Array.from(checkedPaths);
      const diffRes = await api<{ diff: string }>('/api/git/diff-all', {
        method: 'POST',
        body: JSON.stringify({
          paths: selected,
          staged: false,
          includeUntracked: true,
        }),
      });
      if (!diffRes.diff?.trim()) {
        setNotice('No diff available for review.');
        return;
      }
      const title = selected.length > 0
        ? `Selected ${selected.length} File(s) Diff (${status?.branch || 'HEAD'})`
        : `Working Tree Diff (${status?.branch || 'HEAD'})`;
      onAICodeReview(diffRes.diff, title);
    } catch (e: any) {
      setNotice(`Error: ${e.message}`);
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
      : 'continue-merge';
  const abortOp = inProg === 'REBASE' ? 'abort-rebase'
    : inProg === 'CHERRY-PICK' ? 'abort-cherry-pick'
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
          <button className="btn btn-ghost btn-sm" style={{ padding: '1px 4px' }} title="Stage" onClick={() => runAction(() => api('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }))}>
            <Plus size={11} />
          </button>
        )}
        <button className="btn btn-ghost btn-sm" style={{ padding: '1px 4px' }} title="Rollback File" onClick={async () => {
          const ok = await showConfirm({
            title: '回滚文件改动 · Rollback',
            message: `确定丢弃 ${f.path} 的未提交改动吗？`,
            confirmText: '回滚改动',
            danger: true,
          });
          if (ok) {
            runAction(() => api('/api/git/discard', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }));
          }
        }}>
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
          <button className="btn btn-ghost btn-sm" title="AI Code Review Working Diff" onClick={handleAIReview}>
            <Sparkles size={13} color="var(--accent-text)" />
          </button>
          <button className="btn btn-ghost btn-sm" title="Fetch All" onClick={() => runSmartGitOp('fetch', 'Fetched remotes')}>
            <RefreshCw size={12} />
          </button>
          <button className="btn btn-ghost btn-sm" title={`Update Project (Pull, ${fmtShortcut('⌘T')})`} onClick={() => runSmartGitOp('pull', 'Pulled latest changes')}>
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

      {/* Authentic IntelliJ Bottom Commit Composer */}
      <div style={{ padding: 9, borderTop: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} style={{ accentColor: 'var(--accent)' }} />
            Amend last commit
          </label>
          <button
            className="btn btn-ghost btn-sm"
            data-testid="git-ai-commit-btn"
            disabled={busy}
            onClick={handleAICommitMsg}
            title="基于已勾选文件（含新增未跟踪文件）智能生成 Commit Message"
          >
            <Sparkles size={12} color="var(--accent-text)" /> AI Message
          </button>
        </div>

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
          <button className="btn btn-primary" disabled={busy || !message.trim()} onClick={() => handleCommit(false)}>
            <Check size={13} /> Commit ({checkedPaths.size})
          </button>
          <button className="btn" disabled={busy || !message.trim()} onClick={() => handleCommit(true)}>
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
                        await api('/api/git/apply-hunk', {
                          method: 'POST',
                          body: JSON.stringify({ patch: h.patch, reverse: hunkModal.staged }),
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
                runAction(() => api('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }));
              }
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              {fileCtxMenu.file.staged ? <Minus size={13} /> : <Plus size={13} />}
              {fileCtxMenu.file.staged ? '取消暂存 (Unstage)' : '暂存更改 (Stage)'}
            </span>
          </div>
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
                title: f.status === 'untracked' ? '删除未跟踪文件' : '回滚文件改动 · Rollback',
                message: `确定${f.status === 'untracked' ? '删除' : '丢弃'} ${f.path} 吗？`,
                confirmText: f.status === 'untracked' ? '确认删除' : '回滚改动',
                danger: true,
              });
              if (ok) {
                runAction(() => api('/api/git/discard', { method: 'POST', body: JSON.stringify({ paths: [f.path] }) }));
              }
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              {fileCtxMenu.file.status === 'untracked' ? <Trash2 size={13} /> : <RotateCcw size={13} />}
              {fileCtxMenu.file.status === 'untracked' ? '删除文件 (Delete)' : '回滚改动 (Rollback)'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

interface GitLogPanelProps {
  workspaceRoot: string;
  fileFilter?: string;
  initialSubTab?: 'log' | 'branches' | 'stash';
  onClearFileFilter?: () => void;
  onRefreshGit: () => void;
  onOpenCommitFileDiff: (hash: string, relPath: string) => void;
  onOpenStashFileDiff: (ref: string, relPath: string) => void;
  onOpenConflictResolver: (relPath?: string) => void;
  onCompareBranch: (targetBranch: string) => void;
  onAICodeReview: (diff: string, title: string) => void;
}

export const GitLogPanel: React.FC<GitLogPanelProps> = ({
  workspaceRoot,
  fileFilter,
  initialSubTab,
  onClearFileFilter,
  onRefreshGit,
  onOpenCommitFileDiff,
  onOpenStashFileDiff,
  onOpenConflictResolver,
  onCompareBranch,
  onAICodeReview,
}) => {
  const { showPrompt, showConfirm } = useDialog();
  const [subTab, setSubTab] = useState<'log' | 'branches' | 'stash'>(initialSubTab || 'log');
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

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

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

  const handleSmartCheckout = async (branch: string, create = false, smartStash = false, force = false) => {
    setDirtyCheckout(null);
    setStatusMsg('');
    try {
      const res = await api<GitCheckoutResult>('/api/git/smart-checkout', {
        method: 'POST',
        body: JSON.stringify({ branch, create, smartStash, force }),
      });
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
    try {
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op, target, newName }),
      });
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
                  className={`tree-row ${selectedCommit?.hash === c.hash ? 'selected' : ''}`}
                  style={{ padding: '0 8px', height: 27, gap: 8 }}
                  onClick={() => selectCommit(c)}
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
                    <button className="btn btn-sm" title="Cherry-Pick Commit onto Current Branch" onClick={() => handleSmartBranchOp('cherry-pick', selectedCommit.hash, '', `Cherry-Pick ${selectedCommit.shortHash}`)}>
                      Cherry-Pick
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
                  <div key={f.path} className="tree-row" style={{ paddingLeft: 6 }} onClick={() => onOpenCommitFileDiff(selectedCommit.hash, f.path)}>
                    <span className={`pill ${f.status.startsWith('A') ? 'pill-green' : f.status.startsWith('D') ? 'pill-red' : 'pill-blue'}`} style={{ width: 20, justifyContent: 'center' }}>{f.status[0]}</span>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.path}</span>
                    <span className="mono" style={{ color: 'var(--green-bright)', fontSize: 11 }}>+{f.adds}</span>
                    <span className="mono" style={{ color: 'var(--red)', fontSize: 11 }}>-{f.dels}</span>
                  </div>
                ))}
              </>
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Select any commit row to inspect changed files and side-by-side diffs.</div>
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
                    const r = await api<any>('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'save', message: stashMsg }) });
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
                const r = await api<any>('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'save', message: stashMsg }) });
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
                        await api('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'apply', ref: s.ref }) });
                        setStatusMsg(`已应用 ${s.ref}`);
                        loadAll(); onRefreshGit();
                      } catch (err: any) {
                        setStatusMsg(`Apply 出现冲突或错误: ${err.message}`);
                        onRefreshGit();
                        if (err.message?.toLowerCase().includes('conflict')) onOpenConflictResolver();
                      }
                    }}>Apply</button>
                    <button className="btn btn-primary btn-sm" title="Apply and remove stash" onClick={async () => {
                      try {
                        await api('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'pop', ref: s.ref }) });
                        setStatusMsg(`已弹出 ${s.ref}`);
                        loadAll(); onRefreshGit();
                      } catch (err: any) {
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
                        const r = await api<any>('/api/git/stash', { method: 'POST', body: JSON.stringify({ op: 'branch', ref: s.ref, message: bname.trim() }) });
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
    </div>
  );
};
