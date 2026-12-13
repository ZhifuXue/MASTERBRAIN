import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain, Check, Columns2, Layers, RotateCcw, Sparkles, StopCircle, Wand2, X,
} from 'lucide-react';
import { streamSSE } from '../../api/client';
import { MonacoDiffView } from './CodeEditor';

export interface InlineEditRange {
  startLine: number;
  endLine: number;
  selectedText: string;
  isInsert: boolean;
}

interface InlineAiOverlayProps {
  open: boolean;
  filePath: string;
  fileRelPath: string;
  fullFileContent: string;
  language: string;
  range: InlineEditRange;
  providerId: string;
  workspaceRoot: string;
  theme: string;
  fontSize: number;
  onClose: () => void;
  onAccept: (newCode: string, range: InlineEditRange) => void;
}

const QUICK_INTENTS = [
  { label: '重构优化', prompt: '重构这段代码，提升可读性、健壮性与执行效率，保持对外行为兼容' },
  { label: '修复 Bug', prompt: '仔细排查并修复这段代码中的潜在 Bug、边界条件或空指针风险' },
  { label: '补全实现', prompt: '根据上下文完整实现当前位置所需的业务逻辑代码' },
  { label: '添加注释', prompt: '为这段代码补充简洁清晰的专业文档注释与关键步骤说明' },
  { label: '加错误处理', prompt: '完善这段代码的异常捕获、参数校验和错误提示处理' },
  { label: '写单测', prompt: '在当前位置生成覆盖正常路径与边界条件的单元测试代码' },
];

function stripCodeFence(raw: string): string {
  let s = raw.trim();
  const fullFence = s.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  if (fullFence) return fullFence[1];
  // While streaming, opening fence may exist without closing fence yet
  if (s.startsWith('```')) {
    const nl = s.indexOf('\n');
    if (nl >= 0) {
      s = s.slice(nl + 1);
      if (s.endsWith('```')) s = s.slice(0, -3).replace(/\n$/, '');
      return s;
    }
  }
  return raw;
}

interface MiniDiffLine {
  kind: 'same' | 'del' | 'add';
  text: string;
}

function computeMiniDiff(origText: string, nextText: string): { lines: MiniDiffLine[]; adds: number; dels: number } {
  const a = origText ? origText.replace(/\r\n/g, '\n').split('\n') : [];
  const b = nextText ? nextText.replace(/\r\n/g, '\n').split('\n') : [];
  if (a.length === 0) {
    return { lines: b.map((t) => ({ kind: 'add', text: t })), adds: b.length, dels: 0 };
  }
  // Simple LCS for inline snippet diff (fast for typical <= 400 line selections)
  if (a.length * b.length > 250000) {
    return {
      lines: [
        ...a.map((t) => ({ kind: 'del' as const, text: t })),
        ...b.map((t) => ({ kind: 'add' as const, text: t })),
      ],
      adds: b.length,
      dels: a.length,
    };
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: MiniDiffLine[] = [];
  let i = 0, j = 0, adds = 0, dels = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: a[i] });
      dels++; i++;
    } else {
      out.push({ kind: 'add', text: b[j] });
      adds++; j++;
    }
  }
  while (i < m) { out.push({ kind: 'del', text: a[i++] }); dels++; }
  while (j < n) { out.push({ kind: 'add', text: b[j++] }); adds++; }
  return { lines: out, adds, dels };
}

