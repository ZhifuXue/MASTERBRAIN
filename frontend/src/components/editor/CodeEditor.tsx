import React, { useEffect, useMemo, useRef, useState } from 'react';
import { initMonaco, monaco, monacoThemeForApp } from '../../editor/monacoSetup';
import { setSemanticHighlighterOptions } from '../../editor/semanticHighlighter';
import { analyzeCodeRoleBlocks, hexToRgba, resolveRoleRules } from '../../editor/roleColorizer';
import { DiagnosticItem, GitBlameLine, GutterNavItem, GutterRunItem, RoleColorRule, SymbolItem } from '../../types';
import { fmtShortcut, isMacPlatform } from '../../utils/platform';
import { InlineAiOverlay, InlineEditRange } from './InlineAiOverlay';

interface CodeEditorProps {
  path: string;
  fileRelPath?: string;
  value: string;
  language: string;
  theme: string;
  keymap?: string;
  aiProviderId?: string;
  workspaceRoot?: string;
  inlineAiSignal?: number;
  gutterRefreshNonce?: number;
  fontSize: number;
  fontFamily?: string;
  lineHeight?: number;
  tabSize: number;
  insertSpaces?: boolean;
  wordWrap?: 'off' | 'on' | 'bounded';
  minimap?: boolean;
  fontLigatures?: boolean;
  stickyScroll?: boolean;
  bracketColorization?: boolean;
  showLineNumbers?: boolean;
  semanticHighlighting?: boolean;
  semanticVarColors?: boolean;
  roleHighlightEnabled?: boolean;
  roleHighlightStyle?: 'gutter' | 'tint' | 'both';
  roleRules?: RoleColorRule[];
  jumpLine?: number;
  jumpCol?: number;
  jumpNonce?: number;
  blameLines?: GitBlameLine[];
  showBlame?: boolean;
  diagnostics?: DiagnosticItem[];
  onChange: (val: string) => void;
  onSave: () => void;
  onCursorChange?: (line: number, col: number, selectedText: string) => void;
  onAIAction?: (action: string, selectedText: string) => void;
  onGoToDefinition?: (word: string, line?: number) => void;
  onGoToImplementation?: (word: string, line?: number) => void;
  onJumpToSymbols?: (targets: SymbolItem[], title: string) => void;
  onFileStructure?: () => void;
  onNavigateBack?: () => void;
  onNavigateForward?: () => void;
  onNextDiagnostic?: (reverse?: boolean) => void;
  onFindUsages?: (word: string) => void;
  onRenameSymbol?: (word: string) => void;
  onExecuteSQL?: (sql: string) => void;
  onToggleBookmark?: (line: number) => void;
  onFormat?: () => void;
  onCompareClipboard?: () => void;
  onToggleBlame?: () => void;
  onOpenCommitDiff?: (hash: string, filePath: string) => void;
  onShowFileDiff?: () => void;
  onShowFileHistory?: () => void;
  onCompareFileRevision?: () => void;
  onScrollChange?: (fraction: number, topLine: number) => void;
  onRunTarget?: (item: GutterRunItem) => void;
  onExecuteInPythonConsole?: (code: string) => void;
  onOpenLocalHistory?: () => void;
  onRevealInProject?: () => void;
  onRevealInOS?: () => void;
  onToggleWordWrap?: () => void;
  onToggleMinimap?: () => void;
  onSendToJoyCode?: (prompt: string) => void;
  onToast?: (msg: string) => void;
}

function formatRelativeAge(unixSec: number): string {
  if (!unixSec || unixSec <= 0) return '';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - unixSec));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  if (diffSec < 86400 * 365) return `${Math.floor(diffSec / (86400 * 30))} 个月前`;
  return `${Math.floor(diffSec / (86400 * 365))} 年前`;
}

