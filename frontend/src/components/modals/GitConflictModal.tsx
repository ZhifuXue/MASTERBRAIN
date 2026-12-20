import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Check, CheckCircle2, Columns3, GitMerge, Layers,
  RotateCcw, Sparkles, X, XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import { ConflictData, ConflictHunk, GitOpResult } from '../../types';
import { useDialog } from './DialogContext';

type HunkChoice = 'pending' | 'ours' | 'theirs' | 'both-lr' | 'both-rl';

interface GitConflictModalProps {
  open: boolean;
  initialPath?: string;
  conflictedFiles: string[];
  inProgressState?: string; // "MERGE" | "REBASE" | "CHERRY-PICK" | "REVERT" | ""
  onClose: () => void;
  onRefreshGit: () => Promise<void> | void;
  onAfterWorkingTreeChanged?: (paths?: string[]) => Promise<void> | void;
  onAISmartMerge?: (path: string, ours: string, theirs: string, base: string, merged: string) => Promise<string>;
}

function detectEol(text: string): '\r\n' | '\n' {
  return /\r\n/.test(text) ? '\r\n' : '\n';
}

function buildResolvedFromChoices(rawMerged: string, hunks: ConflictHunk[], choices: Record<number, HunkChoice>, eol: '\r\n' | '\n' = '\n'): string {
  if (!hunks || hunks.length === 0) return rawMerged;
  const lines = rawMerged.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let cursor = 0;
  for (const h of hunks) {
    while (cursor < h.startLine && cursor < lines.length) {
      out.push(lines[cursor]);
      cursor++;
    }
    const ch = choices[h.id] || 'pending';
    if (ch === 'ours') {
      out.push(...(h.oursLines || []));
    } else if (ch === 'theirs') {
      out.push(...(h.theirsLines || []));
    } else if (ch === 'both-lr') {
      out.push(...(h.oursLines || []), ...(h.theirsLines || []));
    } else if (ch === 'both-rl') {
      out.push(...(h.theirsLines || []), ...(h.oursLines || []));
    } else {
      for (let i = h.startLine; i <= h.endLine && i < lines.length; i++) {
        out.push(lines[i]);
      }
    }
    cursor = h.endLine + 1;
  }
  while (cursor < lines.length) {
    out.push(lines[cursor]);
    cursor++;
  }
  return out.join(eol);
}

function countRemainingMarkers(text: string): number {
  return text.split('\n').filter((l) => l.startsWith('<<<<<<<')).length;
}

