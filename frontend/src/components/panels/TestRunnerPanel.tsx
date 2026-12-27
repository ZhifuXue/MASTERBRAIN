import React, { useEffect, useState } from 'react';
import { Play, RefreshCw, CheckCircle2, XCircle, SkipForward, RotateCcw, FlaskConical } from 'lucide-react';
import { api } from '../../api/client';
import { TestCaseResult, TestItem, TestRunReport } from '../../types';

export interface TestRunnerPanelProps {
  workspaceRoot: string;
  activePython: string;
  pendingRun?: { framework?: string; targetFile?: string; testName?: string; nonce: number } | null;
  onJumpToFile: (path: string, line?: number) => void;
}

export const TestRunnerPanel: React.FC<TestRunnerPanelProps> = React.memo(({
  workspaceRoot,
  activePython,
  pendingRun,
  onJumpToFile,
}) => {
  const [discovered, setDiscovered] = useState<TestItem[]>([]);
  const [report, setReport] = useState<TestRunReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'all' | 'passed' | 'failed'>('all');
  const [selectedCase, setSelectedCase] = useState<TestCaseResult | null>(null);
  const [testCtxMenu, setTestCtxMenu] = useState<{
    x: number;
    y: number;
    name: string;
    file?: string;
    line?: number;
    framework?: string;
  } | null>(null);

  useEffect(() => {
    const close = () => setTestCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setTestCtxMenu(null); };
    const onGlobalClose = (ev: Event) => {
      if ((ev as CustomEvent)?.detail?.source !== 'tests') setTestCtxMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mb:close-menus', onGlobalClose);
    };
  }, []);

  useEffect(() => {
    if (testCtxMenu) {
      window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'tests' } }));
    }
  }, [testCtxMenu]);

  const discover = async () => {
    if (!workspaceRoot) return;
    try {
      const items = await api<TestItem[]>('/api/tests/discover');
      setDiscovered(items || []);
    } catch {}
  };

  useEffect(() => { discover(); }, [workspaceRoot]);

  const runSuite = async (opts?: { framework?: string; targetFile?: string; testName?: string }) => {
    if (busy) return;
    setBusy(true);
    try {
      const fw = opts?.framework || discovered[0]?.framework || 'pytest';
      const rep = await api<TestRunReport>('/api/tests/run', {
        method: 'POST',
        body: JSON.stringify({
          framework: fw,
          targetFile: opts?.targetFile || '',
          testName: opts?.testName || '',
          pythonBin: activePython,
        }),
      });
      setReport(rep);
      setSelectedCase(rep.cases?.find((c) => c.status === 'failed') || rep.cases?.[0] || null);
    } catch (err: any) {
      setReport({
        framework: opts?.framework || 'pytest',
        command: '',
        passed: 0,
        failed: 1,
        skipped: 0,
        durationMs: 0,
        cases: [{ id: 'error', name: 'Test Runner Error', status: 'failed', durationMs: 0, output: err.message }],
        rawOutput: err.message,
      });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (pendingRun) {
      runSuite({
        framework: pendingRun.framework,
        targetFile: pendingRun.targetFile,
        testName: pendingRun.testName,
      });
    }
  }, [pendingRun?.nonce]);

  const total = report ? report.passed + report.failed + report.skipped : 0;
  const passPct = total > 0 ? Math.round(((report?.passed || 0) / total) * 100) : 0;
  const failPct = total > 0 ? Math.round(((report?.failed || 0) / total) * 100) : 0;

  const visibleCases = (report?.cases || []).filter((c) => {
    if (filter === 'passed') return c.status === 'passed';
    if (filter === 'failed') return c.status === 'failed' || c.status === 'error';
    return true;
  });

  const rerunFailed = () => {
    const failedCases = (report?.cases || []).filter((c) => c.status === 'failed' || c.status === 'error');
    if (failedCases.length === 0) return;
    const fw = report?.framework || 'pytest';
    const uniqFiles = Array.from(new Set(failedCases.map((c) => c.file).filter(Boolean)));
    const targetFile = uniqFiles.length === 1 ? uniqFiles[0] : '';
    const shortNames = failedCases.map((c) => (c.name.includes('::') ? c.name.split('::').pop()! : c.name));
    const expr = fw === 'pytest' ? shortNames.join(' or ') : shortNames.join('|');
    runSuite({ framework: fw, targetFile, testName: expr });
  };

  return (
    <div data-testid="test-runner-panel" style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg-editor)' }}>
      {/* Top Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel)' }}>
        <FlaskConical size={12} color="var(--green-bright)" />
        <span style={{ fontWeight: 600, fontSize: 11.5 }}>Visual Test Runner</span>
        <button
          className="btn btn-success btn-sm"
          data-testid="test-runner-run-all"
          disabled={busy}
          onClick={() => runSuite()}
        >
          <Play size={11} /> {busy ? 'Running...' : 'Run All'}
        </button>
        {report && report.failed > 0 && (
          <button className="btn btn-sm" disabled={busy} onClick={rerunFailed}>
            <RotateCcw size={11} color="var(--red)" /> Rerun Failed ({report.failed})
          </button>
        )}
        <button className="btn btn-ghost btn-sm" onClick={discover} title="重新发现测试"><RefreshCw size={11} /></button>

        <div className="segmented" style={{ marginLeft: 'auto' }}>
          <button className={`seg-btn ${filter === 'all' ? 'active' : ''}`} style={{ padding: '1px 7px', fontSize: 10.5 }} onClick={() => setFilter('all')}>
            All ({report ? total : discovered.length})
          </button>
          <button className={`seg-btn ${filter === 'passed' ? 'active' : ''}`} style={{ padding: '1px 7px', fontSize: 10.5 }} onClick={() => setFilter('passed')}>
            Passed ({report?.passed || 0})
          </button>
          <button className={`seg-btn ${filter === 'failed' ? 'active' : ''}`} style={{ padding: '1px 7px', fontSize: 10.5 }} onClick={() => setFilter('failed')}>
            Failed ({report?.failed || 0})
          </button>
        </div>
      </div>

      {/* PyCharm/IntelliJ Proportional Segmented Progress Bar */}
      {report && (
        <div
          style={{ height: 4, background: 'var(--bg-panel-alt)', width: '100%', display: 'flex', overflow: 'hidden' }}
          title={`${passPct}% passed, ${failPct}% failed (${report.durationMs}ms)`}
        >
          {report.passed > 0 && (
            <div style={{ height: '100%', width: `${(report.passed / Math.max(1, total)) * 100}%`, background: 'var(--green-bright)', transition: 'width 0.2s ease' }} />
          )}
          {report.failed > 0 && (
            <div style={{ height: '100%', width: `${(report.failed / Math.max(1, total)) * 100}%`, background: 'var(--red)', transition: 'width 0.2s ease' }} />
          )}
          {report.skipped > 0 && (
            <div style={{ height: '100%', width: `${(report.skipped / Math.max(1, total)) * 100}%`, background: 'var(--yellow)', transition: 'width 0.2s ease' }} />
          )}
        </div>
      )}

      {/* Split Tree + Output */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* Left Test Tree */}
        <div data-testid="test-runner-tree" style={{ width: 320, borderRight: '1px solid var(--border)', overflowY: 'auto', padding: 6 }}>
          {report ? (
            visibleCases.length === 0 ? (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: 6 }}>No matching test cases.</div>
            ) : (
              visibleCases.map((c) => (
                <div
                  key={c.id}
                  className={`tree-row ${selectedCase?.id === c.id ? 'selected' : ''}`}
                  style={{ gap: 6, padding: '4px 6px' }}
                  onClick={() => {
                    setSelectedCase(c);
                    if (c.file) onJumpToFile(c.file, c.line || 1);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedCase(c);
                    setTestCtxMenu({
                      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 210)),
                      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 160)),
                      name: c.name,
                      file: c.file,
                      line: c.line || 1,
                      framework: report.framework,
                    });
                  }}
                >
                  {c.status === 'passed' ? (
                    <CheckCircle2 size={12} color="var(--green-bright)" />
                  ) : c.status === 'skipped' ? (
                    <SkipForward size={12} color="var(--yellow)" />
                  ) : (
                    <XCircle size={12} color="var(--red)" />
                  )}
                  <span className="mono" style={{ flex: 1, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{c.durationMs}ms</span>
                </div>
              ))
            )
          ) : discovered.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: 6 }}>
              No test files discovered yet (supports Pytest / Unittest / Go test / Vitest / JUnit).
            </div>
          ) : (
            discovered.map((t) => (
              <div
                key={t.id}
                className="tree-row"
                style={{ gap: 6, padding: '4px 6px' }}
                onClick={() => onJumpToFile(t.file, t.line)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTestCtxMenu({
                    x: Math.max(8, Math.min(e.clientX, window.innerWidth - 210)),
                    y: Math.max(8, Math.min(e.clientY, window.innerHeight - 160)),
                    name: t.name,
                    file: t.file,
                    line: t.line,
                    framework: t.framework,
                  });
                }}
              >
                <button
                  className="btn btn-ghost btn-sm"
                  style={{ padding: 2 }}
                  title={`Run ${t.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    runSuite({ framework: t.framework, targetFile: t.file, testName: t.name });
                  }}
                >
                  <Play size={10} color="var(--green-bright)" />
                </button>
                <span className="mono" style={{ flex: 1, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {t.className ? `${t.className}.` : ''}{t.name}
                </span>
                <span className="pill" style={{ fontSize: 9.5 }}>{t.framework}</span>
              </div>
            ))
          )}
        </div>

        {/* Right Test Output / Traceback Console */}
        <div className="mono" style={{ flex: 1, overflow: 'auto', padding: 10, fontSize: 11.5, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
          {selectedCase ? (
            <>
              <div style={{ marginBottom: 6, color: 'var(--text-secondary)', fontSize: 11 }}>
                {selectedCase.id} · <b style={{ color: selectedCase.status === 'passed' ? 'var(--green-bright)' : 'var(--red)' }}>{selectedCase.status.toUpperCase()}</b> ({selectedCase.durationMs}ms)
              </div>
              {selectedCase.output || report?.rawOutput || '(No console output)'}
            </>
          ) : report ? (
            report.rawOutput || `Finished: ${report.passed} passed, ${report.failed} failed, ${report.skipped} skipped (${report.durationMs}ms)`
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>Click "Run All" or any ▶ icon to execute tests and inspect structured results &amp; tracebacks.</span>
          )}
        </div>
      </div>

      {/* Test Item Right-Click Context Menu */}
      {testCtxMenu && (
        <div
          className="context-menu"
          data-testid="test-runner-context-menu"
          style={{ left: testCtxMenu.x, top: testCtxMenu.y, minWidth: 195 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            onClick={() => {
              const m = testCtxMenu;
              setTestCtxMenu(null);
              runSuite({ framework: m.framework, targetFile: m.file, testName: m.name });
            }}
          >
            <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ Run '{testCtxMenu.name}'</span>
          </div>
          {testCtxMenu.file && (
            <div
              className="ctx-item"
              onClick={() => {
                const m = testCtxMenu;
                setTestCtxMenu(null);
                if (m.file) onJumpToFile(m.file, m.line || 1);
              }}
            >
              <span>Jump to Source</span>
              <span className="kbd">F4</span>
            </div>
          )}
          <div className="ctx-sep" />
          <div
            className="ctx-item"
            onClick={() => {
              navigator.clipboard?.writeText(testCtxMenu.name).catch(() => {});
              setTestCtxMenu(null);
            }}
          >
            <span>Copy Test Name</span>
          </div>
        </div>
      )}
    </div>
  );
});
