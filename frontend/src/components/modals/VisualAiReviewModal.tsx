import React, { useEffect, useMemo, useState } from 'react';
import {
  Check, CheckCircle2, Columns2, FileCode2, FilePlus2, Layers,
  RotateCcw, Sparkles, X, XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import { ApplyPlanResult, PlannedFileChange, VisualDiffHunk, VisualEditPlan } from '../../types';
import { MonacoDiffView } from '../editor/CodeEditor';

interface VisualAiReviewModalProps {
  open: boolean;
  plan: VisualEditPlan | null;
  initialFilePath?: string;
  summaryTitle?: string;
  theme: string;
  fontSize: number;
  onClose: () => void;
  onApplied: (res: ApplyPlanResult) => void;
}

/**
 * Reconstructs file content from original text by applying only the accepted VisualDiffHunks.
 */
function buildContentFromAcceptedHunks(
  change: PlannedFileChange,
  acceptedMap: Record<number, boolean>,
): string {
  if (!change.hunks || change.hunks.length === 0) return change.proposed;
  const allAccepted = change.hunks.every((h) => acceptedMap[h.id] !== false);
  if (allAccepted) return change.proposed;
  const allRejected = change.hunks.every((h) => acceptedMap[h.id] === false);
  if (allRejected) return change.original;

  if (change.action === 'create') {
    const out: string[] = [];
    for (const h of change.hunks) {
      if (acceptedMap[h.id] !== false) out.push(...h.addedLines);
    }
    return out.join('\n');
  }

  const origLines = change.original ? change.original.replace(/\r\n/g, '\n').split('\n') : [];
  const out: string[] = [];
  let cursor = 0; // 0-indexed into origLines
  for (const h of change.hunks) {
    const startIdx = Math.max(0, h.oldStart - 1);
    while (cursor < startIdx && cursor < origLines.length) {
      out.push(origLines[cursor]);
      cursor++;
    }
    if (acceptedMap[h.id] !== false) {
      out.push(...h.addedLines);
    } else {
      out.push(...h.removedLines);
    }
    cursor = Math.min(origLines.length, startIdx + h.oldCount);
  }
  while (cursor < origLines.length) {
    out.push(origLines[cursor]);
    cursor++;
  }
  return out.join('\n');
}

export const VisualAiReviewModal: React.FC<VisualAiReviewModalProps> = ({
  open,
  plan,
  initialFilePath,
  summaryTitle,
  theme,
  fontSize,
  onClose,
  onApplied,
}) => {
  const [selectedPath, setSelectedPath] = useState('');
  const [viewMode, setViewMode] = useState<'hunks' | 'split'>('hunks');
  const [enabledFiles, setEnabledFiles] = useState<Record<string, boolean>>({});
  const [hunkAccept, setHunkAccept] = useState<Record<string, Record<number, boolean>>>({});
  const [manualEdits, setManualEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !plan) return;
    setError('');
    const en: Record<string, boolean> = {};
    const ha: Record<string, Record<number, boolean>> = {};
    for (const c of plan.changes) {
      en[c.path] = true;
      const hm: Record<number, boolean> = {};
      for (const h of c.hunks || []) hm[h.id] = true;
      ha[c.path] = hm;
    }
    setEnabledFiles(en);
    setHunkAccept(ha);
    setManualEdits({});
    setSelectedPath(initialFilePath && plan.changes.some((c) => c.path === initialFilePath) ? initialFilePath : (plan.changes[0]?.path || ''));
    setViewMode('hunks');
  }, [open, plan, initialFilePath]);

  const activeChange = useMemo(
    () => plan?.changes.find((c) => c.path === selectedPath) || plan?.changes[0] || null,
    [plan, selectedPath],
  );

  const computedContent = useMemo(() => {
    if (!activeChange) return '';
    if (manualEdits[activeChange.path] !== undefined) return manualEdits[activeChange.path];
    return buildContentFromAcceptedHunks(activeChange, hunkAccept[activeChange.path] || {});
  }, [activeChange, manualEdits, hunkAccept]);

  if (!open || !plan) return null;

  const selectedCount = plan.changes.filter((c) => enabledFiles[c.path]).length;

  const toggleHunk = (filePath: string, hunkId: number, accept: boolean) => {
    setManualEdits((prev) => {
      const cp = { ...prev };
      delete cp[filePath];
      return cp;
    });
    setHunkAccept((prev) => ({
      ...prev,
      [filePath]: { ...(prev[filePath] || {}), [hunkId]: accept },
    }));
  };

  const setAllHunksForFile = (change: PlannedFileChange, accept: boolean) => {
    setManualEdits((prev) => {
      const cp = { ...prev };
      delete cp[change.path];
      return cp;
    });
    const hm: Record<number, boolean> = {};
    for (const h of change.hunks || []) hm[h.id] = accept;
    setHunkAccept((prev) => ({ ...prev, [change.path]: hm }));
  };

  const handleApplyAll = async () => {
    const items = plan.changes
      .filter((c) => enabledFiles[c.path])
      .map((c) => ({
        path: c.path,
        content: manualEdits[c.path] !== undefined
          ? manualEdits[c.path]
          : buildContentFromAcceptedHunks(c, hunkAccept[c.path] || {}),
      }));
    if (items.length === 0) return;

    setBusy(true);
    setError('');
    try {
      const res = await api<ApplyPlanResult>('/api/ai/apply-plan', {
        method: 'POST',
        body: JSON.stringify({
          summary: summaryTitle || `AI 可视化应用 ${items.length} 个文件变更`,
          changes: items,
        }),
      });
      onApplied(res);
      onClose();
    } catch (e: any) {
      setError(`应用变更失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const renderHunkCard = (change: PlannedFileChange, h: VisualDiffHunk) => {
    const accepted = (hunkAccept[change.path]?.[h.id] ?? true) !== false;
    return (
      <div
        key={h.id}
        style={{
          border: `1px solid ${accepted ? 'rgba(94,194,110,0.45)' : 'var(--border)'}`,
          borderRadius: 9,
          overflow: 'hidden',
          opacity: accepted ? 1 : 0.62,
          background: 'var(--bg-panel-alt)',
        }}
      >
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '6px 11px', borderBottom: '1px solid var(--border)', gap: 8, flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span className={`pill ${accepted ? 'pill-green' : ''}`}>
              {accepted ? '✓ 已采纳' : '✕ 已拒绝'} · 变更块 #{h.id}
            </span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {change.action === 'create'
                ? `新建 L${h.newStart}–L${h.newStart + Math.max(0, h.newCount - 1)}`
                : `原 L${h.oldStart} (${h.oldCount}行) → 新 L${h.newStart} (${h.newCount}行)`}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 5 }}>
            <button
              className={`btn btn-sm ${accepted ? 'btn-primary' : ''}`}
              onClick={() => toggleHunk(change.path, h.id, true)}
            >
              <Check size={11} /> 采纳此块
            </button>
            <button
              className={`btn btn-sm ${!accepted ? 'btn-danger' : ''}`}
              onClick={() => toggleHunk(change.path, h.id, false)}
            >
              <XCircle size={11} /> 拒绝此块
            </button>
          </div>
        </div>

        <div className="mono" style={{ background: 'var(--bg-editor)', fontSize: 12, lineHeight: 1.55, overflowX: 'auto', padding: '5px 0' }}>
          {(h.contextBefore || []).map((l, idx) => (
            <div key={`cb-${idx}`} style={{ display: 'flex', padding: '0 12px', color: 'var(--text-muted)', whiteSpace: 'pre' }}>
              <span style={{ width: 20, flexShrink: 0, userSelect: 'none' }}> </span>
              <span>{l || ' '}</span>
            </div>
          ))}
          {(h.removedLines || []).map((l, idx) => (
            <div key={`rm-${idx}`} style={{
              display: 'flex', padding: '0 12px', whiteSpace: 'pre',
              background: 'rgba(229,83,96,0.16)', color: '#f79da6',
              textDecoration: accepted ? 'line-through' : 'none',
            }}>
              <span style={{ width: 20, flexShrink: 0, userSelect: 'none', fontWeight: 700 }}>-</span>
              <span>{l || ' '}</span>
            </div>
          ))}
          {(h.addedLines || []).map((l, idx) => (
            <div key={`ad-${idx}`} style={{
              display: 'flex', padding: '0 12px', whiteSpace: 'pre',
              background: accepted ? 'rgba(94,194,110,0.17)' : 'rgba(94,194,110,0.06)',
              color: '#9be8a8',
            }}>
              <span style={{ width: 20, flexShrink: 0, userSelect: 'none', fontWeight: 700 }}>+</span>
              <span>{l || ' '}</span>
            </div>
          ))}
          {(h.contextAfter || []).map((l, idx) => (
            <div key={`ca-${idx}`} style={{ display: 'flex', padding: '0 12px', color: 'var(--text-muted)', whiteSpace: 'pre' }}>
              <span style={{ width: 20, flexShrink: 0, userSelect: 'none' }}> </span>
              <span>{l || ' '}</span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        style={{ width: '94vw', maxWidth: 1400, height: '88vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Studio Toolbar */}
        <div className="panel-header" style={{ padding: '10px 14px', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Sparkles size={15} color="var(--accent-text)" />
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>AI 可视化代码修改与生成工作台</span>
            <span className="pill pill-blue">{plan.changes.length} 个文件</span>
            {plan.newFiles > 0 && <span className="pill pill-green">+{plan.newFiles} 新建</span>}
            {plan.modifiedFiles > 0 && <span className="pill pill-orange">~{plan.modifiedFiles} 修改</span>}
            <span className="mono" style={{ fontSize: 11.5 }}>
              <span style={{ color: 'var(--green-bright)', fontWeight: 700 }}>+{plan.totalAdditions}</span>
              {' / '}
              <span style={{ color: 'var(--red)', fontWeight: 700 }}>-{plan.totalDeletions}</span>
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <div className="segmented">
              <button className={`seg-btn ${viewMode === 'hunks' ? 'active' : ''}`} onClick={() => setViewMode('hunks')}>
                <Layers size={12} /> 逐块红绿审查 ({activeChange?.hunks?.length || 0})
              </button>
              <button className={`seg-btn ${viewMode === 'split' ? 'active' : ''}`} onClick={() => setViewMode('split')}>
                <Columns2 size={12} /> 并排 Monaco Diff (可编辑)
              </button>
            </div>
            <button
              className="btn btn-primary btn-sm"
              disabled={busy || selectedCount === 0}
              onClick={handleApplyAll}
            >
              <CheckCircle2 size={13} /> {busy ? '正在写入...' : `应用已选修改 (${selectedCount} 个文件)`}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>

        {error && (
          <div style={{ padding: '7px 14px', background: 'rgba(229,83,96,0.14)', color: 'var(--red)', fontSize: 12, borderBottom: '1px solid var(--border)' }}>
            {error}
          </div>
        )}

        {/* Main Split Body: Left File Tree + Right Visual Diff Stage */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
          {/* Left Changed Files Navigator */}
          <div style={{ width: 280, borderRight: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
            <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
              <span>变更文件清单 ({selectedCount}/{plan.changes.length})</span>
              <button
                className="btn btn-ghost btn-sm"
                style={{ fontSize: 10.5 }}
                onClick={() => {
                  const allOn = selectedCount === plan.changes.length;
                  const next: Record<string, boolean> = {};
                  plan.changes.forEach((c) => { next[c.path] = !allOn; });
                  setEnabledFiles(next);
                }}
              >
                {selectedCount === plan.changes.length ? '取消全选' : '全选'}
              </button>
            </div>

            <div style={{ flex: 1, overflow: 'auto', padding: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
              {plan.changes.map((c) => {
                const isSel = activeChange?.path === c.path;
                const isOn = !!enabledFiles[c.path];
                const total = Math.max(1, c.additions + c.deletions);
                const addPct = Math.round((c.additions / total) * 100);
                const fileName = c.path.split('/').pop() || c.path;
                const dirName = c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/')) : '';
                return (
                  <div
                    key={c.path}
                    className={`tree-row ${isSel ? 'selected' : ''}`}
                    style={{ height: 'auto', padding: '7px 8px', alignItems: 'flex-start', gap: 7, borderRadius: 7 }}
                    onClick={() => setSelectedPath(c.path)}
                  >
                    <input
                      type="checkbox"
                      checked={isOn}
                      onChange={(e) => {
                        e.stopPropagation();
                        setEnabledFiles((p) => ({ ...p, [c.path]: !p[c.path] }));
                      }}
                      onClick={(e) => e.stopPropagation()}
                      style={{ marginTop: 3, accentColor: 'var(--accent)', cursor: 'pointer' }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        {c.action === 'create'
                          ? <FilePlus2 size={12.5} color={isSel ? '#fff' : 'var(--green-bright)'} style={{ flexShrink: 0 }} />
                          : <FileCode2 size={12.5} color={isSel ? '#fff' : 'var(--accent-text)'} style={{ flexShrink: 0 }} />}
                        <span style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}>{fileName}</span>
                        <span className={`pill ${c.action === 'create' ? 'pill-green' : 'pill-blue'}`} style={{ fontSize: 9, padding: '0 4px', marginLeft: 'auto' }}>
                          {c.action === 'create' ? 'NEW' : 'MOD'}
                        </span>
                      </div>
                      {dirName && (
                        <div className="mono" style={{ fontSize: 10, opacity: 0.72, overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>
                          {dirName}
                        </div>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                        <span className="mono" style={{ fontSize: 10.5, color: isSel ? '#c7f9cc' : 'var(--green-bright)' }}>+{c.additions}</span>
                        <span className="mono" style={{ fontSize: 10.5, color: isSel ? '#ffd1d6' : 'var(--red)' }}>-{c.deletions}</span>
                        <div style={{ flex: 1, height: 4, borderRadius: 99, background: 'rgba(229,83,96,0.45)', overflow: 'hidden' }}>
                          <div style={{ width: `${addPct}%`, height: '100%', background: 'var(--green-bright)' }} />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div style={{ padding: '9px 10px', borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              应用后会自动创建 <b>AI 检查点 (Checkpoint)</b> 与 <b>Local History</b>，随时支持一键撤销恢复全部文件。
            </div>
          </div>

          {/* Right Interactive Diff Stage */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            {activeChange ? (
              <>
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '7px 14px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', gap: 8, flexWrap: 'wrap',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span className={`pill ${activeChange.action === 'create' ? 'pill-green' : 'pill-blue'}`}>
                      {activeChange.action === 'create' ? '+ 新建文件' : '~ 修改文件'}
                    </span>
                    <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{activeChange.path}</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>({activeChange.language})</span>
                  </div>
                  <div style={{ display: 'flex', gap: 5 }}>
                    <button className="btn btn-sm" onClick={() => setAllHunksForFile(activeChange, true)}>
                      <Check size={11} /> 本文件全采纳
                    </button>
                    <button className="btn btn-sm" onClick={() => setAllHunksForFile(activeChange, false)}>
                      <RotateCcw size={11} /> 本文件全拒绝
                    </button>
                  </div>
                </div>

                {viewMode === 'hunks' ? (
                  <div style={{ flex: 1, overflow: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {(activeChange.hunks || []).length === 0 ? (
                      <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
                        此文件内容与原文件完全一致，无需改动。
                      </div>
                    ) : (
                      activeChange.hunks.map((h) => renderHunkCard(activeChange, h))
                    )}
                  </div>
                ) : (
                  <div style={{ flex: 1, minHeight: 0 }}>
                    <MonacoDiffView
                      original={activeChange.original}
                      modified={computedContent}
                      language={activeChange.language}
                      theme={theme}
                      fontSize={fontSize}
                      readOnly={false}
                      onModifiedChange={(val) => setManualEdits((prev) => ({ ...prev, [activeChange.path]: val }))}
                    />
                  </div>
                )}
              </>
            ) : (
              <div style={{ padding: 30, color: 'var(--text-muted)', textAlign: 'center' }}>
                请选择左侧任意变更文件进行可视化审查。
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