export const GitConflictModal: React.FC<GitConflictModalProps> = ({
  open,
  initialPath,
  conflictedFiles,
  inProgressState,
  onClose,
  onRefreshGit,
  onAfterWorkingTreeChanged,
  onAISmartMerge,
}) => {
  const { showConfirm } = useDialog();
  const [selectedPath, setSelectedPath] = useState<string>(initialPath || conflictedFiles[0] || '');
  const [data, setData] = useState<ConflictData | null>(null);
  const [rawMerged, setRawMerged] = useState('');
  const [mergedText, setMergedText] = useState('');
  const [choices, setChoices] = useState<Record<number, HunkChoice>>({});
  const [viewMode, setViewMode] = useState<'hunks' | 'three-way'>('hunks');
  const [resolvedSet, setResolvedSet] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!open) return;
    setResolvedSet(new Set());
    setNotice('');
    const target = initialPath || conflictedFiles[0] || '';
    setSelectedPath(target);
  }, [open, initialPath]);

  const loadFile = async (relPath: string) => {
    if (!relPath) {
      setData(null);
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const res = await api<ConflictData>(`/api/git/conflicts?path=${encodeURIComponent(relPath)}`);
      setData(res);
      setRawMerged(res.merged || '');
      setMergedText(res.merged || '');
      const initChoices: Record<number, HunkChoice> = {};
      (res.hunks || []).forEach((h) => { initChoices[h.id] = 'pending'; });
      setChoices(initChoices);
      setViewMode((res.hunks && res.hunks.length > 0) ? 'hunks' : 'three-way');
    } catch (e: any) {
      setNotice(`读取冲突文件失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (open && selectedPath) {
      loadFile(selectedPath);
    }
  }, [open, selectedPath]);

  const remainingMarkers = useMemo(() => countRemainingMarkers(mergedText), [mergedText]);
  const unresolvedFiles = useMemo(
    () => conflictedFiles.filter((f) => !resolvedSet.has(f)),
    [conflictedFiles, resolvedSet],
  );

  if (!open) return null;

  const setHunkChoice = (hunkId: number, choice: HunkChoice) => {
    if (!data) return;
    const eol = detectEol(rawMerged || data.ours || '');
    const next = { ...choices, [hunkId]: choice };
    setChoices(next);
    setMergedText(buildResolvedFromChoices(rawMerged, data.hunks || [], next, eol));
  };

  const applyAllHunks = (choice: HunkChoice) => {
    if (!data) return;
    const eol = detectEol(rawMerged || data.ours || '');
    if (!data.hunks || data.hunks.length === 0) {
      if (choice === 'ours') setMergedText(data.ours);
      else if (choice === 'theirs') setMergedText(data.theirs);
      else if (choice === 'both-lr') setMergedText(data.ours + eol + data.theirs);
      else if (choice === 'both-rl') setMergedText(data.theirs + eol + data.ours);
      return;
    }
    const next: Record<number, HunkChoice> = {};
    for (const h of data.hunks) next[h.id] = choice;
    setChoices(next);
    setMergedText(buildResolvedFromChoices(rawMerged, data.hunks, next, eol));
  };

  const handleAIMerge = async () => {
    if (!data || !onAISmartMerge) return;
    setAiBusy(true);
    setNotice('AI 正在语义分析 Ours / Theirs / Base 三路差异并生成合并结果...');
    try {
      const result = await onAISmartMerge(data.path, data.ours, data.theirs, data.base, mergedText);
      if (result && result.trim()) {
        // Strip accidental markdown code fences or <think> tags if model wrapped it
        let clean = result.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        const fence = clean.match(/^```[\w-]*\r?\n([\s\S]*?)\r?\n```$/);
        if (fence) clean = fence[1];
        setMergedText(clean);
        setViewMode('three-way');
        setNotice('AI 智能合并完成！请检查中间结果后点击「保存并标记已解决」。');
      } else {
        setNotice('AI 未返回内容，请检查 AI Hub 配置。');
      }
    } catch (e: any) {
      setNotice(`AI 合并出错: ${e.message}`);
    } finally {
      setAiBusy(false);
    }
  };

  const handleSaveResolve = async () => {
    if (!data) return;
    if (remainingMarkers > 0) {
      const ok = await showConfirm({
        title: '仍存在冲突标记',
        message: `当前仍有 ${remainingMarkers} 处未消除的冲突标记 (<<<<<<<)，确定仍要保存并标记为已解决吗？`,
        confirmText: '仍然保存',
        danger: true,
      });
      if (!ok) {
        return;
      }
    }
    setBusy(true);
    setNotice('');
    try {
      await api('/api/git/resolve-conflict', {
        method: 'POST',
        body: JSON.stringify({ path: data.path, content: mergedText }),
      });
      const nextResolved = new Set(resolvedSet);
      nextResolved.add(data.path);
      setResolvedSet(nextResolved);
      await onAfterWorkingTreeChanged?.([data.path]);
      await onRefreshGit();
      const nextUnresolved = conflictedFiles.find((f) => !nextResolved.has(f));
      if (nextUnresolved) {
        setSelectedPath(nextUnresolved);
        setNotice(`已解决并暂存 ${data.path}，自动跳转下一个冲突文件。`);
      } else {
        setNotice(`所有冲突文件均已解决并暂存！可直接点击上方「完成 ${inProgressState || 'Merge'}」。`);
      }
    } catch (e: any) {
      setNotice(`保存失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteInProgress = async () => {
    const op = inProgressState === 'REBASE' ? 'continue-rebase'
      : inProgressState === 'CHERRY-PICK' ? 'continue-cherry-pick'
        : inProgressState === 'REVERT' ? 'continue-revert'
          : 'continue-merge';
    setBusy(true);
    setNotice('');
    try {
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op }),
      });
      await onAfterWorkingTreeChanged?.();
      await onRefreshGit();
      if (res.ok) {
        onClose();
      } else if (res.hasConflicts) {
        setNotice('下一提交仍存在冲突，请继续处理。');
        if (res.conflictList && res.conflictList[0]) {
          setSelectedPath(res.conflictList[0]);
        }
      } else {
        setNotice(res.errorMessage || res.output || '操作失败');
      }
    } catch (e: any) {
      setNotice(`完成操作失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAbort = async () => {
    const label = inProgressState || 'MERGE';
    const ok = await showConfirm({
      title: `中止 ${label}`,
      message: `确定要中止当前的 ${label} 并还原所有冲突改动吗？`,
      confirmText: `中止 ${label}`,
      danger: true,
    });
    if (!ok) return;
    const op = label === 'REBASE' ? 'abort-rebase'
      : label === 'CHERRY-PICK' ? 'abort-cherry-pick'
        : label === 'REVERT' ? 'abort-revert'
          : 'abort-merge';
    setBusy(true);
    try {
      await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op }),
      });
      await onAfterWorkingTreeChanged?.();
      await onRefreshGit();
      onClose();
    } catch (e: any) {
      setNotice(`中止失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const continueLabel = inProgressState === 'REBASE' ? 'Continue Rebase'
    : inProgressState === 'CHERRY-PICK' ? 'Continue Cherry-Pick'
      : 'Complete Merge Commit';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        style={{ width: '94vw', maxWidth: 1380, height: '88vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Toolbar */}
        <div className="panel-header" style={{ padding: '10px 14px', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GitMerge size={15} color="var(--orange)" />
            <span style={{ fontWeight: 700, fontSize: 13 }}>3-Way Conflict Resolver</span>
            {inProgressState && <span className="pill pill-orange">{inProgressState}</span>}
            {data && (
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{data.path}</span>
            )}
            {data && (
              <span className={`pill ${remainingMarkers === 0 ? 'pill-green' : 'pill-red'}`}>
                {remainingMarkers === 0 ? '0 处剩余冲突' : `${remainingMarkers} 处冲突待解决`}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <div className="segmented">
              <button className={`seg-btn ${viewMode === 'hunks' ? 'active' : ''}`} onClick={() => setViewMode('hunks')}>
                <Layers size={12} /> 逐块解决 ({data?.hunks?.length || 0})
              </button>
              <button className={`seg-btn ${viewMode === 'three-way' ? 'active' : ''}`} onClick={() => setViewMode('three-way')}>
                <Columns3 size={12} /> 三路全文对比
              </button>
            </div>

            <button className="btn btn-sm" onClick={() => applyAllHunks('ours')} title="全部采用本地版本 (Ours)">全部用左侧</button>
            <button className="btn btn-sm" onClick={() => applyAllHunks('theirs')} title="全部采用传入版本 (Theirs)">全部用右侧</button>
            <button className="btn btn-sm" onClick={() => applyAllHunks('both-lr')} title="全部保留两侧内容">全部保留两侧</button>
            {onAISmartMerge && (
              <button className="btn btn-sm" disabled={aiBusy || !data} onClick={handleAIMerge} style={{ borderColor: 'var(--accent)', color: 'var(--accent-text)' }}>
                <Sparkles size={12} /> {aiBusy ? 'AI 合并中...' : 'AI 智能合并'}
              </button>
            )}
            <button className="btn btn-primary btn-sm" disabled={busy || !data} onClick={handleSaveResolve}>
              <Check size={12} /> 保存并标记已解决
            </button>
            {inProgressState && unresolvedFiles.length === 0 && (
              <button className="btn btn-sm" disabled={busy} onClick={handleCompleteInProgress} style={{ background: 'var(--green)', color: '#fff', borderColor: 'var(--green)' }}>
                <CheckCircle2 size={12} /> {continueLabel}
              </button>
            )}
            {inProgressState && (
              <button className="btn btn-danger btn-sm" disabled={busy} onClick={handleAbort}>
                <XCircle size={12} /> Abort {inProgressState}
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>

        {notice && (
          <div style={{
            padding: '6px 14px',
            fontSize: 12,
            background: notice.includes('失败') || notice.includes('出错') ? 'rgba(229,83,96,0.14)' : 'var(--accent-soft)',
            color: notice.includes('失败') || notice.includes('出错') ? 'var(--red)' : 'var(--accent-text)',
            borderBottom: '1px solid var(--border)',
          }}>
            {notice}
          </div>
        )}

        {/* Main Workspace: Optional Conflict File Sidebar + Hunk Cards or 3-Way Panes */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
          {conflictedFiles.length > 0 && (
            <div style={{ width: 230, borderRight: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
              <div style={{ padding: '8px 10px', fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
                <span>冲突文件列表</span>
                <span>{resolvedSet.size}/{conflictedFiles.length}</span>
              </div>
              <div style={{ flex: 1, overflow: 'auto', padding: 4 }}>
                {conflictedFiles.map((f) => {
                  const isDone = resolvedSet.has(f);
                  const active = f === selectedPath;
                  return (
                    <div
                      key={f}
                      className={`tree-row ${active ? 'selected' : ''}`}
                      style={{ padding: '0 8px', height: 28, gap: 6 }}
                      onClick={() => setSelectedPath(f)}
                      title={f}
                    >
                      {isDone
                        ? <CheckCircle2 size={13} color="var(--green-bright)" style={{ flexShrink: 0 }} />
                        : <AlertTriangle size={13} color="var(--red)" style={{ flexShrink: 0 }} />}
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12 }}>
                        {f.split('/').pop()}
                      </span>
                    </div>
                  );
                })}
              </div>
              {inProgressState && unresolvedFiles.length === 0 && (
                <div style={{ padding: 10, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11.5, color: 'var(--green-bright)', fontWeight: 600 }}>所有文件已解决！</div>
                  <button className="btn btn-primary btn-sm" disabled={busy} onClick={handleCompleteInProgress}>
                    <CheckCircle2 size={12} /> {continueLabel}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Right Conflict Resolution Content */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            {!data ? (
              <div style={{ padding: 30, color: 'var(--text-muted)', textAlign: 'center' }}>
                {busy ? '正在加载三路冲突版本...' : '请选择左侧冲突文件，或全部冲突已处理完成。'}
              </div>
            ) : viewMode === 'hunks' ? (
              <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1.35fr 1fr', minHeight: 0 }}>
                {/* Hunk-by-Hunk Decision Cards */}
                <div style={{ overflow: 'auto', padding: 12, borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {(data.hunks || []).length === 0 ? (
                    <div style={{ padding: 18, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-panel-alt)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      未检测到标准冲突标记（可能是删除/修改冲突或已完成合并）。请切换到「三路全文对比」确认最终结果后保存。
                    </div>
                  ) : data.hunks.map((h) => {
                    const ch = choices[h.id] || 'pending';
                    return (
                      <div key={h.id} style={{ border: `1px solid ${ch === 'pending' ? 'rgba(229,83,96,0.55)' : 'rgba(95,173,101,0.55)'}`, borderRadius: 8, overflow: 'hidden', background: 'var(--bg-panel-alt)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 10px', borderBottom: '1px solid var(--border)', gap: 8, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                            <span className={`pill ${ch === 'pending' ? 'pill-red' : 'pill-green'}`}>
                              冲突块 #{h.id} · {ch === 'pending' ? '待决定' : ch === 'ours' ? '已选左侧' : ch === 'theirs' ? '已选右侧' : ch === 'both-lr' ? '保留左+右' : '保留右+左'}
                            </span>
                            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              L{h.startLine + 1}–{h.endLine + 1}
                            </span>
                          </div>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            <button className={`btn btn-sm ${ch === 'ours' ? 'btn-primary' : ''}`} onClick={() => setHunkChoice(h.id, 'ours')}>用左侧 (Ours)</button>
                            <button className={`btn btn-sm ${ch === 'theirs' ? 'btn-primary' : ''}`} onClick={() => setHunkChoice(h.id, 'theirs')}>用右侧 (Theirs)</button>
                            <button className={`btn btn-sm ${ch === 'both-lr' ? 'btn-primary' : ''}`} onClick={() => setHunkChoice(h.id, 'both-lr')}>左 + 右</button>
                            <button className={`btn btn-sm ${ch === 'both-rl' ? 'btn-primary' : ''}`} onClick={() => setHunkChoice(h.id, 'both-rl')}>右 + 左</button>
                            {ch !== 'pending' && (
                              <button className="btn btn-ghost btn-sm" title="重置此块" onClick={() => setHunkChoice(h.id, 'pending')}>
                                <RotateCcw size={11} />
                              </button>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                          <div style={{ borderRight: '1px solid var(--border)', minWidth: 0 }}>
                            <div style={{ padding: '4px 10px', fontSize: 11, fontWeight: 600, background: 'rgba(75,133,247,0.12)', color: 'var(--accent-text)', borderBottom: '1px solid var(--border)' }}>
                              左侧 Local ({h.oursLabel})
                            </div>
                            <pre className="mono" style={{ margin: 0, padding: 9, fontSize: 12, overflowX: 'auto', background: ch === 'ours' || ch === 'both-lr' || ch === 'both-rl' ? 'rgba(95,173,101,0.12)' : 'var(--bg-editor)', minHeight: 42 }}>
                              {(h.oursLines || []).length > 0 ? h.oursLines.join('\n') : <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>(空)</span>}
                            </pre>
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ padding: '4px 10px', fontSize: 11, fontWeight: 600, background: 'rgba(217,140,74,0.14)', color: 'var(--orange)', borderBottom: '1px solid var(--border)' }}>
                              右侧 Incoming ({h.theirsLabel})
                            </div>
                            <pre className="mono" style={{ margin: 0, padding: 9, fontSize: 12, overflowX: 'auto', background: ch === 'theirs' || ch === 'both-lr' || ch === 'both-rl' ? 'rgba(95,173,101,0.12)' : 'var(--bg-editor)', minHeight: 42 }}>
                              {(h.theirsLines || []).length > 0 ? h.theirsLines.join('\n') : <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>(空)</span>}
                            </pre>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Live Editable Result Preview */}
                <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                  <div style={{ padding: '7px 12px', fontSize: 11.5, fontWeight: 600, background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', color: 'var(--green-bright)', display: 'flex', justifyContent: 'space-between' }}>
                    <span>最终合并结果 (实时联动，可随时手动微调)</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{mergedText.split('\n').length} lines</span>
                  </div>
                  <textarea
                    className="textarea mono"
                    style={{ flex: 1, border: 'none', borderRadius: 0, resize: 'none', fontSize: 12, padding: 12, lineHeight: 1.55 }}
                    value={mergedText}
                    onChange={(e) => setMergedText(e.target.value)}
                  />
                </div>
              </div>
            ) : (
              /* Classic IntelliJ 3-Column Full-File View */
              <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1fr 1.3fr 1fr', minHeight: 0 }}>
                <div style={{ display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--border)', minHeight: 0 }}>
                  <div style={{ padding: '6px 10px', fontSize: 11.5, fontWeight: 600, background: 'rgba(75,133,247,0.1)', color: 'var(--accent-text)', borderBottom: '1px solid var(--border)' }}>
                    Local Changes (Ours)
                  </div>
                  <pre className="mono" style={{ flex: 1, overflow: 'auto', padding: 10, fontSize: 12, margin: 0, lineHeight: 1.55, background: 'var(--bg-editor)' }}>
                    {data.ours || '(本地无此文件)'}
                  </pre>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--border)', minHeight: 0 }}>
                  <div style={{ padding: '6px 10px', fontSize: 11.5, fontWeight: 600, background: 'var(--bg-panel-alt)', color: 'var(--green-bright)', borderBottom: '1px solid var(--border)' }}>
                    Merged Result (Editable)
                  </div>
                  <textarea
                    className="textarea mono"
                    style={{ flex: 1, border: 'none', borderRadius: 0, resize: 'none', fontSize: 12, padding: 10, lineHeight: 1.55 }}
                    value={mergedText}
                    onChange={(e) => setMergedText(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                  <div style={{ padding: '6px 10px', fontSize: 11.5, fontWeight: 600, background: 'rgba(217,140,74,0.12)', color: 'var(--orange)', borderBottom: '1px solid var(--border)' }}>
                    Incoming Changes (Theirs)
                  </div>
                  <pre className="mono" style={{ flex: 1, overflow: 'auto', padding: 10, fontSize: 12, margin: 0, lineHeight: 1.55, background: 'var(--bg-editor)' }}>
                    {data.theirs || '(传入分支已删除此文件)'}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