export const InlineAiOverlay: React.FC<InlineAiOverlayProps> = ({
  open,
  filePath,
  fileRelPath,
  fullFileContent,
  language,
  range,
  providerId,
  workspaceRoot,
  theme,
  fontSize,
  onClose,
  onAccept,
}) => {
  const [prompt, setPrompt] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [rawOutput, setRawOutput] = useState('');
  const [thinking, setThinking] = useState('');
  const [error, setError] = useState('');
  const [diffMode, setDiffMode] = useState<'unified' | 'split'>('unified');
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setPrompt('');
      setRawOutput('');
      setThinking('');
      setError('');
      setDiffMode('unified');
      setTimeout(() => inputRef.current?.focus(), 40);
    } else {
      abortRef.current?.abort();
    }
  }, [open, range.startLine, range.endLine]);

  const proposedCode = useMemo(() => (rawOutput ? stripCodeFence(rawOutput) : ''), [rawOutput]);
  const miniDiff = useMemo(
    () => (proposedCode ? computeMiniDiff(range.isInsert ? '' : range.selectedText, proposedCode) : null),
    [proposedCode, range.selectedText, range.isInsert],
  );

  // Keyboard shortcuts while inline AI overlay is open (Esc to dismiss, Cmd+Enter to Accept)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        abortRef.current?.abort();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && proposedCode && !streaming) {
        e.preventDefault();
        onAccept(proposedCode, range);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, proposedCode, streaming, range, onAccept, onClose]);

  if (!open) return null;

  const runGenerate = async (instructionOverride?: string) => {
    const instr = (instructionOverride ?? prompt).trim();
    if (!instr || streaming) return;
    if (instructionOverride) setPrompt(instructionOverride);

    setStreaming(true);
    setRawOutput('');
    setThinking('');
    setError('');

    const lines = fullFileContent.replace(/\r\n/g, '\n').split('\n');
    const ctxStart = Math.max(0, range.startLine - 25);
    const ctxEnd = Math.min(lines.length, range.endLine + 25);
    const surrounding = lines.slice(ctxStart, ctxEnd).join('\n');

    const fullInstruction = range.isInsert
      ? `Generate clean ${language} code to INSERT at line ${range.startLine} of "${fileRelPath}".\nInstruction: ${instr}`
      : `Modify lines ${range.startLine}-${range.endLine} of "${fileRelPath}".\nInstruction: ${instr}`;

    const attachments: any[] = [
      { kind: 'file', title: `Surrounding Context (${fileRelPath} L${ctxStart + 1}-L${ctxEnd})`, path: filePath, content: surrounding },
    ];
    if (!range.isInsert && range.selectedText) {
      attachments.push({
        kind: 'selection',
        title: `Target Lines to Replace (L${range.startLine}-L${range.endLine})`,
        path: filePath,
        content: range.selectedText,
      });
    }

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await streamSSE(
        '/api/ai/stream',
        {
          providerId,
          action: 'inline-edit',
          prompt: fullInstruction,
          workspace: workspaceRoot,
          attachments,
        },
        (evt) => {
          if (evt.type === 'thinking') setThinking((p) => p + evt.data);
          else if (evt.type === 'chunk') setRawOutput((p) => p + evt.data);
          else if (evt.type === 'error') setError(evt.data);
        },
        ctrl.signal,
      );
    } catch (e: any) {
      if (e.name !== 'AbortError') setError(e.message || 'AI 生成失败');
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const lineCount = Math.max(1, range.endLine - range.startLine + 1);

  return (
    <div
      style={{
        position: 'absolute',
        top: 12,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'min(780px, calc(100% - 28px))',
        zIndex: 45,
        background: 'var(--bg-panel)',
        border: '1px solid rgba(75,133,247,0.52)',
        borderRadius: 12,
        boxShadow: '0 18px 48px rgba(0,0,0,0.52), 0 0 0 1px rgba(255,255,255,0.06) inset',
        backdropFilter: 'blur(16px)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Bar */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '8px 12px', borderBottom: '1px solid var(--border)',
        background: 'linear-gradient(90deg, rgba(59,124,246,0.14) 0%, rgba(79,192,207,0.05) 100%)',
        gap: 8,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <Sparkles size={14} color="var(--accent-text)" />
          <span style={{ fontWeight: 700, fontSize: 12.5 }}>AI 可视化内联改写</span>
          <span className="pill pill-blue">
            {range.isInsert ? `在 L${range.startLine} 插入代码` : `编辑 L${range.startLine}–L${range.endLine} (${lineCount} 行)`}
          </span>
          <span className="pill" style={{ fontSize: 10 }}>{providerId}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {proposedCode && (
            <div className="segmented">
              <button className={`seg-btn ${diffMode === 'unified' ? 'active' : ''}`} onClick={() => setDiffMode('unified')}>
                <Layers size={11} /> 红绿差异
              </button>
              <button className={`seg-btn ${diffMode === 'split' ? 'active' : ''}`} onClick={() => setDiffMode('split')}>
                <Columns2 size={11} /> 双栏对比
              </button>
            </div>
          )}
          <button className="btn btn-ghost btn-sm" onClick={() => { abortRef.current?.abort(); onClose(); }}>
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Prompt Bar + Quick Intent Chips */}
      <div style={{ padding: '9px 12px', display: 'flex', flexDirection: 'column', gap: 7, borderBottom: proposedCode || thinking || error ? '1px solid var(--border)' : undefined }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            ref={inputRef}
            className="input"
            style={{ flex: 1, height: 32, fontSize: 12.5 }}
            placeholder={range.isInsert ? '描述要在这里生成的代码（如：写一个带超时的 HTTP 重试函数）...' : '描述如何修改选中代码（如：改为异步并发并补充错误处理）...'}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                runGenerate();
              }
            }}
          />
          {streaming ? (
            <button className="btn btn-danger btn-sm" style={{ height: 32 }} onClick={() => abortRef.current?.abort()}>
              <StopCircle size={13} /> 停止
            </button>
          ) : (
            <button className="btn btn-primary btn-sm" style={{ height: 32 }} disabled={!prompt.trim()} onClick={() => runGenerate()}>
              <Wand2 size={13} /> {proposedCode ? '重新生成' : '生成预览'}
            </button>
          )}
        </div>

        {/* 1-Click Quick Visual Intents */}
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>快捷指令:</span>
          {QUICK_INTENTS.map((it) => (
            <button
              key={it.label}
              className="btn btn-ghost btn-sm"
              style={{ height: 21, padding: '0 7px', fontSize: 11, border: '1px solid var(--border)', borderRadius: 99 }}
              disabled={streaming}
              onClick={() => runGenerate(it.prompt)}
            >
              {it.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Thinking Chain (DeepSeek R1 / MiniMax M1 / Doubao Thinking) */}
      {thinking && (
        <details style={{ padding: '6px 12px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', fontSize: 11.5 }}>
          <summary style={{ cursor: 'pointer', color: 'var(--cyan)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
            <Brain size={12} /> 实时思考链 ({thinking.length} 字){streaming && !proposedCode ? ' · 思考中...' : ''}
          </summary>
          <div style={{ marginTop: 5, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', maxHeight: 110, overflow: 'auto', lineHeight: 1.5 }}>
            {thinking}
          </div>
        </details>
      )}

      {error && (
        <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--red)', background: 'rgba(229,83,96,0.12)' }}>
          {error}
        </div>
      )}

      {/* Live Streaming Visual Diff Preview */}
      {(streaming || proposedCode) && (
        <div style={{ display: 'flex', flexDirection: 'column', maxHeight: 360 }}>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '6px 12px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', fontSize: 11.5,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {streaming ? (
                <span className="pill pill-blue">✍️ 正在实时编写代码...</span>
              ) : (
                <span className="pill pill-green">✓ 生成完成，请可视化确认变更</span>
              )}
              {miniDiff && (
                <span className="mono" style={{ fontSize: 11 }}>
                  <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>+{miniDiff.adds}</span>
                  {' / '}
                  <span style={{ color: 'var(--red)', fontWeight: 600 }}>-{miniDiff.dels}</span>
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-sm" disabled={streaming} onClick={() => runGenerate()}>
                <RotateCcw size={11} /> 重试
              </button>
              <button className="btn btn-sm" onClick={() => { abortRef.current?.abort(); onClose(); }}>
                <X size={11} /> 拒绝 (Esc)
              </button>
              <button
                className="btn btn-primary btn-sm"
                disabled={streaming || !proposedCode}
                onClick={() => onAccept(proposedCode, range)}
              >
                <Check size={12} /> 采纳写入 (⌘↵)
              </button>
            </div>
          </div>

          {diffMode === 'split' ? (
            <div style={{ height: 280, minHeight: 220 }}>
              <MonacoDiffView
                original={range.isInsert ? '' : range.selectedText}
                modified={proposedCode}
                language={language}
                theme={theme}
                fontSize={fontSize}
                readOnly
              />
            </div>
          ) : (
            <div className="mono" style={{ overflow: 'auto', maxHeight: 290, background: 'var(--bg-editor)', fontSize: 12, lineHeight: 1.55, padding: '6px 0' }}>
              {(miniDiff?.lines || []).map((ln, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'flex',
                    padding: '0 12px',
                    background: ln.kind === 'add' ? 'rgba(94,194,110,0.16)' : ln.kind === 'del' ? 'rgba(229,83,96,0.16)' : undefined,
                    color: ln.kind === 'add' ? '#9be8a8' : ln.kind === 'del' ? '#f79da6' : 'var(--text-secondary)',
                    whiteSpace: 'pre',
                  }}
                >
                  <span style={{ width: 18, flexShrink: 0, userSelect: 'none', fontWeight: 700, opacity: 0.85 }}>
                    {ln.kind === 'add' ? '+' : ln.kind === 'del' ? '-' : ' '}
                  </span>
                  <span>{ln.text || ' '}</span>
                </div>
              ))}
              {streaming && !proposedCode && (
                <div style={{ padding: '14px 16px', color: 'var(--text-muted)' }}>等待模型输出代码块...</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
