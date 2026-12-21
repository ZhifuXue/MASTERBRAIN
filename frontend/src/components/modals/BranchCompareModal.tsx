import React, { useEffect, useState } from 'react';
import {
  ArrowLeftRight, FileDiff, GitBranch, GitCommit, GitMerge, RefreshCw, X,
} from 'lucide-react';
import { api } from '../../api/client';
import { BranchCompareReport, GitOpResult } from '../../types';
import { MonacoDiffView } from '../editor/CodeEditor';

interface BranchCompareModalProps {
  open: boolean;
  targetBranch: string;
  pathFilter?: string;
  onClearPathFilter?: () => void;
  theme: string;
  fontSize: number;
  onClose: () => void;
  onRefreshGit: () => Promise<void> | void;
  onOpenConflictResolver: (firstPath?: string) => void;
  onOpenFileDiffTab?: (title: string, orig: string, mod: string, origTitle: string, modTitle: string, language?: string) => void;
}

function guessLanguage(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    java: 'java', py: 'python', go: 'go', rs: 'rust', json: 'json',
    xml: 'xml', html: 'html', css: 'css', sql: 'sql', md: 'markdown',
    yaml: 'yaml', yml: 'yaml', sh: 'shell',
  };
  return map[ext] || 'plaintext';
}

