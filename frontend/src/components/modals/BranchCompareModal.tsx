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
  theme,
  fontSize,
  onClose,
  onRefreshGit,
  onOpenConflictResolver,
  onOpenFileDiffTab,
}) => {
  const [report, setReport] = useState<BranchCompareReport | null>(null);
  const [tab, setTab] = useState<'files' | 'incoming' | 'outgoing'>('files');
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [fileDiff, setFileDiff] = useState<{ original: string; modified: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const load = async () => {
    if (!targetBranch) return;
    setLoading(true);
    setStatusMsg('');
    try {
      const rep = await api<BranchCompareReport>(`/api/git/compare-branches?target=${encodeURIComponent(targetBranch)}`);
      setReport(rep);
      if (rep.changedFiles.length > 0) {
        selectFile(rep.changedFiles[0].path);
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

  const selectFile = async (relPath: string) => {
    setSelectedFile(relPath);
    try {
      const d = await api<any>(`/api/git/branch-file-diff?target=${encodeURIComponent(targetBranch)}&path=${encodeURIComponent(relPath)}`);
      setFileDiff({ original: d.original || '', modified: d.modified || '' });
    } catch {
      setFileDiff(null);
    }
  };

  useEffect(() => {
    if (open && targetBranch) {
      setTab('files');
      load();
    }
  }, [open, targetBranch]);

  if (!open) return null;

  const runSmartOp = async (op: 'merge' | 'rebase' | 'cherry-pick', target: string, label: string) => {
    setStatusMsg(`正在执行 ${label}...`);
    try {
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op, target }),
      });
      await onRefreshGit();
      if (res.ok) {
        setStatusMsg(`${label} 成功！${res.output || ''}`);
        load();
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
        style={{ width: '92vw', maxWidth: 1320, height: '84vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-header" style={{ padding: '10px 14px', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ArrowLeftRight size={15} color="var(--accent-text)" />
            <span style={{ fontWeight: 700, fontSize: 13 }}>Compare Branches</span>
            <span className="pill pill-green"><GitBranch size={11} /> {report?.currentBranch || 'HEAD'}</span>
            <span style={{ color: 'var(--text-muted)' }}>↔</span>
            <span className="pill pill-blue"><GitBranch size={11} /> {targetBranch}</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button className="btn btn-primary btn-sm" onClick={() => runSmartOp('merge', targetBranch, `Merge ${targetBranch}`)}>
              <GitMerge size={12} /> Merge {targetBranch} into Current
            </button>
            <button className="btn btn-sm" onClick={() => runSmartOp('rebase', targetBranch, `Rebase onto ${targetBranch}`)}>
              Rebase onto {targetBranch}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={load} title="Refresh"><RefreshCw size={12} /></button>
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>

        {/* Tab Bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 14px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
          <div className="segmented">
            <button className={`seg-btn ${tab === 'files' ? 'active' : ''}`} onClick={() => setTab('files')}>
              <FileDiff size={12} /> 差异文件 ({report?.changedFiles.length || 0})
            </button>
            <button className={`seg-btn ${tab === 'incoming' ? 'active' : ''}`} onClick={() => setTab('incoming')}>
              <GitCommit size={12} /> 仅在 {targetBranch} (+{report?.commitsOnlyInTarget.length || 0})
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
          {loading ? (
            <div style={{ padding: 30, color: 'var(--text-muted)', textAlign: 'center' }}>正在计算分支差异...</div>
          ) : tab === 'files' ? (
            <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '310px 1fr', minHeight: 0 }}>
              <div style={{ overflow: 'auto', borderRight: '1px solid var(--border)', padding: 6 }}>
                {(report?.changedFiles || []).map((f) => (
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
                {(report?.changedFiles.length || 0) === 0 && (
                  <div style={{ padding: 18, color: 'var(--text-muted)', fontSize: 12 }}>两个分支的文件内容完全一致！</div>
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
                              `${selectedFile.split('/').pop()} (${targetBranch} ↔ ${report?.currentBranch || 'HEAD'})`,
                              fileDiff.original,
                              fileDiff.modified,
                              `${targetBranch}: ${selectedFile}`,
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