function formatExactDate(unixSec: number, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback;
  if (!unixSec || unixSec <= 0) return '';
  const d = new Date(unixSec * 1000);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function cleanExtractedSQL(raw: string): string {
  let s = raw.trim();
  // Strip Python/Java/JS string delimiters if user selected a string literal
  s = s.replace(/^("""|'''|["'`])/, '').replace(/("""|'''|["'`]);?$/, '');
  // Strip simple MyBatis XML tags (<select ...>, </select>, <where>, etc.)
  if (s.includes('<select') || s.includes('<update') || s.includes('<delete') || s.includes('<insert')) {
    s = s.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');
  }
  return s.trim();
}

function toggleIdentifierCase(text: string): string {
  return text.replace(/[A-Za-z][A-Za-z0-9_]*/g, (tok) => {
    if (tok.includes('_')) {
      if (tok === tok.toUpperCase()) return tok.toLowerCase();
      return tok.toLowerCase().replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
    }
    if (/[a-z][A-Z]/.test(tok)) {
      return tok.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    }
    return tok.toUpperCase();
  });
}

export const CodeEditor: React.FC<CodeEditorProps> = ({
  path,
  fileRelPath,
  value,
  language,
  theme,
  keymap = 'intellij-mac',
  aiProviderId = 'deepseek',
  workspaceRoot = '',
  inlineAiSignal,
  gutterRefreshNonce = 0,
  fontSize,
  fontFamily,
  lineHeight,
  tabSize,
  insertSpaces = true,
  wordWrap = 'off',
  minimap = false,
  fontLigatures = true,
  stickyScroll = true,
  bracketColorization = true,
  showLineNumbers = true,
  semanticHighlighting = true,
  semanticVarColors = false,
  roleHighlightEnabled = true,
  roleHighlightStyle = 'both',
  roleRules,
  jumpLine,
  jumpCol,
  jumpNonce,
  blameLines,
  showBlame,
  diagnostics,
  onChange,
  onSave,
  onCursorChange,
  onAIAction,
  onGoToDefinition,
  onGoToImplementation,
  onJumpToSymbols,
  onFileStructure,
  onNavigateBack,
  onNavigateForward,
  onNextDiagnostic,
  onFindUsages,
  onRenameSymbol,
  onExecuteSQL,
  onToggleBookmark,
  onFormat,
  onCompareClipboard,
  onToggleBlame,
  onOpenCommitDiff,
  onShowFileDiff,
  onShowFileHistory,
  onCompareFileRevision,
  onScrollChange,
  onRunTarget,
  onExecuteInPythonConsole,
  onOpenLocalHistory,
  onRevealInProject,
  onRevealInOS,
  onToggleWordWrap,
  onToggleMinimap,
  onSendToJoyCode,
  onToast,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorationsRef = useRef<string[]>([]);
  const aiDecsRef = useRef<string[]>([]);
  const blameLineDecRef = useRef<string[]>([]);
  const gutterNavDecsRef = useRef<string[]>([]);
  const gutterRunDecsRef = useRef<string[]>([]);
  const roleDecsRef = useRef<string[]>([]);
  const cmdHoverDecRef = useRef<string[]>([]);
  const jumpFlashDecRef = useRef<string[]>([]);
  const jumpFlashTimerRef = useRef<number | null>(null);
  const gutterNavRef = useRef<Map<number, GutterNavItem>>(new Map());
  const gutterRunRef = useRef<Map<number, GutterRunItem>>(new Map());
  const [gutterNavItems, setGutterNavItems] = useState<GutterNavItem[]>([]);
  const [gutterRunItems, setGutterRunItems] = useState<GutterRunItem[]>([]);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [inlineAiRange, setInlineAiRange] = useState<InlineEditRange>({ startLine: 1, endLine: 1, selectedText: '', isInsert: true });

  // Line-click Git Blame popover, Gutter menu, JetBrains Code Area menu, Quick-Fix & Generate popups
  const [cachedBlame, setCachedBlame] = useState<GitBlameLine[]>([]);
  const [blameLoading, setBlameLoading] = useState(false);
  const [blameError, setBlameError] = useState('');
  const [copiedHash, setCopiedHash] = useState(false);
  const [blamePopover, setBlamePopover] = useState<{ line: number; top: number; left: number } | null>(null);
  const [gutterCtxMenu, setGutterCtxMenu] = useState<{ line: number; x: number; y: number } | null>(null);
  const [editorCtxMenu, setEditorCtxMenu] = useState<{ line: number; col: number; word: string; selectedText: string; x: number; y: number; flipLeft: boolean } | null>(null);
  const [quickFixPopup, setQuickFixPopup] = useState<{ line: number; x: number; y: number; fixes: any[]; loading: boolean } | null>(null);
  const [generatePopup, setGeneratePopup] = useState<{ line: number; x: number; y: number } | null>(null);
  const [blameScrollTop, setBlameScrollTop] = useState(0);
  const [blameLineHeight, setBlameLineHeight] = useState(20);

  useEffect(() => {
    setCachedBlame(blameLines && blameLines.length > 0 ? blameLines : []);
    setBlamePopover(null);
    setGutterCtxMenu(null);
    setEditorCtxMenu(null);
    setQuickFixPopup(null);
    setGeneratePopup(null);
    setBlameScrollTop(0);
    setBlameError('');
    gutterNavRef.current = new Map();
    gutterRunRef.current = new Map();
    setGutterNavItems([]);
    setGutterRunItems([]);
  }, [path]);

  // Fetch IntelliJ-style ↓/↑ nav badges AND green ▶ clickable Gutter Run icons
  useEffect(() => {
    const cleanPath = (path || '').replace(/#split$/, '');
    const supportedLangs = new Set(['java', 'kotlin', 'groovy', 'typescript', 'javascript', 'python', 'rust', 'go', 'xml', 'json']);
    if (!cleanPath || !supportedLangs.has((language || '').toLowerCase())) {
      gutterNavRef.current = new Map();
      gutterRunRef.current = new Map();
      setGutterNavItems([]);
      setGutterRunItems([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const { api } = await import('../../api/client');
        const [navItems, runItems] = await Promise.all([
          api<GutterNavItem[]>(`/api/symbols/gutter-nav?path=${encodeURIComponent(cleanPath)}`).catch(() => []),
          api<GutterRunItem[]>(`/api/symbols/gutter-run?path=${encodeURIComponent(cleanPath)}`).catch(() => []),
        ]);
        if (cancelled) return;
        const navList = Array.isArray(navItems) ? navItems : [];
        const navMap = new Map<number, GutterNavItem>();
        for (const it of navList) navMap.set(it.line, it);
        gutterNavRef.current = navMap;
        setGutterNavItems(navList);

        const runList = Array.isArray(runItems) ? runItems : [];
        const runMap = new Map<number, GutterRunItem>();
        for (const it of runList) runMap.set(it.line, it);
        gutterRunRef.current = runMap;
        setGutterRunItems(runList);
      } catch {
        if (!cancelled) {
          gutterNavRef.current = new Map();
          gutterRunRef.current = new Map();
          setGutterNavItems([]);
          setGutterRunItems([]);
        }
      }
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [path, language, workspaceRoot, gutterRefreshNonce]);

  useEffect(() => {
    if (blameLines && blameLines.length > 0) {
      setCachedBlame(blameLines);
    }
  }, [blameLines]);

  const loadFullFileBlame = async () => {
    try {
      const { api } = await import('../../api/client');
      const targetPath = fileRelPath || path;
      if (!targetPath) return;
      const rows = await api<GitBlameLine[]>(`/api/git/blame?path=${encodeURIComponent(targetPath)}`);
      if (Array.isArray(rows)) {
        setCachedBlame(rows);
      }
    } catch (e: any) {
      setBlameError(e?.message || '当前文件尚未纳入 Git 仓库');
    }
  };

  const fetchBlameForLine = async (lineNumber: number, topPx: number, leftPx: number) => {
    setGutterCtxMenu(null);
    setEditorCtxMenu(null);
    setBlamePopover({ line: lineNumber, top: topPx, left: leftPx });
    setCopiedHash(false);
    setBlameError('');
    setBlameLoading(true);
    try {
      const { api } = await import('../../api/client');
      const targetPath = fileRelPath || path;
      const rows = await api<GitBlameLine[]>(`/api/git/blame?path=${encodeURIComponent(targetPath)}`);
      if (Array.isArray(rows)) {
        setCachedBlame(rows);
      }
    } catch (e: any) {
      setBlameError(e?.message || '当前文件尚未纳入 Git 仓库');
    } finally {
      setBlameLoading(false);
    }
  };

  const openGutterMenuAt = (lineNumber: number, clientX: number, clientY: number) => {
    const menuW = 258;
    const menuH = 290;
    const clampedX = Math.max(8, Math.min(clientX, window.innerWidth - menuW - 8));
    const clampedY = Math.max(8, Math.min(clientY, window.innerHeight - menuH - 8));
    setBlamePopover(null);
    setEditorCtxMenu(null);
    setQuickFixPopup(null);
    setGeneratePopup(null);
    setGutterCtxMenu({ line: Math.max(1, lineNumber), x: clampedX, y: clampedY });
  };

  const openEditorCodeMenuAt = (line: number, col: number, word: string, selectedText: string, clientX: number, clientY: number) => {
    const menuW = 264;
    const menuH = 440;
    const clampedX = Math.max(8, Math.min(clientX, window.innerWidth - menuW - 8));
    const clampedY = Math.max(8, Math.min(clientY, window.innerHeight - menuH - 8));
    const flipLeft = clampedX + menuW + 225 > window.innerWidth;
    setBlamePopover(null);
    setGutterCtxMenu(null);
    setQuickFixPopup(null);
    setGeneratePopup(null);
    setEditorCtxMenu({ line, col, word, selectedText, x: clampedX, y: clampedY, flipLeft });
  };

  const runOptimizeImports = async () => {
    const ed = editorRef.current;
    if (!ed) return;
    try {
      const { api } = await import('../../api/client');
      const res = await api<any>('/api/workspace/code-action', {
        method: 'POST',
        body: JSON.stringify({ action: 'optimize-imports', path, language, content: ed.getValue() }),
      });
      if (res?.content && res.content !== ed.getValue()) {
        ed.setValue(res.content);
        onToast?.(res.removedCount > 0 ? `已优化导入（移除 ${res.removedCount} 个未使用导入）` : '已整理并排序导入');
      } else {
        onToast?.('导入已是最佳状态');
      }
    } catch (e: any) {
      onToast?.(`Optimize Imports 失败: ${e?.message || e}`);
    }
  };

  const openQuickFixAtCursor = async (customX?: number, customY?: number) => {
    const ed = editorRef.current;
    if (!ed) return;
    const pos = ed.getPosition() || { lineNumber: 1, column: 1 };
    const rect = containerRef.current?.getBoundingClientRect();
    const scrolled = ed.getScrolledVisiblePosition(pos);
    const x = Math.max(12, Math.min(customX ?? ((rect?.left || 100) + (scrolled?.left || 60)), window.innerWidth - 340));
    const y = Math.max(12, Math.min(customY ?? ((rect?.top || 100) + (scrolled?.top || 40) + 22), window.innerHeight - 260));
    setEditorCtxMenu(null);
    setGeneratePopup(null);
    setQuickFixPopup({ line: pos.lineNumber, x, y, fixes: [], loading: true });
    try {
      const { api } = await import('../../api/client');
      const res = await api<any>('/api/workspace/code-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'quick-fixes',
          path,
          language,
          content: ed.getValue(),
          line: pos.lineNumber,
          diagnostics: diagnostics || [],
        }),
      });
      setQuickFixPopup({ line: pos.lineNumber, x, y, fixes: res?.fixes || [], loading: false });
    } catch {
      setQuickFixPopup({ line: pos.lineNumber, x, y, fixes: [], loading: false });
    }
  };

  const openGeneratePopupAtCursor = (customX?: number, customY?: number) => {
    const ed = editorRef.current;
    if (!ed) return;
    const pos = ed.getPosition() || { lineNumber: 1, column: 1 };
    const rect = containerRef.current?.getBoundingClientRect();
    const scrolled = ed.getScrolledVisiblePosition(pos);
    const x = Math.max(12, Math.min(customX ?? ((rect?.left || 100) + (scrolled?.left || 60)), window.innerWidth - 280));
    const y = Math.max(12, Math.min(customY ?? ((rect?.top || 100) + (scrolled?.top || 40) + 22), window.innerHeight - 240));
    setEditorCtxMenu(null);
    setQuickFixPopup(null);
    setGeneratePopup({ line: pos.lineNumber, x, y });
  };

  const applyCodeGenerate = async (kind: string) => {
    const ed = editorRef.current;
    if (!ed) return;
    const line = generatePopup?.line || ed.getPosition()?.lineNumber || 1;
    setGeneratePopup(null);
    try {
      const { api } = await import('../../api/client');
      const res = await api<any>('/api/workspace/code-action', {
        method: 'POST',
        body: JSON.stringify({ action: 'generate', path, language, content: ed.getValue(), line, kind }),
      });
      if (res?.content) {
        ed.setValue(res.content);
        if (res.line) {
          ed.revealLineInCenter(res.line);
          ed.setPosition({ lineNumber: res.line, column: 1 });
        }
        onToast?.(`已生成 ${kind}`);
      }
    } catch (e: any) {
      onToast?.(`生成失败: ${e?.message || e}`);
    }
  };

  const runExtractCodeAction = async (kind: 'extract-variable' | 'extract-method') => {
    const ed = editorRef.current;
    if (!ed) return;
    const sel = ed.getSelection();
    if (!sel || sel.isEmpty()) {
      onToast?.('请先选中需要提取的表达式或代码块');
      return;
    }
    try {
      const { api } = await import('../../api/client');
      const res = await api<any>('/api/workspace/code-action', {
        method: 'POST',
        body: JSON.stringify({
          action: kind,
          path,
          language,
          content: ed.getValue(),
          line: sel.startLineNumber,
          endLine: sel.endLineNumber,
          startCol: sel.startColumn,
          endCol: sel.endColumn,
          name: kind === 'extract-variable' ? 'extractedVal' : 'extractedHelper',
        }),
      });
      if (res?.content) {
        ed.setValue(res.content);
        onToast?.(kind === 'extract-variable' ? '已提取局部变量 (extractedVal)' : '已提取方法 (extractedHelper)');
      }
    } catch (e: any) {
      onToast?.(`提取失败: ${e?.message || e}`);
    }
  };

  useEffect(() => {
    const onGlobalClose = (ev: Event) => {
      const src = (ev as CustomEvent)?.detail?.source;
      if (src !== 'editor') {
        setGutterCtxMenu(null);
        setEditorCtxMenu(null);
        setQuickFixPopup(null);
        setGeneratePopup(null);
      }
    };
    window.addEventListener('mb:close-menus', onGlobalClose);
    return () => window.removeEventListener('mb:close-menus', onGlobalClose);
  }, []);

  useEffect(() => {
    if (!gutterCtxMenu && !editorCtxMenu && !blamePopover && !quickFixPopup && !generatePopup) return;
    if (gutterCtxMenu || editorCtxMenu) {
      window.dispatchEvent(new CustomEvent('mb:close-menus', { detail: { source: 'editor' } }));
    }
    const onDocClick = () => {
      setGutterCtxMenu(null);
      setEditorCtxMenu(null);
      setQuickFixPopup(null);
      setGeneratePopup(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setGutterCtxMenu(null);
        setEditorCtxMenu(null);
        setBlamePopover(null);
        setQuickFixPopup(null);
        setGeneratePopup(null);
      }
    };
    window.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [gutterCtxMenu, editorCtxMenu, blamePopover, quickFixPopup, generatePopup]);

  const openInlineAiAtEditor = (ed?: monaco.editor.ICodeEditor | null) => {
    const editor = ed || editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    const sel = editor.getSelection();
    const pos = editor.getPosition();
    if (!model) return;
    if (sel && !sel.isEmpty()) {
      const startLine = sel.startLineNumber;
      const endLine = sel.endColumn === 1 && sel.endLineNumber > startLine ? sel.endLineNumber - 1 : sel.endLineNumber;
      const fullRange = new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine));
      setInlineAiRange({
        startLine,
        endLine,
        selectedText: model.getValueInRange(fullRange),
        isInsert: false,
      });
    } else {
      const ln = pos?.lineNumber || 1;
      setInlineAiRange({
        startLine: ln,
        endLine: ln,
        selectedText: '',
        isInsert: true,
      });
    }
    setInlineAiOpen(true);
  };

  const callbacksRef = useRef({
    onChange, onSave, onCursorChange, onAIAction, onGoToDefinition, onGoToImplementation,
    onJumpToSymbols, onFileStructure, onNavigateBack, onNavigateForward, onNextDiagnostic, onFindUsages, onRenameSymbol, onExecuteSQL,
    onToggleBookmark, onFormat, onCompareClipboard, onToggleBlame, onOpenCommitDiff,
    onScrollChange, onRunTarget, onExecuteInPythonConsole, language, keymap, openInlineAiAtEditor,
    fetchBlameForLine, openGutterMenuAt, openEditorCodeMenuAt, runOptimizeImports, openQuickFixAtCursor, openGeneratePopupAtCursor,
  });
  callbacksRef.current = {
    onChange, onSave, onCursorChange, onAIAction, onGoToDefinition, onGoToImplementation,
    onJumpToSymbols, onFileStructure, onNavigateBack, onNavigateForward, onNextDiagnostic, onFindUsages, onRenameSymbol, onExecuteSQL,
    onToggleBookmark, onFormat, onCompareClipboard, onToggleBlame, onOpenCommitDiff,
    onScrollChange, onRunTarget, onExecuteInPythonConsole, language, keymap, openInlineAiAtEditor,
    fetchBlameForLine, openGutterMenuAt, openEditorCodeMenuAt, runOptimizeImports, openQuickFixAtCursor, openGeneratePopupAtCursor,
  };
  const [blameReady, setBlameReady] = useState(false);

  const resolvedFont = fontFamily && fontFamily.trim()
    ? `${fontFamily}, "JetBrains Mono", "Fira Code", Menlo, Consolas, monospace`
    : '"JetBrains Mono", "Fira Code", "SF Mono", Menlo, Consolas, monospace';

  useEffect(() => {
    initMonaco();
    if (!containerRef.current) return;

    const ed = monaco.editor.create(containerRef.current, {
      value,
      language: language || 'plaintext',
      theme: monacoThemeForApp(theme),
      fontSize: fontSize || 13,
      fontFamily: resolvedFont,
      lineHeight: lineHeight && lineHeight > 0 ? Math.round((fontSize || 13) * lineHeight) : 0,
      fontLigatures,
      tabSize: tabSize || 4,
      insertSpaces,
      wordWrap,
      automaticLayout: true,
      colorDecorators: true,
      contextmenu: false,
      minimap: { enabled: minimap, maxColumn: 90 },
      stickyScroll: { enabled: stickyScroll },
      lineNumbers: showLineNumbers ? 'on' : 'off',
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      bracketPairColorization: { enabled: bracketColorization },
      'semanticHighlighting.enabled': semanticHighlighting,
      renderWhitespace: 'selection',
      cursorBlinking: 'smooth',
      folding: true,
      glyphMargin: true,
      padding: { top: 8, bottom: 16 },
    });
    editorRef.current = ed;

    ed.onDidScrollChange(() => {
      if (!callbacksRef.current.onScrollChange) return;
      const scrollTop = ed.getScrollTop();
      const maxScroll = Math.max(1, ed.getScrollHeight() - ed.getLayoutInfo().height);
      const frac = Math.min(1, Math.max(0, scrollTop / maxScroll));
      const ranges = ed.getVisibleRanges();
      const topLine = ranges[0]?.startLineNumber || 1;
      callbacksRef.current.onScrollChange(frac, topLine);
    });

    // Ctrl/Cmd+S save
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      callbacksRef.current.onSave();
    });

    // Override Monaco's built-in Outdent/Indent (Cmd+[/]) so IntelliJ Navigate Back/Forward NEVER mutates code!
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.BracketLeft, () => {
      if (callbacksRef.current.keymap === 'intellij-mac' || (isMacPlatform() && callbacksRef.current.keymap !== 'vscode')) {
        callbacksRef.current.onNavigateBack?.();
      } else {
        ed.trigger('keyboard', 'editor.action.outdentLines', null);
      }
    });
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.BracketRight, () => {
      if (callbacksRef.current.keymap === 'intellij-mac' || (isMacPlatform() && callbacksRef.current.keymap !== 'vscode')) {
        callbacksRef.current.onNavigateForward?.();
      } else {
        ed.trigger('keyboard', 'editor.action.indentLines', null);
      }
    });
    // IntelliJ Navigate Back / Forward (⌘⌥←/→ on macOS, Ctrl+Alt+Left/Right on Windows/Linux)
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.LeftArrow, () => {
      callbacksRef.current.onNavigateBack?.();
    });
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.RightArrow, () => {
      callbacksRef.current.onNavigateForward?.();
    });

    // Cmd/Ctrl+Alt+L IntelliJ Reformat Code
    ed.addAction({
      id: 'jetlite.formatDocument',
      label: `Reformat Code (IntelliJ ${fmtShortcut('⌘⌥L')})`,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyL],
      contextMenuGroupId: '1_modification',
      run: () => callbacksRef.current.onFormat?.(),
    });

    ed.addAction({
      id: 'jetlite.compareClipboard',
      label: 'Compare With Clipboard (IntelliJ)',
      contextMenuGroupId: 'navigation',
      run: () => callbacksRef.current.onCompareClipboard?.(),
    });

    ed.addAction({
      id: 'jetlite.toggleGitBlame',
      label: 'Git: Annotate with Git Blame (显示行修改人/时间)',
      contextMenuGroupId: 'navigation',
      run: () => callbacksRef.current.onToggleBlame?.(),
    });

    // F12 / Cmd+B IntelliJ Go to Declaration or Usages
    ed.addAction({
      id: 'jetlite.gotoDefinition',
      label: `Go to Declaration or Usages (IntelliJ ${fmtShortcut('⌘B')} / ${fmtShortcut('⌘+Click')})`,
      keybindings: [monaco.KeyCode.F12, monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.1,
      run: (editor) => {
        const pos = editor.getPosition();
        const model = editor.getModel();
        if (!pos || !model) return;
        const w = model.getWordAtPosition(pos);
        if (w?.word) callbacksRef.current.onGoToDefinition?.(w.word, pos.lineNumber);
      },
    });

    // Cmd+Alt+B / Ctrl+Alt+B IntelliJ Go to Implementation(s)
    ed.addAction({
      id: 'jetlite.gotoImplementation',
      label: `Go to Implementation(s) / 跳转到实现 (IntelliJ ${fmtShortcut('⌘⌥B')} / ${fmtShortcut('⌘⌥+Click')})`,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyB],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.2,
      run: (editor) => {
        const pos = editor.getPosition();
        const model = editor.getModel();
        if (!pos || !model) return;
        const w = model.getWordAtPosition(pos);
        if (w?.word) callbacksRef.current.onGoToImplementation?.(w.word, pos.lineNumber);
      },
    });

    // Cmd+U / Ctrl+U IntelliJ Go to Super Method / Super Class
    ed.addAction({
      id: 'jetlite.gotoSuper',
      label: `Go to Super Method / Interface / 跳转到父接口 (IntelliJ ${fmtShortcut('⌘U')})`,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyU],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.3,
      run: (editor) => {
        const pos = editor.getPosition();
        if (!pos) return;
        const nav = gutterNavRef.current.get(pos.lineNumber);
        if (nav && nav.direction === 'super' && nav.targets.length > 0) {
          callbacksRef.current.onJumpToSymbols?.(nav.targets, `Go to Super of "${nav.symbol}" (${nav.targets.length})`);
          return;
        }
        // Fallback: jump to class-level super if cursor is inside class body
        for (const it of gutterNavRef.current.values()) {
          if (it.direction === 'super' && it.targets.length > 0) {
            callbacksRef.current.onJumpToSymbols?.(it.targets, `Go to Super of "${it.symbol}" (${it.targets.length})`);
            return;
          }
        }
      },
    });

    // Cmd+F12 / Ctrl+F12 IntelliJ File Structure Popup
    ed.addAction({
      id: 'jetlite.fileStructure',
      label: `File Structure Popup (IntelliJ ${fmtShortcut('⌘F12')})`,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.F12],
      contextMenuGroupId: 'navigation',
      run: () => callbacksRef.current.onFileStructure?.(),
    });

    // Alt+F7 (IntelliJ) / Ctrl+Shift+G (Eclipse) Find Usages
    ed.addAction({
      id: 'jetlite.findUsages',
      label: 'Find Usages Across Project (Alt+F7 / Ctrl+Shift+G)',
      keybindings: [
        monaco.KeyMod.Alt | monaco.KeyCode.F7,
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyG,
      ],
      contextMenuGroupId: 'navigation',
      run: (editor) => {
        const pos = editor.getPosition();
        const model = editor.getModel();
        if (!pos || !model) return;
        const w = model.getWordAtPosition(pos);
        if (w?.word) callbacksRef.current.onFindUsages?.(w.word);
      },
    });

    // Shift+F6 (IntelliJ) / Alt+Shift+R (Eclipse) Safe Rename Symbol
    ed.addAction({
      id: 'jetlite.renameSymbol',
      label: 'Rename Symbol Across Project... (Shift+F6 / Alt+Shift+R)',
      keybindings: [
        monaco.KeyMod.Shift | monaco.KeyCode.F6,
        monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyR,
      ],
      contextMenuGroupId: '1_modification',
      run: (editor) => {
        const pos = editor.getPosition();
        const model = editor.getModel();
        if (!pos || !model) return;
        const w = model.getWordAtPosition(pos);
        if (w?.word) callbacksRef.current.onRenameSymbol?.(w.word);
      },
    });

    // Keymap-aware F2 / Shift+F2: Next/Prev Highlighted Error in IntelliJ, Rename in VS Code
    ed.addAction({
      id: 'jetlite.f2Smart',
      label: 'Next Error (IntelliJ F2) / Rename (VS Code F2)',
      keybindings: [monaco.KeyCode.F2],
      run: (editor) => {
        if (callbacksRef.current.keymap === 'vscode') {
          const pos = editor.getPosition();
          const model = editor.getModel();
          const w = pos && model ? model.getWordAtPosition(pos) : null;
          if (w?.word) callbacksRef.current.onRenameSymbol?.(w.word);
        } else {
          callbacksRef.current.onNextDiagnostic?.(false);
        }
      },
    });
    ed.addAction({
      id: 'jetlite.prevError',
      label: 'Previous Highlighted Error (IntelliJ Shift+F2)',
      keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F2],
      run: () => callbacksRef.current.onNextDiagnostic?.(true),
    });

    // Database Fusion: Execute Selected SQL (or current SQL statement) directly in Active DB
    ed.addAction({
      id: 'jetlite.executeSQL',
      label: 'Database: Execute SQL in Active Connection',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter],
      contextMenuGroupId: '1_modification',
      run: (editor) => {
        const sel = editor.getSelection();
        const model = editor.getModel();
        if (!model) return;
        let raw = sel && !sel.isEmpty() ? model.getValueInRange(sel) : '';
        if (!raw.trim()) {
          const full = model.getValue();
          const pos = editor.getPosition();
          if (pos) {
            const offset = model.getOffsetAt(pos);
            const before = full.lastIndexOf(';', Math.max(0, offset - 1));
            const after = full.indexOf(';', offset);
            raw = full.slice(before >= 0 ? before + 1 : 0, after >= 0 ? after + 1 : full.length);
          } else {
            raw = full;
          }
        }
        const cleaned = cleanExtractedSQL(raw);
        if (cleaned) callbacksRef.current.onExecuteSQL?.(cleaned);
      },
    });

    // Everyday Code Utilities: Toggle Case (camelCase <-> snake_case) & Sort Lines
    ed.addAction({
      id: 'jetlite.toggleCase',
      label: 'Transform Case (camelCase ↔ snake_case)',
      contextMenuGroupId: '1_modification',
      run: (editor) => {
        const sel = editor.getSelection();
        const model = editor.getModel();
        if (!sel || !model || sel.isEmpty()) return;
        const next = toggleIdentifierCase(model.getValueInRange(sel));
        editor.executeEdits('jetlite.toggleCase', [{ range: sel, text: next }]);
      },
    });

    ed.addAction({
      id: 'jetlite.sortLines',
      label: 'Sort Selected Lines (A → Z)',
      contextMenuGroupId: '1_modification',
      run: (editor) => {
        const sel = editor.getSelection();
        const model = editor.getModel();
        if (!sel || !model) return;
        const startLine = sel.startLineNumber;
        const endLine = sel.endLineNumber;
        if (endLine <= startLine) return;
        const range = new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine));
        const sorted = model.getValueInRange(range).split('\n').sort((a, b) => a.localeCompare(b)).join('\n');
        editor.executeEdits('jetlite.sortLines', [{ range, text: sorted }]);
      },
    });

    // Toggle Bookmark (F11)
    ed.addAction({
      id: 'jetlite.toggleBookmark',
      label: 'Add Bookmark at Current Line',
      keybindings: [monaco.KeyCode.F11],
      contextMenuGroupId: 'navigation',
      run: (editor) => {
        const pos = editor.getPosition();
        if (pos) callbacksRef.current.onToggleBookmark?.(pos.lineNumber);
      },
    });

    // AI Context Menu Actions + Cursor/Antigravity-style Inline AI Edit (Cmd+I / Ctrl+I)
    ed.addAction({
      id: 'jetlite.ai.inlineEdit',
      label: `✨ AI: 可视化内联改写 / 生成代码 (${fmtShortcut('⌘I')})`,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 0,
      run: (editor) => {
        callbacksRef.current.openInlineAiAtEditor(editor);
      },
    });
    const aiActions = [
      { id: 'explain', label: 'AI: Explain Code' },
      { id: 'refactor', label: 'AI: Refactor & Visual Diff' },
      { id: 'bugs', label: 'AI: Find Bugs & Security Issues' },
      { id: 'tests', label: 'AI: Generate Unit Tests' },
    ];
    for (const a of aiActions) {
      ed.addAction({
        id: `jetlite.ai.${a.id}`,
        label: a.label,
        contextMenuGroupId: '1_modification',
        run: (editor) => {
          const sel = editor.getSelection();
          const model = editor.getModel();
          const txt = sel && model ? model.getValueInRange(sel) : '';
          callbacksRef.current.onAIAction?.(a.id, txt || model?.getValue() || '');
        },
      });
    }

    // Alt+Enter JetBrains Context Actions / Quick Fixes
    ed.addAction({
      id: 'jetlite.quickFixes',
      label: 'Show Context Actions / Quick Fixes (Alt+Enter)',
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Enter],
      run: () => callbacksRef.current.openQuickFixAtCursor(),
    });
    // Ctrl+Alt+O JetBrains Optimize Imports
    ed.addAction({
      id: 'jetlite.optimizeImports',
      label: `Optimize Imports (${fmtShortcut('⌃⌥O')})`,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyO],
      run: () => callbacksRef.current.runOptimizeImports(),
    });
    // Alt+Insert Generate Code Popup
    ed.addAction({
      id: 'jetlite.generateCode',
      label: 'Generate... (Alt+Insert)',
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Insert],
      run: () => callbacksRef.current.openGeneratePopupAtCursor(),
    });
    // Alt+Shift+E PyCharm Execute Selection in Python Console
    ed.addAction({
      id: 'jetlite.execPythonConsole',
      label: `Execute Selection in Python Console (${fmtShortcut('⌥⇧E')})`,
      keybindings: [monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyE],
      run: (editor) => {
        const model = editor.getModel();
        const sel = editor.getSelection();
        if (!model) return;
        let snippet = sel && !sel.isEmpty() ? model.getValueInRange(sel) : '';
        if (!snippet.trim()) {
          const pos = editor.getPosition();
          snippet = pos ? model.getLineContent(pos.lineNumber) : '';
        }
        if (snippet.trim()) callbacksRef.current.onExecuteInPythonConsole?.(snippet);
      },
    });

    const d1 = ed.onDidChangeModelContent(() => {
      callbacksRef.current.onChange(ed.getValue());
    });

    const d2 = ed.onDidChangeCursorSelection(() => {
      const pos = ed.getPosition();
      const sel = ed.getSelection();
      const model = ed.getModel();
      const txt = sel && model ? model.getValueInRange(sel) : '';
      if (pos) callbacksRef.current.onCursorChange?.(pos.lineNumber, pos.column, txt);
    });

    // 1. Clicking ▶ or ↓/↑ glyph icon in Gutter Glyph Margin -> Run Target OR Go to Implementation / Super!
    // 2. Clicking Gutter Line Number -> Instant Git Blame Popover Card!
    // 3. Cmd+Alt+Click -> Go to Implementation(s); Cmd+Click -> Go to Declaration / Implementation / Usages!
    const d3 = ed.onMouseDown((e) => {
      const t = e.target.type;

      if (e.event.leftButton && t === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position) {
        const ln = e.target.position.lineNumber;
        const runItem = gutterRunRef.current.get(ln);
        if (runItem && callbacksRef.current.onRunTarget) {
          setBlamePopover(null);
          callbacksRef.current.onRunTarget(runItem);
          return;
        }
        const nav = gutterNavRef.current.get(ln);
        if (nav && nav.targets.length > 0) {
          setBlamePopover(null);
          const title =
            nav.direction === 'implementations'
              ? `Choose Implementation of "${nav.symbol}" (${nav.targets.length})`
              : `Go to Super Declaration of "${nav.symbol}" (${nav.targets.length})`;
          callbacksRef.current.onJumpToSymbols?.(nav.targets, title);
          return;
        }
      }

      const isGutterClick =
        t === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS ||
        t === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        t === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS;

      if (e.event.leftButton && isGutterClick && e.target.position) {
        const ln = e.target.position.lineNumber;
        const layout = ed.getLayoutInfo();
        const hostH = containerRef.current?.clientHeight || 500;
        const rawTop = ed.getTopForLineNumber(ln) - ed.getScrollTop();
        const clampedTop = Math.max(8, Math.min(hostH - 165, rawTop - 6));
        const leftPx = Math.max(54, (layout?.contentLeft || 60) + 6);
        callbacksRef.current.fetchBlameForLine(ln, clampedTop, leftPx);
        return;
      }

      // Dismiss popovers & menus on normal content click
      setBlamePopover(null);
      setGutterCtxMenu(null);
      setEditorCtxMenu(null);
      setQuickFixPopup(null);
      setGeneratePopup(null);

      if ((e.event.metaKey || e.event.ctrlKey) && e.event.leftButton && e.target.position) {
        const model = ed.getModel();
        if (!model) return;
        const w = model.getWordAtPosition(e.target.position);
        if (w?.word) {
          if (e.event.altKey) {
            callbacksRef.current.onGoToImplementation?.(w.word, e.target.position.lineNumber);
          } else {
            callbacksRef.current.onGoToDefinition?.(w.word, e.target.position.lineNumber);
          }
        }
      }
    });

    // Authentic JetBrains Gutter & Editor Code Right-Click Context Menus
    const dCtx = ed.onContextMenu((e) => {
      e.event.preventDefault();
      e.event.stopPropagation();
      const t = e.target.type;
      const domEl = e.event.browserEvent?.target as HTMLElement | null;
      const isGutter =
        t === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS ||
        t === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        t === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS ||
        Boolean(domEl?.closest?.('.margin, .margin-view-overlays, .line-numbers, .glyph-margin'));
      const pos = e.target.position || ed.getPosition() || { lineNumber: 1, column: 1 };
      if (isGutter) {
        callbacksRef.current.openGutterMenuAt(pos.lineNumber, e.event.posx, e.event.posy);
      } else {
        const model = ed.getModel();
        const sel = ed.getSelection();
        const selectedText = sel && model && !sel.isEmpty() ? model.getValueInRange(sel) : '';
        const w = model ? model.getWordAtPosition(pos) : null;
        callbacksRef.current.openEditorCodeMenuAt(pos.lineNumber, pos.column, w?.word || '', selectedText, e.event.posx, e.event.posy);
      }
    });

    // Silky IntelliJ Cmd/Ctrl-Hover Symbol Link Underline
    const clearCmdHover = () => {
      if (cmdHoverDecRef.current.length > 0) {
        cmdHoverDecRef.current = ed.deltaDecorations(cmdHoverDecRef.current, []);
      }
    };
    const dMove = ed.onMouseMove((e) => {
      if (
        (e.event.metaKey || e.event.ctrlKey) &&
        e.target.type === monaco.editor.MouseTargetType.CONTENT_TEXT &&
        e.target.position
      ) {
        const model = ed.getModel();
        const w = model?.getWordAtPosition(e.target.position);
        if (w?.word) {
          const ln = e.target.position.lineNumber;
          cmdHoverDecRef.current = ed.deltaDecorations(cmdHoverDecRef.current, [
            {
              range: new monaco.Range(ln, w.startColumn, ln, w.endColumn),
              options: {
                inlineClassName: 'mb-cmd-hover-link',
                hoverMessage: {
                  value: `\`${w.word}\` — **${fmtShortcut('⌘+Click')}** 跳转定义 · **${fmtShortcut('⌘⌥+Click')}** 跳转实现`,
                },
              },
            },
          ]);
          return;
        }
      }
      clearCmdHover();
    });
    const dLeave = ed.onMouseLeave(() => clearCmdHover());
    const onModKeyUp = (ev: KeyboardEvent) => {
      if (ev.key === 'Meta' || ev.key === 'Control') clearCmdHover();
    };
    window.addEventListener('keyup', onModKeyUp);
    window.addEventListener('blur', clearCmdHover);

    setBlameLineHeight(ed.getOption(monaco.editor.EditorOption.lineHeight) || 20);
    setBlameScrollTop(ed.getScrollTop());

    const d4 = ed.onDidScrollChange((ev) => {
      if (ev.scrollTopChanged) {
        setBlameScrollTop(ev.scrollTop);
      }
      if (ev.scrollTopChanged || ev.scrollLeftChanged) {
        setBlamePopover((prev) => (prev ? null : prev));
        setGutterCtxMenu((prev) => (prev ? null : prev));
        setEditorCtxMenu((prev) => (prev ? null : prev));
      }
    });

    const dConf = ed.onDidChangeConfiguration(() => {
      setBlameLineHeight(ed.getOption(monaco.editor.EditorOption.lineHeight) || 20);
    });

    setBlameReady(true);

    return () => {
      window.removeEventListener('keyup', onModKeyUp);
      window.removeEventListener('blur', clearCmdHover);
      if (jumpFlashTimerRef.current) {
        window.clearTimeout(jumpFlashTimerRef.current);
        jumpFlashTimerRef.current = null;
      }
      decorationsRef.current = [];
      blameLineDecRef.current = [];
      aiDecsRef.current = [];
      gutterNavDecsRef.current = [];
      gutterRunDecsRef.current = [];
      cmdHoverDecRef.current = [];
      jumpFlashDecRef.current = [];
      d1.dispose();
      d2.dispose();
      d3.dispose();
      dCtx.dispose();
      dMove.dispose();
      dLeave.dispose();
      d4.dispose();
      dConf.dispose();
      ed.dispose();
      editorRef.current = null;
    };
  }, [path]);

  // Highlight clicked line when Git Blame popover is open
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    if (!blamePopover) {
      blameLineDecRef.current = ed.deltaDecorations(blameLineDecRef.current, []);
      return;
    }
    blameLineDecRef.current = ed.deltaDecorations(blameLineDecRef.current, [
      {
        range: new monaco.Range(blamePopover.line, 1, blamePopover.line, 1),
        options: {
          isWholeLine: true,
          className: 'git-blame-selected-line',
          linesDecorationsClassName: 'git-blame-selected-gutter',
        },
      },
    ]);
  }, [blamePopover]);

  // Open Inline AI bar when triggered externally (e.g. Editor Breadcrumb "AI Edit (⌘I)" button)
  useEffect(() => {
    if (inlineAiSignal && inlineAiSignal > 0) {
      openInlineAiAtEditor();
    }
  }, [inlineAiSignal]);

  // Luminous cobalt highlight on lines currently targeted by Inline AI Edit
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    if (!inlineAiOpen) {
      aiDecsRef.current = ed.deltaDecorations(aiDecsRef.current, []);
      return;
    }
    aiDecsRef.current = ed.deltaDecorations(aiDecsRef.current, [{
      range: new monaco.Range(inlineAiRange.startLine, 1, inlineAiRange.endLine, 1),
      options: {
        isWholeLine: true,
        className: 'ai-edit-target-line',
        linesDecorationsClassName: 'ai-edit-target-gutter',
      },
    }]);
    ed.revealLineInCenter(inlineAiRange.startLine);
  }, [inlineAiOpen, inlineAiRange]);

  const handleAcceptInlineAi = (newCode: string, target: InlineEditRange) => {
    const ed = editorRef.current;
    const model = ed?.getModel();
    if (!ed || !model) {
      setInlineAiOpen(false);
      return;
    }
    const addedLinesCount = newCode.replace(/\r\n/g, '\n').split('\n').length;
    if (target.isInsert) {
      const col = model.getLineMaxColumn(target.startLine);
      const curLineText = model.getLineContent(target.startLine);
      const insertText = curLineText.trim() ? `\n${newCode}` : newCode;
      const insertStartLine = curLineText.trim() ? target.startLine + 1 : target.startLine;
      ed.executeEdits('jetlite-ai-inline', [{
        range: new monaco.Range(target.startLine, col, target.startLine, col),
        text: insertText,
        forceMoveMarkers: true,
      }]);
      setInlineAiOpen(false);
      aiDecsRef.current = ed.deltaDecorations(aiDecsRef.current, [{
        range: new monaco.Range(insertStartLine, 1, insertStartLine + addedLinesCount - 1, 1),
        options: { isWholeLine: true, className: 'ai-edit-applied-line', linesDecorationsClassName: 'ai-edit-applied-gutter' },
      }]);
    } else {
      const endCol = model.getLineMaxColumn(Math.min(target.endLine, model.getLineCount()));
      ed.executeEdits('jetlite-ai-inline', [{
        range: new monaco.Range(target.startLine, 1, target.endLine, endCol),
        text: newCode,
        forceMoveMarkers: true,
      }]);
      setInlineAiOpen(false);
      aiDecsRef.current = ed.deltaDecorations(aiDecsRef.current, [{
        range: new monaco.Range(target.startLine, 1, target.startLine + addedLinesCount - 1, 1),
        options: { isWholeLine: true, className: 'ai-edit-applied-line', linesDecorationsClassName: 'ai-edit-applied-gutter' },
      }]);
    }
    ed.focus();
    setTimeout(() => {
      if (editorRef.current) {
        aiDecsRef.current = editorRef.current.deltaDecorations(aiDecsRef.current, []);
      }
    }, 2600);
  };

  // Apply real-time diagnostic markers (red/yellow squiggles) into Monaco!
  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (!model) return;
    const markers: monaco.editor.IMarkerData[] = (diagnostics || []).map((d) => ({
      startLineNumber: Math.max(1, d.line),
      endLineNumber: Math.max(1, d.line),
      startColumn: Math.max(1, d.column || 1),
      endColumn: Math.max(2, (d.column || 1) + 12),
      message: `${d.message}${d.code ? ` [${d.code}]` : ''} (${d.source})`,
      severity:
        d.severity === 'error'
          ? monaco.MarkerSeverity.Error
          : d.severity === 'warning'
            ? monaco.MarkerSeverity.Warning
            : monaco.MarkerSeverity.Info,
    }));
    monaco.editor.setModelMarkers(model, 'jetlite-diagnostics', markers);
  }, [diagnostics, blameReady]);

  // Sync external content changes (e.g. reload or AI Diff Apply)
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    if (ed.getValue() !== value) {
      const pos = ed.getPosition();
      ed.setValue(value);
      if (pos) ed.setPosition(pos);
    }
  }, [value]);

  // Sync language / theme / font
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const model = ed.getModel();
    if (model && language) monaco.editor.setModelLanguage(model, language);
  }, [language]);

  useEffect(() => {
    monaco.editor.setTheme(monacoThemeForApp(theme));
  }, [theme]);

  useEffect(() => {
    editorRef.current?.updateOptions({
      fontSize,
      fontFamily: resolvedFont,
      lineHeight: lineHeight && lineHeight > 0 ? Math.round((fontSize || 13) * lineHeight) : 0,
      fontLigatures,
      tabSize,
      insertSpaces,
      wordWrap,
      minimap: { enabled: minimap, maxColumn: 90 },
      stickyScroll: { enabled: stickyScroll },
      lineNumbers: showLineNumbers ? 'on' : 'off',
      bracketPairColorization: { enabled: bracketColorization },
      'semanticHighlighting.enabled': semanticHighlighting,
    });
    setSemanticHighlighterOptions({ enabled: semanticHighlighting, varColors: semanticVarColors });
  }, [fontSize, resolvedFont, lineHeight, fontLigatures, tabSize, insertSpaces, wordWrap, minimap, stickyScroll, showLineNumbers, bracketColorization, semanticHighlighting, semanticVarColors]);

  useEffect(() => {
    const ed = editorRef.current;
    if (ed && jumpLine && jumpLine > 0) {
      const model = ed.getModel();
      const maxLine = model ? model.getLineCount() : jumpLine;
      const safeLine = Math.min(Math.max(1, jumpLine), Math.max(1, maxLine));
      const maxCol = model ? model.getLineMaxColumn(safeLine) : 1;
      const smartCol = model ? (model.getLineFirstNonWhitespaceColumn(safeLine) || 1) : 1;
      const targetCol = jumpCol && jumpCol > 0 ? Math.min(Math.max(1, jumpCol), maxCol) : smartCol;
      ed.revealLineInCenter(safeLine, monaco.editor.ScrollType.Smooth);
      ed.setPosition({ lineNumber: safeLine, column: targetCol });
      ed.focus();
      if (jumpFlashTimerRef.current) {
        window.clearTimeout(jumpFlashTimerRef.current);
      }
      jumpFlashDecRef.current = ed.deltaDecorations(jumpFlashDecRef.current, [
        {
          range: new monaco.Range(safeLine, 1, safeLine, 1),
          options: {
            isWholeLine: true,
            className: 'mb-jump-flash-line',
            linesDecorationsClassName: 'mb-jump-flash-gutter',
          },
        },
      ]);
      jumpFlashTimerRef.current = window.setTimeout(() => {
        if (editorRef.current) {
          jumpFlashDecRef.current = editorRef.current.deltaDecorations(jumpFlashDecRef.current, []);
        }
        jumpFlashTimerRef.current = null;
      }, 1300);
    }
  }, [jumpLine, jumpCol, jumpNonce, blameReady]);

  // Inline Git Blame (Annotate) gutter/end-of-line decorations
  const activeBlameRows = blameLines && blameLines.length > 0 ? blameLines : cachedBlame;

  // Ensure turning on full-file Git Blame from any entry point always loads blame rows
  useEffect(() => {
    if (showBlame && activeBlameRows.length === 0) {
      loadFullFileBlame();
    }
  }, [showBlame, path]);

  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !blameReady) return;
    if (!showBlame || !activeBlameRows || activeBlameRows.length === 0) {
      decorationsRef.current = ed.deltaDecorations(decorationsRef.current, []);
      return;
    }
    const model = ed.getModel();
    const maxLines = model ? model.getLineCount() : 0;
    const decs: monaco.editor.IModelDeltaDecoration[] = activeBlameRows
      .filter((b) => b.line >= 1 && (maxLines === 0 || b.line <= maxLines))
      .map((b) => {
        const d = new Date(b.time * 1000);
        const dateStr = b.dateStr ? b.dateStr.slice(0, 10) : (isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10));
        const endCol = model ? model.getLineMaxColumn(b.line) : 1;
        return {
          range: new monaco.Range(b.line, endCol, b.line, endCol),
          options: {
            isWholeLine: false,
            showIfCollapsed: true,
            after: {
              content: `   ${b.hash} · ${b.author} (${dateStr}) · ${b.summary.slice(0, 48)}`,
              inlineClassName: 'git-blame-inline',
              cursorStops: monaco.editor.InjectedTextCursorStops.None,
            },
          },
        };
      });
    decorationsRef.current = ed.deltaDecorations(decorationsRef.current, decs);
  }, [activeBlameRows, showBlame, blameReady, path]);

  // IntelliJ-style ↓ (Implementations) & ↑ (Super) clickable glyph-margin icons
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !blameReady) return;
    if (!gutterNavItems || gutterNavItems.length === 0) {
      gutterNavDecsRef.current = ed.deltaDecorations(gutterNavDecsRef.current, []);
      return;
    }
    const model = ed.getModel();
    const maxLine = model ? model.getLineCount() : 0;
    const decs: monaco.editor.IModelDeltaDecoration[] = gutterNavItems
      .filter((it) => it.line >= 1 && (maxLine === 0 || it.line <= maxLine))
      .map((it) => ({
        range: new monaco.Range(it.line, 1, it.line, 1),
        options: {
          isWholeLine: false,
          glyphMarginClassName: it.direction === 'implementations' ? 'mb-gutter-impl-down' : 'mb-gutter-impl-up',
          glyphMarginHoverMessage: {
            value: `**${it.direction === 'implementations' ? '↓' : '↑'} ${it.tooltip}**`,
          },
        },
      }));
    gutterNavDecsRef.current = ed.deltaDecorations(gutterNavDecsRef.current, decs);
  }, [gutterNavItems, blameReady, path]);

  // PyCharm / IntelliJ / WebStorm clickable green ▶ Play Gutter Run Icons
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !blameReady) return;
    if (!gutterRunItems || gutterRunItems.length === 0) {
      gutterRunDecsRef.current = ed.deltaDecorations(gutterRunDecsRef.current, []);
      return;
    }
    const model = ed.getModel();
    const maxLine = model ? model.getLineCount() : 0;
    const decs: monaco.editor.IModelDeltaDecoration[] = gutterRunItems
      .filter((it) => it.line >= 1 && (maxLine === 0 || it.line <= maxLine))
      .map((it) => ({
        range: new monaco.Range(it.line, 1, it.line, 1),
        options: {
          isWholeLine: false,
          glyphMarginClassName: 'mb-gutter-run-play',
          glyphMarginHoverMessage: {
            value: `**▶ ${it.label}**`,
          },
        },
      }));
    gutterRunDecsRef.current = ed.deltaDecorations(gutterRunDecsRef.current, decs);
  }, [gutterRunItems, blameReady, path]);

  // Architectural / Functional Role Code Coloring (API / Service / DAO-SQL / Config / Test / UI + custom rules)
  const resolvedRoleRules = useMemo(() => resolveRoleRules(roleRules), [roleRules]);
  const roleBlocks = useMemo(() => {
    if (!roleHighlightEnabled) return [];
    return analyzeCodeRoleBlocks(value || '', language || '', fileRelPath || path, resolvedRoleRules);
  }, [roleHighlightEnabled, value, language, fileRelPath, path, resolvedRoleRules]);

  const roleCss = useMemo(() => {
    const isLight = theme === 'intellij-light';
    return resolvedRoleRules.map((r) => {
      const safeId = r.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const tintAlpha = isLight ? 0.06 : 0.055;
      return `.mb-role-bar-${safeId} { border-left: 3px solid ${r.color} !important; margin-left: 1px; } .mb-role-tint-${safeId} { background: ${hexToRgba(r.color, tintAlpha)} !important; }`;
    }).join('\n');
  }, [resolvedRoleRules, theme]);

  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !blameReady) return;
    if (!roleHighlightEnabled || roleBlocks.length === 0) {
      roleDecsRef.current = ed.deltaDecorations(roleDecsRef.current, []);
      return;
    }
    const model = ed.getModel();
    const maxLine = model ? model.getLineCount() : 0;
    const useBar = roleHighlightStyle === 'gutter' || roleHighlightStyle === 'both';
    const useTint = roleHighlightStyle === 'tint' || roleHighlightStyle === 'both';
    const decs: monaco.editor.IModelDeltaDecoration[] = roleBlocks
      .filter((b) => b.startLine >= 1 && (maxLine === 0 || b.startLine <= maxLine))
      .map((b) => {
        const safeId = b.roleId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const endLine = maxLine > 0 ? Math.min(b.endLine, maxLine) : b.endLine;
        return {
          range: new monaco.Range(b.startLine, 1, Math.max(b.startLine, endLine), 1),
          options: {
            isWholeLine: true,
            linesDecorationsClassName: useBar ? `mb-role-bar-${safeId}` : undefined,
            className: useTint ? `mb-role-tint-${safeId}` : undefined,
            hoverMessage: { value: `**职能着色 · ${b.roleName}**` },
          },
        };
      });
    roleDecsRef.current = ed.deltaDecorations(roleDecsRef.current, decs);
  }, [roleBlocks, roleHighlightEnabled, roleHighlightStyle, blameReady, path]);

  const activeLineBlame = blamePopover
    ? activeBlameRows.find((r) => r.line === blamePopover.line) || null
    : null;

  const gutterMenuNav = gutterCtxMenu ? gutterNavRef.current.get(gutterCtxMenu.line) || null : null;
  const gutterMenuRun = gutterCtxMenu ? gutterRunRef.current.get(gutterCtxMenu.line) || null : null;

  const blameStripeColor = (hash: string, uncommitted?: boolean) => {
    if (uncommitted || !hash || hash === 'local') return 'rgba(221, 176, 86, 0.55)';
    const palette = [
      'rgba(53, 116, 240, 0.55)',
      'rgba(88, 201, 138, 0.5)',
      'rgba(167, 139, 250, 0.5)',
      'rgba(86, 168, 245, 0.5)',
      'rgba(217, 141, 78, 0.5)',
    ];
    let sum = 0;
    for (let i = 0; i < hash.length; i++) sum = (sum * 31 + hash.charCodeAt(i)) >>> 0;
    return palette[sum % palette.length];
  };

  const handleContainerContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement | null;
    const isGutterDom = Boolean(el?.closest?.('.margin, .margin-view-overlays, .line-numbers, .glyph-margin'));
    const ed = editorRef.current;
    if (!ed) return;
    e.preventDefault();
    e.stopPropagation();
    const hit = ed.getTargetAtClientPoint(e.clientX, e.clientY);
    if (isGutterDom) {
      const parsedFromNum = el?.classList?.contains('line-numbers') ? parseInt((el.textContent || '').trim(), 10) : NaN;
      const ln = hit?.position?.lineNumber || (!isNaN(parsedFromNum) && parsedFromNum > 0 ? parsedFromNum : ed.getPosition()?.lineNumber || 1);
      openGutterMenuAt(ln, e.clientX, e.clientY);
      return;
    }
    const pos = hit?.position || ed.getPosition() || { lineNumber: 1, column: 1 };
    const model = ed.getModel();
    const sel = ed.getSelection();
    const selectedText = sel && model && !sel.isEmpty() ? model.getValueInRange(sel) : '';
    const w = model ? model.getWordAtPosition(pos) : null;
    openEditorCodeMenuAt(pos.lineNumber, pos.column, w?.word || '', selectedText, e.clientX, e.clientY);
  };

  return (
    <div data-role-blocks-count={roleBlocks.length} style={{ width: '100%', height: '100%', position: 'relative', display: 'flex', overflow: 'hidden' }}>
      <style>{`
        ${roleCss}
        .git-blame-inline { color: var(--text-muted) !important; font-style: italic; opacity: 0.78; font-size: 11px; }
        .git-blame-selected-line { background: rgba(53, 116, 240, 0.12) !important; }
        .git-blame-selected-gutter { border-left: 3px solid #3574f0; margin-left: 2px; }
        .git-blame-gutter-col {
          width: 176px;
          flex-shrink: 0;
          height: 100%;
          overflow: hidden;
          position: relative;
          background: var(--bg-panel);
          border-right: 1px solid var(--border);
          font-family: var(--font-mono);
          font-size: 10.5px;
          color: var(--text-secondary);
          user-select: none;
        }
        .git-blame-gutter-row {
          position: absolute;
          left: 0;
          right: 0;
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 0 7px 0 8px;
          cursor: pointer;
          white-space: nowrap;
          overflow: hidden;
          border-left: 3px solid transparent;
          transition: background 0.08s;
        }
        .git-blame-gutter-row:hover {
          background: var(--bg-hover);
          color: var(--text-bright);
        }
        .monaco-editor .margin-view-overlays .line-numbers { cursor: pointer !important; }
        .monaco-editor .margin-view-overlays .line-numbers:hover { color: var(--accent-text) !important; font-weight: 600; }
        .ai-edit-target-line { background: rgba(53, 116, 240, 0.16) !important; }
        .ai-edit-target-gutter { border-left: 3px solid #3574f0; margin-left: 2px; }
        .ai-edit-applied-line { background: rgba(63, 178, 115, 0.2) !important; transition: background 0.4s ease; }
        .ai-edit-applied-gutter { border-left: 3px solid #3fb273; margin-left: 2px; }
        .mb-gutter-impl-down, .mb-gutter-impl-up, .mb-gutter-run-play {
          cursor: pointer !important;
          display: flex !important;
          align-items: center;
          justify-content: center;
        }
        .mb-gutter-run-play::before {
          content: '▶';
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 15px;
          height: 15px;
          border-radius: 4px;
          font-size: 9px;
          font-weight: 700;
          line-height: 1;
          padding-left: 1px;
          color: #4ade80;
          background: rgba(63, 178, 115, 0.16);
          border: 1px solid rgba(74, 222, 128, 0.48);
          transition: transform 0.12s ease, background 0.12s ease;
        }
        .mb-gutter-run-play:hover::before {
          background: rgba(63, 178, 115, 0.32);
          transform: scale(1.1);
        }
        .mb-gutter-impl-down::before {
          content: '↓';
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 15px;
          height: 15px;
          border-radius: 4px;
          font-size: 11px;
          font-weight: 700;
          line-height: 1;
          color: #58c98a;
          background: rgba(63, 178, 115, 0.14);
          border: 1px solid rgba(88, 201, 138, 0.42);
          transition: transform 0.12s ease, background 0.12s ease;
        }
        .mb-gutter-impl-down:hover::before {
          background: rgba(63, 178, 115, 0.28);
          transform: scale(1.08);
        }
        .mb-gutter-impl-up::before {
          content: '↑';
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 15px;
          height: 15px;
          border-radius: 4px;
          font-size: 11px;
          font-weight: 700;
          line-height: 1;
          color: #70a5ff;
          background: rgba(53, 116, 240, 0.15);
          border: 1px solid rgba(112, 165, 255, 0.44);
          transition: transform 0.12s ease, background 0.12s ease;
        }
        .mb-gutter-impl-up:hover::before {
          background: rgba(53, 116, 240, 0.28);
          transform: scale(1.08);
        }
      `}</style>

      {/* Authentic IntelliJ Left-Side Git Blame Annotation Gutter Column */}
      {showBlame && (
        <div
          className="git-blame-gutter-col"
          data-testid="git-blame-gutter-column"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const relY = e.clientY - e.currentTarget.getBoundingClientRect().top + blameScrollTop - 8;
            const ln = Math.max(1, Math.floor(relY / Math.max(14, blameLineHeight)) + 1);
            openGutterMenuAt(ln, e.clientX, e.clientY);
          }}
        >
          {activeBlameRows.map((b, idx) => {
            const topPx = 8 + (b.line - 1) * blameLineHeight - blameScrollTop;
            if (topPx < -blameLineHeight || topPx > 1400) return null;
            const prev = idx > 0 ? activeBlameRows[idx - 1] : null;
            const sameCommitAsPrev = Boolean(prev && prev.hash === b.hash && prev.line === b.line - 1);
            const dateShort = b.dateStr
              ? b.dateStr.slice(2, 10)
              : (b.time > 0 ? new Date(b.time * 1000).toISOString().slice(2, 10) : 'local');
            return (
              <div
                key={`bg-${b.line}`}
                className="git-blame-gutter-row"
                data-testid="git-blame-gutter-row"
                style={{
                  top: topPx,
                  height: blameLineHeight,
                  borderLeftColor: blameStripeColor(b.hash, b.uncommitted),
                }}
                title={`${b.hash} · ${b.author} (${b.dateStr || dateShort})\n${b.summary}`}
                onClick={(e) => {
                  e.stopPropagation();
                  const hostH = containerRef.current?.clientHeight || 500;
                  const totalW = (containerRef.current?.parentElement?.clientWidth || 600);
                  const clampedTop = Math.max(8, Math.min(hostH - 165, topPx - 6));
                  const clampedLeft = Math.max(12, Math.min(184, totalW - 350));
                  fetchBlameForLine(b.line, clampedTop, clampedLeft);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openGutterMenuAt(b.line, e.clientX, e.clientY);
                }}
              >
                {!sameCommitAsPrev ? (
                  <>
                    <span style={{ color: 'var(--text-muted)', flexShrink: 0, fontSize: 10 }}>{dateShort}</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', color: b.uncommitted ? 'var(--yellow)' : 'var(--text-secondary)' }}>
                      {b.author}
                    </span>
                  </>
                ) : (
                  <span style={{ color: 'var(--text-muted)', opacity: 0.35 }}>·</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div
        ref={containerRef}
        onContextMenuCapture={handleContainerContextMenu}
        style={{ flex: 1, minWidth: 0, height: '100%' }}
      />

      {/* Authentic IntelliJ Gutter Right-Click Context Menu (Annotate with Git Blame, Bookmarks, Nav) */}
      {gutterCtxMenu && (
        <div
          className="context-menu"
          data-testid="editor-gutter-context-menu"
          style={{ left: gutterCtxMenu.x, top: gutterCtxMenu.y, minWidth: 242 }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            data-testid="gutter-ctx-annotate-blame"
            onClick={() => {
              const turningOn = !showBlame;
              setGutterCtxMenu(null);
              if (turningOn) loadFullFileBlame();
              onToggleBlame?.();
            }}
          >
            <span>{showBlame ? '✓ 关闭全文件 Git Blame (Close Annotate)' : 'Annotate with Git Blame (显示全文件 Blame)'}</span>
          </div>
          <div
            className="ctx-item"
            data-testid="gutter-ctx-line-blame"
            onClick={() => {
              const ln = gutterCtxMenu.line;
              const ed = editorRef.current;
              const layout = ed?.getLayoutInfo();
              const hostH = containerRef.current?.clientHeight || 500;
              const totalW = containerRef.current?.parentElement?.clientWidth || 600;
              const rawTop = ed ? ed.getTopForLineNumber(ln) - ed.getScrollTop() : 40;
              const clampedTop = Math.max(8, Math.min(hostH - 165, rawTop - 6));
              const preferredLeft = (showBlame ? 176 : 0) + Math.max(54, (layout?.contentLeft || 60) + 6);
              const leftPx = Math.max(12, Math.min(preferredLeft, totalW - 350));
              fetchBlameForLine(ln, clampedTop, leftPx);
            }}
          >
            <span>查看第 {gutterCtxMenu.line} 行 Git Blame 详情</span>
          </div>
          {(onShowFileDiff || onShowFileHistory || onCompareFileRevision) && <div className="ctx-sep" />}
          {onShowFileDiff && (
            <div
              className="ctx-item"
              data-testid="gutter-ctx-show-diff"
              onClick={() => {
                setGutterCtxMenu(null);
                onShowFileDiff();
              }}
            >
              <span>Show Diff (当前文件差异)</span>
            </div>
          )}
          {onShowFileHistory && (
            <div
              className="ctx-item"
              data-testid="gutter-ctx-show-history"
              onClick={() => {
                setGutterCtxMenu(null);
                onShowFileHistory();
              }}
            >
              <span>Show History (当前文件历史)</span>
            </div>
          )}
          {onCompareFileRevision && (
            <div
              className="ctx-item"
              data-testid="gutter-ctx-compare-rev"
              onClick={() => {
                setGutterCtxMenu(null);
                onCompareFileRevision();
              }}
            >
              <span>Compare with Revision...</span>
            </div>
          )}
          {gutterMenuNav && gutterMenuNav.targets.length > 0 && (
            <>
              <div className="ctx-sep" />
              <div
                className="ctx-item"
                data-testid="gutter-ctx-nav"
                onClick={() => {
                  const nav = gutterMenuNav;
                  setGutterCtxMenu(null);
                  const title =
                    nav.direction === 'implementations'
                      ? `Choose Implementation of "${nav.symbol}" (${nav.targets.length})`
                      : `Go to Super Declaration of "${nav.symbol}" (${nav.targets.length})`;
                  onJumpToSymbols?.(nav.targets, title);
                }}
              >
                <span>
                  {gutterMenuNav.direction === 'implementations' ? '↓ 跳转到实现' : '↑ 跳转到父接口'} ({gutterMenuNav.symbol})
                </span>
              </div>
            </>
          )}
          {gutterMenuRun && onRunTarget && (
            <>
              <div className="ctx-sep" />
              <div
                className="ctx-item"
                data-testid="gutter-ctx-run"
                onClick={() => {
                  const target = gutterMenuRun;
                  setGutterCtxMenu(null);
                  onRunTarget(target);
                }}
              >
                <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ {gutterMenuRun.label}</span>
              </div>
            </>
          )}
          <div className="ctx-sep" />
          <div
            className="ctx-item"
            data-testid="gutter-ctx-bookmark"
            onClick={() => {
              const ln = gutterCtxMenu.line;
              setGutterCtxMenu(null);
              onToggleBookmark?.(ln);
            }}
          >
            <span>添加书签 (Line {gutterCtxMenu.line})</span>
            <span className="kbd">F11</span>
          </div>
          <div
            className="ctx-item"
            data-testid="gutter-ctx-copy-ref"
            onClick={() => {
              const refText = `${fileRelPath || path}:${gutterCtxMenu.line}`;
              setGutterCtxMenu(null);
              navigator.clipboard?.writeText(refText).catch(() => {});
            }}
          >
            <span>复制位置引用 ({(fileRelPath || path).split(/[\\/]/).pop()}:{gutterCtxMenu.line})</span>
          </div>
          {(onToggleWordWrap || onToggleMinimap) && <div className="ctx-sep" />}
          {onToggleWordWrap && (
            <div className="ctx-item" onClick={() => { setGutterCtxMenu(null); onToggleWordWrap(); }}>
              <span>{wordWrap === 'on' ? '✓ ' : ''}Soft-Wrap (自动换行)</span>
            </div>
          )}
          {onToggleMinimap && (
            <div className="ctx-item" onClick={() => { setGutterCtxMenu(null); onToggleMinimap(); }}>
              <span>{minimap ? '✓ ' : ''}Show Minimap (显示代码缩略图)</span>
            </div>
          )}
        </div>
      )}

      {/* Authentic JetBrains (IntelliJ + PyCharm + WebStorm) Editor Code Right-Click Context Menu */}
      {editorCtxMenu && (() => {
        const subCls = editorCtxMenu.flipLeft ? 'ctx-submenu ctx-submenu-left' : 'ctx-submenu';
        const lineRun = gutterRunRef.current.get(editorCtxMenu.line) || gutterRunItems[0] || null;
        const isPy = language === 'python' || path.endsWith('.py');
        const isSQL = language === 'sql' || path.endsWith('.sql') || /\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(editorCtxMenu.selectedText);
        return (
          <div
            className="context-menu"
            data-testid="editor-context-menu"
            style={{ left: editorCtxMenu.x, top: editorCtxMenu.y, minWidth: 256 }}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div
              className="ctx-item"
              data-testid="editor-ctx-quick-fixes"
              onClick={() => openQuickFixAtCursor(editorCtxMenu.x, editorCtxMenu.y)}
            >
              <span style={{ fontWeight: 600, color: 'var(--yellow)' }}>💡 Show Context Actions</span>
              <span className="kbd">⌥↵</span>
            </div>
            <div className="ctx-sep" />

            {/* Cut / Copy / Paste */}
            <div
              className="ctx-item"
              onClick={() => {
                const ed = editorRef.current;
                setEditorCtxMenu(null);
                if (ed) {
                  ed.focus();
                  const sel = ed.getSelection();
                  const txt = sel && ed.getModel() ? ed.getModel()!.getValueInRange(sel) : '';
                  if (txt) {
                    navigator.clipboard?.writeText(txt).catch(() => {});
                    ed.executeEdits('ctx-cut', [{ range: sel!, text: '' }]);
                  }
                }
              }}
            >
              <span>Cut</span><span className="kbd">{fmtShortcut('⌘X')}</span>
            </div>
            <div
              className="ctx-item"
              onClick={() => {
                const ed = editorRef.current;
                setEditorCtxMenu(null);
                if (ed) {
                  const sel = ed.getSelection();
                  const txt = sel && ed.getModel() && !sel.isEmpty()
                    ? ed.getModel()!.getValueInRange(sel)
                    : ed.getModel()?.getLineContent(editorCtxMenu.line) || '';
                  if (txt) navigator.clipboard?.writeText(txt).catch(() => {});
                }
              }}
            >
              <span>Copy</span><span className="kbd">{fmtShortcut('⌘C')}</span>
            </div>
            <div
              className="ctx-item"
              onClick={async () => {
                const ed = editorRef.current;
                setEditorCtxMenu(null);
                try {
                  const txt = await navigator.clipboard.readText();
                  if (ed && txt) {
                    const sel = ed.getSelection();
                    if (sel) ed.executeEdits('ctx-paste', [{ range: sel, text: txt }]);
                  }
                } catch {}
              }}
            >
              <span>Paste</span><span className="kbd">{fmtShortcut('⌘V')}</span>
            </div>

            {/* Copy Path / Reference ▸ */}
            <div className="ctx-submenu-wrap" data-testid="editor-ctx-copy-path">
              <div className="ctx-item">
                <span>Copy Path / Reference</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(path).catch(() => {}); setEditorCtxMenu(null); onToast?.('已复制绝对路径'); }}>
                  <span>Absolute Path</span>
                </div>
                <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(fileRelPath || path).catch(() => {}); setEditorCtxMenu(null); onToast?.('已复制相对路径'); }}>
                  <span>Path From Content Root</span>
                </div>
                <div className="ctx-item" onClick={() => { navigator.clipboard?.writeText(`${fileRelPath || path}:${editorCtxMenu.line}`).catch(() => {}); setEditorCtxMenu(null); onToast?.('已复制行号引用'); }}>
                  <span>Copy Reference ({(fileRelPath || path).split(/[\\/]/).pop()}:{editorCtxMenu.line})</span>
                </div>
              </div>
            </div>

            <div className="ctx-sep" />

            {/* Go To ▸ */}
            <div className="ctx-submenu-wrap" data-testid="editor-ctx-goto">
              <div className="ctx-item">
                <span>Go To</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                <div className="ctx-item" onClick={() => { const w = editorCtxMenu.word; const ln = editorCtxMenu.line; setEditorCtxMenu(null); if (w) onGoToDefinition?.(w, ln); }}>
                  <span>Declaration or Usages</span><span className="kbd">{fmtShortcut('⌘B')}</span>
                </div>
                <div className="ctx-item" onClick={() => { const w = editorCtxMenu.word; const ln = editorCtxMenu.line; setEditorCtxMenu(null); if (w) onGoToImplementation?.(w, ln); }}>
                  <span>Implementation(s)</span><span className="kbd">{fmtShortcut('⌘⌥B')}</span>
                </div>
                <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onFileStructure?.(); }}>
                  <span>File Structure</span><span className="kbd">{fmtShortcut('⌘F12')}</span>
                </div>
                <div className="ctx-sep" />
                <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onNavigateBack?.(); }}>
                  <span>Back</span><span className="kbd">{fmtShortcut('⌘⌥←')}</span>
                </div>
                <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onNavigateForward?.(); }}>
                  <span>Forward</span><span className="kbd">{fmtShortcut('⌘⌥→')}</span>
                </div>
              </div>
            </div>
            <div
              className="ctx-item"
              data-testid="editor-ctx-find-usages"
              onClick={() => { const w = editorCtxMenu.word; setEditorCtxMenu(null); if (w) onFindUsages?.(w); }}
            >
              <span>Find Usages{editorCtxMenu.word ? ` (${editorCtxMenu.word})` : ''}</span>
              <span className="kbd">⌥F7</span>
            </div>

            {/* Refactor ▸ */}
            <div className="ctx-submenu-wrap" data-testid="editor-ctx-refactor">
              <div className="ctx-item">
                <span>Refactor</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                <div className="ctx-item" onClick={() => { const w = editorCtxMenu.word; setEditorCtxMenu(null); if (w) onRenameSymbol?.(w); }}>
                  <span>Rename...</span><span className="kbd">⇧F6</span>
                </div>
                <div className="ctx-item" data-testid="editor-ctx-extract-var" onClick={() => { setEditorCtxMenu(null); runExtractCodeAction('extract-variable'); }}>
                  <span>Extract Variable...</span><span className="kbd">{fmtShortcut('⌘⌥V')}</span>
                </div>
                <div className="ctx-item" data-testid="editor-ctx-extract-method" onClick={() => { setEditorCtxMenu(null); runExtractCodeAction('extract-method'); }}>
                  <span>Extract Method...</span><span className="kbd">{fmtShortcut('⌘⌥M')}</span>
                </div>
                <div className="ctx-sep" />
                <div className="ctx-item" data-testid="editor-ctx-optimize-imports" onClick={() => { setEditorCtxMenu(null); runOptimizeImports(); }}>
                  <span>Optimize Imports</span><span className="kbd">{fmtShortcut('⌃⌥O')}</span>
                </div>
                <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onFormat?.(); }}>
                  <span>Reformat Code</span><span className="kbd">{fmtShortcut('⌘⌥L')}</span>
                </div>
                <div className="ctx-item" onClick={() => {
                  const ed = editorRef.current;
                  setEditorCtxMenu(null);
                  if (ed) {
                    const sel = ed.getSelection();
                    const model = ed.getModel();
                    if (sel && model && !sel.isEmpty()) {
                      ed.executeEdits('ctx-case', [{ range: sel, text: toggleIdentifierCase(model.getValueInRange(sel)) }]);
                    }
                  }
                }}>
                  <span>Toggle Case (camel ↔ snake)</span>
                </div>
              </div>
            </div>

            <div
              className="ctx-item"
              data-testid="editor-ctx-generate"
              onClick={() => openGeneratePopupAtCursor(editorCtxMenu.x, editorCtxMenu.y)}
            >
              <span>Generate...</span><span className="kbd">⌥Ins</span>
            </div>

            {/* Contextual Run / PyCharm Console / SQL */}
            {(lineRun || isPy || isSQL) && <div className="ctx-sep" />}
            {lineRun && onRunTarget && (
              <div
                className="ctx-item"
                data-testid="editor-ctx-run-target"
                onClick={() => { setEditorCtxMenu(null); onRunTarget(lineRun); }}
              >
                <span style={{ color: 'var(--green-bright)', fontWeight: 600 }}>▶ {lineRun.label}</span>
              </div>
            )}
            {isPy && onExecuteInPythonConsole && (
              <div
                className="ctx-item"
                data-testid="editor-ctx-py-console"
                onClick={() => {
                  const ed = editorRef.current;
                  const snippet = editorCtxMenu.selectedText.trim() || ed?.getModel()?.getLineContent(editorCtxMenu.line) || '';
                  setEditorCtxMenu(null);
                  if (snippet.trim()) onExecuteInPythonConsole(snippet);
                }}
              >
                <span style={{ color: 'var(--cyan)' }}>Execute Selection in Python Console</span>
                <span className="kbd">⌥⇧E</span>
              </div>
            )}
            {isSQL && onExecuteSQL && (
              <div
                className="ctx-item"
                onClick={() => {
                  const raw = editorCtxMenu.selectedText.trim() || value;
                  setEditorCtxMenu(null);
                  const cleaned = cleanExtractedSQL(raw);
                  if (cleaned) onExecuteSQL(cleaned);
                }}
              >
                <span style={{ color: 'var(--cyan)' }}>Execute SQL in Active Connection</span>
              </div>
            )}

            <div className="ctx-sep" />

            {/* Git ▸ */}
            <div className="ctx-submenu-wrap" data-testid="editor-ctx-git">
              <div className="ctx-item">
                <span>Git</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onToggleBlame?.(); }}>
                  <span>{showBlame ? '✓ Close Git Blame Annotate' : 'Annotate with Git Blame'}</span>
                </div>
                {onShowFileDiff && (
                  <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onShowFileDiff(); }}>
                    <span>Show Diff</span>
                  </div>
                )}
                {onShowFileHistory && (
                  <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onShowFileHistory(); }}>
                    <span>Show History</span>
                  </div>
                )}
                {onCompareFileRevision && (
                  <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onCompareFileRevision(); }}>
                    <span>Compare with Revision...</span>
                  </div>
                )}
              </div>
            </div>

            {onOpenLocalHistory && (
              <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onOpenLocalHistory(); }}>
                <span>Local History · Show History</span>
              </div>
            )}
            {onCompareClipboard && (
              <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onCompareClipboard(); }}>
                <span>Compare with Clipboard</span>
              </div>
            )}
            <div className="ctx-item" onClick={() => { const ln = editorCtxMenu.line; setEditorCtxMenu(null); onToggleBookmark?.(ln); }}>
              <span>Toggle Bookmark (Line {editorCtxMenu.line})</span><span className="kbd">F11</span>
            </div>

            {/* Open In ▸ */}
            {(onRevealInProject || onRevealInOS) && (
              <div className="ctx-submenu-wrap">
                <div className="ctx-item">
                  <span>Open In</span>
                  <span style={{ opacity: 0.65 }}>▸</span>
                </div>
                <div className={subCls}>
                  {onRevealInProject && (
                    <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onRevealInProject(); }}>
                      <span>Select in Project View</span>
                    </div>
                  )}
                  {onRevealInOS && (
                    <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); onRevealInOS(); }}>
                      <span>Finder / Explorer</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="ctx-sep" />

            {/* AI / JoyCode ▸ */}
            <div className="ctx-submenu-wrap" data-testid="editor-ctx-ai">
              <div className="ctx-item">
                <span style={{ color: 'var(--cyan)' }}>✦ AI / JoyCode</span>
                <span style={{ opacity: 0.65 }}>▸</span>
              </div>
              <div className={subCls}>
                <div className="ctx-item" onClick={() => { setEditorCtxMenu(null); openInlineAiAtEditor(); }}>
                  <span>Inline AI Edit</span><span className="kbd">{fmtShortcut('⌘I')}</span>
                </div>
                <div className="ctx-item" onClick={() => { const txt = editorCtxMenu.selectedText || value; setEditorCtxMenu(null); onAIAction?.('explain', txt); }}>
                  <span>AI: Explain Code</span>
                </div>
                <div className="ctx-item" onClick={() => { const txt = editorCtxMenu.selectedText || value; setEditorCtxMenu(null); onAIAction?.('refactor', txt); }}>
                  <span>AI: Refactor &amp; Visual Diff</span>
                </div>
                <div className="ctx-item" onClick={() => { const txt = editorCtxMenu.selectedText || value; setEditorCtxMenu(null); onAIAction?.('tests', txt); }}>
                  <span>AI: Generate Unit Tests</span>
                </div>
                {onSendToJoyCode && (
                  <div className="ctx-item" onClick={() => { const txt = editorCtxMenu.selectedText || value.slice(0, 2000); setEditorCtxMenu(null); onSendToJoyCode(`请分析并优化以下代码：\n\`\`\`${language}\n${txt}\n\`\`\``); }}>
                    <span style={{ color: '#ff8a6b' }}>Send to JoyCode Agent</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Alt+Enter JetBrains Quick-Fix & Intention Actions Floating Popup */}
      {quickFixPopup && (
        <div
          className="context-menu"
          data-testid="editor-quickfix-popup"
          style={{ left: quickFixPopup.x, top: quickFixPopup.y, minWidth: 300, maxWidth: 380 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ padding: '4px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--yellow)', borderBottom: '1px solid var(--border)' }}>
            💡 Context Actions · Line {quickFixPopup.line}
          </div>
          {quickFixPopup.loading ? (
            <div style={{ padding: '8px 10px', fontSize: 11.5, color: 'var(--text-muted)' }}>Analyzing context actions...</div>
          ) : quickFixPopup.fixes.length === 0 ? (
            <div style={{ padding: '8px 10px', fontSize: 11.5, color: 'var(--text-muted)' }}>No quick fixes available for this line.</div>
          ) : (
            quickFixPopup.fixes.map((fx) => (
              <div
                key={fx.id}
                className="ctx-item"
                onClick={() => {
                  const ed = editorRef.current;
                  setQuickFixPopup(null);
                  if (fx.kind === 'edit' && fx.newContent && ed) {
                    ed.setValue(fx.newContent);
                    onToast?.(`已应用: ${fx.title}`);
                  } else if (fx.action === 'ai-fix') {
                    openInlineAiAtEditor();
                  } else if (fx.kind === 'command' && fx.command) {
                    onToast?.(`建议命令: ${fx.command}`);
                  }
                }}
              >
                <span>{fx.title}</span>
              </div>
            ))
          )}
        </div>
      )}

      {/* Alt+Insert JetBrains Generate... Floating Popup */}
      {generatePopup && (
        <div
          className="context-menu"
          data-testid="editor-generate-popup"
          style={{ left: generatePopup.x, top: generatePopup.y, minWidth: 245 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ padding: '4px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--accent-text)', borderBottom: '1px solid var(--border)' }}>
            Generate... ({language || 'code'})
          </div>
          {(language === 'python' || path.endsWith('.py')) ? (
            <>
              <div className="ctx-item" onClick={() => applyCodeGenerate('docstring')}><span>Google Docstring Stub</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('init')}><span>__init__() Constructor</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('repr')}><span>__repr__() Method</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('main')}><span>if __name__ == "__main__"</span></div>
            </>
          ) : (language === 'java' || path.endsWith('.java')) ? (
            <>
              <div className="ctx-item" onClick={() => applyCodeGenerate('constructor')}><span>Constructor</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('getters-setters')}><span>Getters and Setters</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('toString')}><span>toString()</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('equals-hashCode')}><span>equals() and hashCode()</span></div>
            </>
          ) : (
            <>
              <div className="ctx-item" onClick={() => applyCodeGenerate('jsdoc')}><span>JSDoc Comment</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('constructor')}><span>Constructor</span></div>
              <div className="ctx-item" onClick={() => applyCodeGenerate('interface')}><span>TypeScript Interface</span></div>
            </>
          )}
        </div>
      )}

      {/* Instant Line-Number Click Git Blame Popover Card */}
      {blamePopover && (
        <div
          className="git-line-blame-popover"
          data-testid="git-line-blame-popover"
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: blamePopover.top,
            left: blamePopover.left,
            zIndex: 60,
            width: 370,
            maxWidth: 'calc(100% - 70px)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            borderRadius: 10,
            boxShadow: '0 14px 34px rgba(0, 0, 0, 0.42)',
            padding: '10px 12px',
            fontSize: 12,
            color: 'var(--text-primary)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="badge badge-blue" style={{ fontSize: 10.5 }}>
                Line {blamePopover.line} · Git Blame
              </span>
              {activeLineBlame && (
                <span
                  className={`badge ${activeLineBlame.uncommitted ? 'badge-yellow' : 'badge-green'}`}
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}
                >
                  {activeLineBlame.uncommitted ? '未提交改动' : activeLineBlame.hash}
                </span>
              )}
            </div>
            <button
              className="btn btn-ghost btn-sm"
              style={{ padding: '1px 6px', fontSize: 12 }}
              onClick={() => setBlamePopover(null)}
              title="关闭 (Esc)"
            >
              ✕
            </button>
          </div>

          {blameLoading && !activeLineBlame ? (
            <div style={{ color: 'var(--text-muted)', padding: '6px 0' }}>正在读取第 {blamePopover.line} 行 Git 历史…</div>
          ) : activeLineBlame ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontWeight: 600, color: 'var(--text-bright)' }}>
                  👤 {activeLineBlame.author}
                  {activeLineBlame.email ? (
                    <span style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: 5, fontSize: 11 }}>
                      &lt;{activeLineBlame.email}&gt;
                    </span>
                  ) : null}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                🕒 {formatExactDate(activeLineBlame.time, activeLineBlame.dateStr)}
                {activeLineBlame.time > 0 && (
                  <span style={{ color: 'var(--accent-text)', marginLeft: 6 }}>
                    ({formatRelativeAge(activeLineBlame.time)})
                  </span>
                )}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--text-primary)',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: '5px 8px',
                  marginTop: 2,
                  wordBreak: 'break-word',
                }}
              >
                {activeLineBlame.summary || '（无提交说明）'}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                {!activeLineBlame.uncommitted && activeLineBlame.hash && onOpenCommitDiff && (
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      onOpenCommitDiff(activeLineBlame.fullHash || activeLineBlame.hash, fileRelPath || path);
                      setBlamePopover(null);
                    }}
                  >
                    查看该次提交 Diff
                  </button>
                )}
                {!activeLineBlame.uncommitted && activeLineBlame.hash && (
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(activeLineBlame.fullHash || activeLineBlame.hash).catch(() => {});
                      setCopiedHash(true);
                    }}
                  >
                    {copiedHash ? '✓ 已复制' : '复制 Hash'}
                  </button>
                )}
                {onToggleBlame && (
                  <button className="btn btn-sm" onClick={() => onToggleBlame()}>
                    {showBlame ? '隐藏全文件 Blame' : '全文件逐行 Blame'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div style={{ color: 'var(--text-muted)', padding: '4px 0', fontSize: 11.5 }}>
              {blameError || '当前行暂无已提交的 Git Blame 记录（可能为新建未跟踪文件）。'}
            </div>
          )}
        </div>
      )}

      <InlineAiOverlay
        open={inlineAiOpen}
        filePath={path}
        fileRelPath={fileRelPath || path.split(/[\\/]/).pop() || path}
        fullFileContent={value}
        language={language}
        range={inlineAiRange}
        providerId={aiProviderId}
        workspaceRoot={workspaceRoot}
        theme={theme}
        fontSize={fontSize}
        onClose={() => setInlineAiOpen(false)}
        onAccept={handleAcceptInlineAi}
      />
    </div>
  );
};

interface DiffEditorProps {
  original: string;
  modified: string;
  language?: string;
  theme: string;
  fontSize: number;
  readOnly?: boolean;
  ignoreTrimWhitespace?: boolean;
  renderSideBySide?: boolean;
  onModifiedChange?: (val: string) => void;
}

export const MonacoDiffView: React.FC<DiffEditorProps> = ({
  original,
  modified,
  language = 'plaintext',
  theme,
  fontSize,
  readOnly = true,
  ignoreTrimWhitespace = false,
  renderSideBySide = true,
  onModifiedChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const cbRef = useRef(onModifiedChange);
  cbRef.current = onModifiedChange;

  useEffect(() => {
    initMonaco();
    if (!containerRef.current) return;
    const diffEd = monaco.editor.createDiffEditor(containerRef.current, {
      theme: monacoThemeForApp(theme),
      fontSize,
      fontFamily: '"JetBrains Mono", "Fira Code", Menlo, Consolas, monospace',
      automaticLayout: true,
      readOnly,
      originalEditable: false,
      renderSideBySide,
      ignoreTrimWhitespace,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
    });
    const origModel = monaco.editor.createModel(original, language);
    const modModel = monaco.editor.createModel(modified, language);
    diffEd.setModel({ original: origModel, modified: modModel });
    diffRef.current = diffEd;

    const d = modModel.onDidChangeContent(() => {
      cbRef.current?.(modModel.getValue());
    });

    return () => {
      d.dispose();
      diffEd.dispose();
      origModel.dispose();
      modModel.dispose();
      diffRef.current = null;
    };
  }, []);

  useEffect(() => {
    const models = diffRef.current?.getModel();
    if (!models) return;
    if (models.original.getValue() !== original) models.original.setValue(original);
    if (models.modified.getValue() !== modified) models.modified.setValue(modified);
    if (language) {
      monaco.editor.setModelLanguage(models.original, language);
      monaco.editor.setModelLanguage(models.modified, language);
    }
  }, [original, modified, language]);

  useEffect(() => {
    monaco.editor.setTheme(monacoThemeForApp(theme));
    diffRef.current?.updateOptions({ readOnly, ignoreTrimWhitespace, renderSideBySide, fontSize });
  }, [theme, readOnly, ignoreTrimWhitespace, renderSideBySide, fontSize]);

  return <div ref={containerRef} style={{ width: '100%', height: '100%' }} />;
};