export const BranchCompareModal: React.FC<BranchCompareModalProps> = ({
  open,
  targetBranch,
  pathFilter = '',
  onClearPathFilter,
  theme,
  fontSize,
  onClose,
  onRefreshGit,
  onOpenConflictResolver,
  onOpenFileDiffTab,
}) => {
  const [branches, setBranches] = useState<{ name: string; current?: boolean }[]>([]);
  const [activeTarget, setActiveTarget] = useState(targetBranch);
  const [report, setReport] = useState<BranchCompareReport | null>(null);
  const [tab, setTab] = useState<'files' | 'incoming' | 'outgoing'>('files');
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [fileDiff, setFileDiff] = useState<{ original: string; modified: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const cleanFilter = (pathFilter || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const filteredFiles = (report?.changedFiles || []).filter((f) => {
    if (!cleanFilter || cleanFilter === '.') return true;
    const fp = f.path.replace(/\\/g, '/');
    return fp === cleanFilter || fp.startsWith(`${cleanFilter}/`);
  });

  const selectFile = async (relPath: string, tgt = activeTarget) => {
    setSelectedFile(relPath);
    if (!tgt) return;
    try {
      const d = await api<any>(`/api/git/branch-file-diff?target=${encodeURIComponent(tgt)}&path=${encodeURIComponent(relPath)}`);
      setFileDiff({ original: d.original || '', modified: d.modified || '' });
    } catch {
      setFileDiff(null);
    }
  };

  const load = async (tgt = activeTarget) => {
    if (!tgt) return;
    setLoading(true);
    setStatusMsg('');
    try {
      const rep = await api<BranchCompareReport>(`/api/git/compare-branches?target=${encodeURIComponent(tgt)}`);
      setReport(rep);
      const list = (rep.changedFiles || []).filter((f) => {
        if (!cleanFilter || cleanFilter === '.') return true;
        const fp = f.path.replace(/\\/g, '/');
        return fp === cleanFilter || fp.startsWith(`${cleanFilter}/`);
      });
      if (list.length > 0) {
        selectFile(list[0].path, tgt);
      } else {
        setSelectedFile('');
        setFileDiff(null);
      }
    } catch (e: any) {
      setStatusMsg(`比较分支失败: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setTab('files');
    setReport(null);
    setSelectedFile('');
    setFileDiff(null);
    setStatusMsg('');
    api<{ name: string; current?: boolean }[]>('/api/git/branches')
      .then((list) => {
        const arr = list || [];
        setBranches(arr);
        if (targetBranch) {
          setActiveTarget(targetBranch);
          load(targetBranch);
        } else {
          const others = arr.filter((b) => !b.current);
          const preferred = others.find((b) => b.name === 'main' || b.name === 'master') || others[0];
          const chosen = preferred?.name || '';
          setActiveTarget(chosen);
          if (chosen) load(chosen);
        }
      })
      .catch(() => {
        if (targetBranch) {
          setActiveTarget(targetBranch);
          load(targetBranch);
        }
      });
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, targetBranch, cleanFilter]);

  if (!open) return null;

  const otherBranches = branches.filter((b) => !b.current);

  const runSmartOp = async (op: 'merge' | 'rebase' | 'cherry-pick', target: string, label: string) => {
    if (!target) return;
    setStatusMsg(`正在执行 ${label}...`);
    try {
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op, target }),
      });
      await onRefreshGit();
      if (res.ok) {
        setStatusMsg(`${label} 成功！${res.output || ''}`);
        load(activeTarget);
      } else if (res.hasConflicts) {
        onClose();
        onOpenConflictResolver(res.conflictList?.[0]);
      } else {
        setStatusMsg(`${label} 失败: ${res.errorMessage || res.output}`);
      }
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="branch-compare-modal"
        style={{ width: '92vw', maxWidth: 1320, height: '84vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header" style={{ gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <ArrowLeftRight size={14} color="var(--accent-text)" />
            <span style={{ fontWeight: 600, fontSize: 13, whiteSpace: 'nowrap' }}>Compare Branches</span>
            <span className="pill pill-green"><GitBranch size={11} /> {report?.currentBranch || branches.find((b) => b.current)?.name || 'HEAD'}</span>
            <span style={{ color: 'var(--text-muted)' }}>↔</span>
            <select
              className="select"
              data-testid="branch-compare-target-select"
              value={activeTarget}
              style={{ height: 26, fontSize: 12, padding: '0 8px', minWidth: 140 }}
              onChange={(e) => {
                const next = e.target.value;
                setActiveTarget(next);
                if (next) load(next);
              }}
            >
              {otherBranches.length === 0 ? (
                <option value="">（无其他分支）</option>
              ) : otherBranches.map((b) => (
                <option key={b.name} value={b.name}>{b.name}</option>
              ))}
            </select>
            {cleanFilter && cleanFilter !== '.' && (
              <span className="pill pill-blue" data-testid="branch-compare-scope-pill" style={{ gap: 4 }}>
                {cleanFilter}
                {onClearPathFilter && (
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ height: 14, padding: '0 2px', minWidth: 0 }}
                    onClick={onClearPathFilter}
                    title="清除目录过滤"
                  >
                    <X size={10} />
                  </button>
                )}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button className="btn btn-primary btn-sm" disabled={!activeTarget} onClick={() => runSmartOp('merge', activeTarget, `Merge ${activeTarget}`)}>
              <GitMerge size={12} /> Merge
            </button>
            <button className="btn btn-sm" disabled={!activeTarget} onClick={() => runSmartOp('rebase', activeTarget, `Rebase onto ${activeTarget}`)}>
              Rebase
            </button>
            <button className="btn btn-ghost btn-sm" disabled={!activeTarget} onClick={() => load(activeTarget)} title="Refresh"><RefreshCw size={12} /></button>
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>

        {/* Tab Bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 14px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
          <div className="segmented">
            <button className={`seg-btn ${tab === 'files' ? 'active' : ''}`} onClick={() => setTab('files')}>
              <FileDiff size={12} /> 差异文件 ({filteredFiles.length})
            </button>
            <button className={`seg-btn ${tab === 'incoming' ? 'active' : ''}`} onClick={() => setTab('incoming')}>
              <GitCommit size={12} /> 仅在 {activeTarget || '目标'} (+{report?.commitsOnlyInTarget.length || 0})
            </button>
            <button className={`seg-btn ${tab === 'outgoing' ? 'active' : ''}`} onClick={() => setTab('outgoing')}>
              <GitCommit size={12} /> 仅在当前分支 (-{report?.commitsOnlyInCurrent.length || 0})
            </button>
          </div>
          {statusMsg && (
            <span style={{ fontSize: 11.5, color: statusMsg.includes('失败') || statusMsg.includes('Error') ? 'var(--red)' : 'var(--green-bright)' }}>
              {statusMsg}
            </span>
          )}
        </div>

        {/* Body */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {!activeTarget ? (
            <div style={{ padding: 30, color: 'var(--text-muted)', textAlign: 'center', fontSize: 12 }}>
              当前仓库只有一个分支，请先新建分支后再对比。
            </div>
          ) : loading ? (
            <div style={{ padding: 30, color: 'var(--text-muted)', textAlign: 'center' }}>正在计算分支差异...</div>
          ) : tab === 'files' ? (
            <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '310px 1fr', minHeight: 0 }}>
              <div style={{ overflow: 'auto', borderRight: '1px solid var(--border)', padding: 6 }}>
                {filteredFiles.map((f) => (
                  <div
                    key={f.path}
                    className={`tree-row ${selectedFile === f.path ? 'selected' : ''}`}
                    style={{ padding: '0 8px', height: 28, gap: 6 }}
                    onClick={() => selectFile(f.path)}
                  >
                    <span className={`pill ${f.status.startsWith('A') ? 'pill-green' : f.status.startsWith('D') ? 'pill-red' : 'pill-blue'}`} style={{ width: 18, justifyContent: 'center' }}>
                      {f.status[0]}
                    </span>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12 }} title={f.path}>
                      {f.path}
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--green-bright)' }}>+{f.adds}</span>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--red)' }}>-{f.dels}</span>
                  </div>
                ))}
                {filteredFiles.length === 0 && (
                  <div style={{ padding: 18, color: 'var(--text-muted)', fontSize: 12 }}>
                    {cleanFilter && cleanFilter !== '.' ? `目录 ${cleanFilter} 下没有分支差异文件。` : '两个分支的文件内容完全一致！'}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                {selectedFile && fileDiff ? (
                  <>
                    <div style={{ padding: '5px 12px', fontSize: 11.5, background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="mono">{selectedFile}</span>
                      {onOpenFileDiffTab && (
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            onOpenFileDiffTab(
                              `${selectedFile.split('/').pop()} (${activeTarget} ↔ ${report?.currentBranch || 'HEAD'})`,
                              fileDiff.original,
                              fileDiff.modified,
                              `${activeTarget}: ${selectedFile}`,
                              `${report?.currentBranch || 'HEAD'}: ${selectedFile}`,
                              guessLanguage(selectedFile),
                            );
                            onClose();
                          }}
                        >
                          在独立编辑器标签页打开
                        </button>
                      )}
                    </div>
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <MonacoDiffView
                        original={fileDiff.original}
                        modified={fileDiff.modified}
                        language={guessLanguage(selectedFile)}
                        theme={theme}
                        fontSize={fontSize}
                        readOnly
                      />
                    </div>
                  </>
                ) : (
                  <div style={{ padding: 30, color: 'var(--text-muted)', textAlign: 'center', fontSize: 12 }}>
                    点击左侧差异文件即可并排查看代码对比。
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
              {(tab === 'incoming' ? (report?.commitsOnlyInTarget || []) : (report?.commitsOnlyInCurrent || [])).map((c) => (
                <div key={c.hash} className="tree-row" style={{ padding: '0 10px', height: 32, gap: 10 }}>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--cyan)', width: 68 }}>{c.shortHash}</span>
                  <span style={{ flex: 1, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.subject}</span>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{c.author}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', width: 95, textAlign: 'right' }}>{c.relDate}</span>
                  {tab === 'incoming' && (
                    <button
                      className="btn btn-sm"
                      onClick={() => runSmartOp('cherry-pick', c.hash, `Cherry-Pick ${c.shortHash}`)}
                    >
                      Cherry-Pick
                    </button>
                  )}
                </div>
              ))}
              {(tab === 'incoming' ? (report?.commitsOnlyInTarget.length || 0) : (report?.commitsOnlyInCurrent.length || 0)) === 0 && (
                <div style={{ padding: 24, color: 'var(--text-muted)', textAlign: 'center', fontSize: 12 }}>
                  没有差异提交。
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
