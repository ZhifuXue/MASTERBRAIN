import * as monaco from 'monaco-editor';

export const SEMANTIC_TOKEN_TYPES = [
  'namespace',      // 0
  'class',          // 1
  'interface',      // 2
  'enum',           // 3
  'typeParameter',  // 4
  'function',       // 5
  'method',         // 6
  'decorator',      // 7
  'property',       // 8
  'parameter',      // 9
  'variable',       // 10
  'enumMember',     // 11
  'varHue0',        // 12 — JetBrains Semantic Local Variable Hue 0
  'varHue1',        // 13
  'varHue2',        // 14
  'varHue3',        // 15
  'varHue4',        // 16
  'varHue5',        // 17
];

export const SEMANTIC_TOKEN_MODIFIERS = [
  'declaration', // bit 0 (1)
  'readonly',    // bit 1 (2)
  'static',      // bit 2 (4)
];

const TOK_NAMESPACE = 0;
const TOK_CLASS = 1;
const TOK_INTERFACE = 2;
const TOK_ENUM = 3;
const TOK_TYPE_PARAM = 4;
const TOK_FUNCTION = 5;
const TOK_METHOD = 6;
const TOK_DECORATOR = 7;
const TOK_PROPERTY = 8;
const TOK_PARAMETER = 9;
const TOK_VARIABLE = 10;
const TOK_VAR_HUE_BASE = 12;

const MOD_DECL = 1;
const MOD_READONLY = 2;

let semanticEnabled = true;
let semanticVarColors = false;
let registered = false;

const changeListeners = new Set<() => void>();

export function setSemanticHighlighterOptions(opts: { enabled?: boolean; varColors?: boolean }) {
  let changed = false;
  if (typeof opts.enabled === 'boolean' && opts.enabled !== semanticEnabled) {
    semanticEnabled = opts.enabled;
    changed = true;
  }
  if (typeof opts.varColors === 'boolean' && opts.varColors !== semanticVarColors) {
    semanticVarColors = opts.varColors;
    changed = true;
  }
  if (changed) {
    changeListeners.forEach((fn) => fn());
  }
}

const KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return',
  'try', 'catch', 'finally', 'throw', 'throws', 'new', 'class', 'interface', 'enum', 'struct',
  'record', 'extends', 'implements', 'package', 'import', 'from', 'as', 'public', 'private',
  'protected', 'static', 'final', 'abstract', 'synchronized', 'volatile', 'transient', 'native',
  'void', 'int', 'long', 'short', 'byte', 'float', 'double', 'boolean', 'char', 'var', 'let',
  'const', 'function', 'async', 'await', 'export', 'type', 'def', 'lambda', 'pass', 'raise',
  'with', 'yield', 'elif', 'except', 'in', 'not', 'and', 'or', 'is', 'None', 'True', 'False',
  'true', 'false', 'null', 'nil', 'undefined', 'this', 'super', 'self', 'cls', 'func', 'go',
  'defer', 'chan', 'map', 'range', 'select', 'fallthrough', 'fn', 'pub', 'impl', 'trait', 'mod',
  'use', 'mut', 'match', 'where', 'sizeof', 'typeof', 'instanceof', 'delete', 'super',
]);

function hashVarHue(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return TOK_VAR_HUE_BASE + ((h >>> 0) % 6);
}

interface RawToken {
  line: number; // 0-based
  col: number;  // 0-based
  len: number;
  type: number;
  mod: number;
}

function extractSignatureParams(line: string, out: Set<string>) {
  const sigMatch = line.match(/(?:def|func|function|fn|\b(?:public|private|protected|static|async|override|final)\s+[A-Za-z0-9_<>,\[\]?]+\s+)\s*[A-Za-z_][A-Za-z0-9_]*\s*\(([^)]{1,260})\)/);
  if (!sigMatch || !sigMatch[1]) return false;
  for (const seg of sigMatch[1].split(',')) {
    const clean = seg.replace(/=.*$/, '').trim();
    if (!clean) continue;
    let pName = '';
    if (clean.includes(':')) {
      pName = clean.split(':')[0].replace(/^\*+|\.\.\./, '').trim();
    } else {
      const parts = clean.split(/\s+/);
      pName = parts[parts.length - 1].replace(/^\*+|\.\.\./, '').trim();
    }
    if (/^[a-z_][A-Za-z0-9_]*$/.test(pName) && !KEYWORDS.has(pName) && pName !== 'self' && pName !== 'cls') {
      out.add(pName);
    }
  }
  return true;
}

function tokenizeModelSemantic(model: monaco.editor.ITextModel): Uint32Array {
  if (!semanticEnabled) return new Uint32Array(0);
  const lineCount = Math.min(model.getLineCount(), 4500);
  const lang = model.getLanguageId();
  const isPython = lang === 'python';
  const hasTemplateBacktick = lang === 'typescript' || lang === 'javascript' || lang === 'go';

  // Pass 1: discover file-wide declared interfaces & enums
  const declaredInterfaces = new Set<string>();
  const declaredEnums = new Set<string>();

  const lines: string[] = new Array(lineCount);
  for (let l = 0; l < lineCount; l++) {
    const text = model.getLineContent(l + 1);
    lines[l] = text;

    let m: RegExpExecArray | null;
    if (text.includes('interface') || text.includes('trait') || text.includes('protocol')) {
      const ifaceRe = /\b(?:interface|trait|protocol)\s+([A-Za-z_][A-Za-z0-9_]*)/g;
      while ((m = ifaceRe.exec(text)) !== null) declaredInterfaces.add(m[1]);
    }
    if (text.includes('enum')) {
      const enumRe = /\benum\s+([A-Za-z_][A-Za-z0-9_]*)/g;
      while ((m = enumRe.exec(text)) !== null) declaredEnums.add(m[1]);
    }
  }

  const tokens: RawToken[] = [];
  let inBlockComment = false;
  let inMultiString: '"""' | "'''" | '`' | null = null;

  // Function-scoped parameters & local variables (prevents polluting unrelated methods)
  const activeParams = new Set<string>();
  const activeLocals = new Set<string>();
  let braceDepth = 0;
  let fnScopeBraceDepth = -1;
  let pyFnIndent = -1;

  for (let l = 0; l < lineCount; l++) {
    const line = lines[l];
    const n = line.length;
    if (n === 0 || n > 1200) continue;

    // Python indentation scope management (outside multi-line strings)
    if (isPython && !inMultiString) {
      let indent = 0;
      while (indent < n && (line[indent] === ' ' || line[indent] === '\t')) {
        indent += line[indent] === '\t' ? 4 : 1;
      }
      if (indent < n && line[indent] !== '#') {
        if (pyFnIndent >= 0 && indent <= pyFnIndent) {
          activeParams.clear();
          activeLocals.clear();
          pyFnIndent = -1;
        }
        if (/^\s*(?:async\s+)?def\s+[A-Za-z_]/.test(line)) {
          activeParams.clear();
          activeLocals.clear();
          extractSignatureParams(line, activeParams);
          pyFnIndent = indent;
        }
      }
    } else if (!isPython && !inBlockComment && !inMultiString) {
      if (/\b(?:func|function|fn|public|private|protected|static|async|override)\b/.test(line) && line.includes('(')) {
        const nextParams = new Set<string>();
        if (extractSignatureParams(line, nextParams)) {
          activeParams.clear();
          nextParams.forEach((p) => activeParams.add(p));
          activeLocals.clear();
          fnScopeBraceDepth = braceDepth;
        }
      }
    }

    if (semanticVarColors && !inBlockComment && !inMultiString) {
      let m: RegExpExecArray | null;
      const localRe = /\b(?:const|let|var)\s+([a-z_][A-Za-z0-9_]*)\b|^\s+([a-z_][A-Za-z0-9_]*)\s*(?::=|=[^=])/g;
      while ((m = localRe.exec(line)) !== null) {
        const v = m[1] || m[2];
        if (v && !KEYWORDS.has(v)) activeLocals.add(v);
      }
    }

    let i = 0;
    let prevWord = '';
    let prevChar = '';

    while (i < n) {
      const ch = line[i];

      // Multi-line string continuation (""", ''', `)
      if (inMultiString) {
        const delim = inMultiString;
        const closeIdx = line.indexOf(delim, i);
        if (closeIdx < 0) {
          i = n;
        } else {
          if (delim === '`' && closeIdx > 0 && line[closeIdx - 1] === '\\') {
            i = closeIdx + 1;
          } else {
            inMultiString = null;
            i = closeIdx + delim.length;
          }
        }
        continue;
      }

      // Block comment handling
      if (inBlockComment) {
        const closeIdx = line.indexOf('*/', i);
        if (closeIdx < 0) {
          i = n;
        } else {
          inBlockComment = false;
          i = closeIdx + 2;
        }
        continue;
      }

      // Line comments
      if (ch === '/' && line[i + 1] === '/') break;
      if (isPython && ch === '#') break;
      if (lang === 'sql' && ch === '-' && line[i + 1] === '-') break;
      if (ch === '/' && line[i + 1] === '*') {
        inBlockComment = true;
        i += 2;
        continue;
      }

      // Triple-quoted strings (Python docstrings, Java/Kotlin text blocks)
      if ((ch === '"' && line[i + 1] === '"' && line[i + 2] === '"') || (isPython && ch === '\'' && line[i + 1] === '\'' && line[i + 2] === '\'')) {
        const delim = (ch === '"' ? '"""' : "'''") as '"""' | "'''";
        const closeIdx = line.indexOf(delim, i + 3);
        if (closeIdx < 0) {
          inMultiString = delim;
          i = n;
        } else {
          i = closeIdx + 3;
        }
        prevChar = ch;
        prevWord = '';
        continue;
      }

      // Skip string literals cleanly (track unclosed template backticks across lines)
      if (ch === '"' || ch === '\'' || ch === '`') {
        const quote = ch;
        i++;
        let closed = false;
        while (i < n) {
          if (line[i] === '\\') { i += 2; continue; }
          if (line[i] === quote) { i++; closed = true; break; }
          i++;
        }
        if (!closed && quote === '`' && hasTemplateBacktick) {
          inMultiString = '`';
        }
        prevChar = quote;
        prevWord = '';
        continue;
      }

      // Track brace depth for function scope lifetime
      if (!isPython && (ch === '{' || ch === '}')) {
        if (ch === '{') {
          braceDepth++;
        } else {
          braceDepth = Math.max(0, braceDepth - 1);
          if (fnScopeBraceDepth >= 0 && braceDepth <= fnScopeBraceDepth) {
            activeParams.clear();
            activeLocals.clear();
            fnScopeBraceDepth = -1;
          }
        }
        prevChar = ch;
        prevWord = '';
        i++;
        continue;
      }

      // Annotations / Decorators (@RestController, @Service, @Override, @dataclass)
      if (ch === '@' && i + 1 < n && /[A-Za-z_]/.test(line[i + 1])) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_.]/.test(line[j])) j++;
        tokens.push({ line: l, col: i, len: j - i, type: TOK_DECORATOR, mod: 0 });
        prevWord = line.slice(i, j);
        prevChar = '';
        i = j;
        continue;
      }

      // Identifiers
      if (/[A-Za-z_]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_]/.test(line[j])) j++;
        const word = line.slice(i, j);
        let k = j;
        while (k < n && (line[k] === ' ' || line[k] === '\t')) k++;
        const nextChar = k < n ? line[k] : '';

        if (!KEYWORDS.has(word)) {
          if (prevWord === 'package' || prevWord === 'namespace') {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_NAMESPACE, mod: 0 });
          } else if (prevWord === 'interface' || prevWord === 'trait' || prevWord === 'protocol') {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_INTERFACE, mod: MOD_DECL });
          } else if (prevWord === 'enum') {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_ENUM, mod: MOD_DECL });
          } else if (prevWord === 'class' || prevWord === 'struct' || prevWord === 'record' || prevWord === 'extends' || prevWord === 'new') {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_CLASS, mod: prevWord === 'class' || prevWord === 'struct' || prevWord === 'record' ? MOD_DECL : 0 });
          } else if (prevWord === 'implements') {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_INTERFACE, mod: 0 });
          } else if (prevWord === 'def' || prevWord === 'func' || prevWord === 'function' || prevWord === 'fn') {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_FUNCTION, mod: MOD_DECL });
          } else if (/^[A-Z][A-Z0-9_]{2,}$/.test(word)) {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_VARIABLE, mod: MOD_READONLY });
          } else if (/^[A-Z]$/.test(word) && (prevChar === '<' || prevChar === ',' || nextChar === '>' || nextChar === ',')) {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_TYPE_PARAM, mod: 0 });
          } else if (declaredInterfaces.has(word) || (/^I[A-Z][a-z]/.test(word) && nextChar !== '(')) {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_INTERFACE, mod: 0 });
          } else if (declaredEnums.has(word)) {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_ENUM, mod: 0 });
          } else if (nextChar === '(') {
            const isDecl = prevWord !== '' && prevChar !== '.' && !['return', 'throw', 'await', 'yield', 'case', 'in', 'new'].includes(prevWord);
            tokens.push({
              line: l,
              col: i,
              len: word.length,
              type: prevChar === '.' ? TOK_METHOD : TOK_FUNCTION,
              mod: isDecl ? MOD_DECL : 0,
            });
          } else if (prevChar === '.') {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_PROPERTY, mod: 0 });
          } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_CLASS, mod: 0 });
          } else if (activeParams.has(word)) {
            tokens.push({
              line: l,
              col: i,
              len: word.length,
              type: semanticVarColors ? hashVarHue(word) : TOK_PARAMETER,
              mod: 0,
            });
          } else if (semanticVarColors && activeLocals.has(word)) {
            tokens.push({ line: l, col: i, len: word.length, type: hashVarHue(word), mod: 0 });
          }
        }

        prevWord = word;
        prevChar = '';
        i = j;
        continue;
      }

      if (ch !== ' ' && ch !== '\t') {
        prevChar = ch;
        if (ch === ';' || ch === '(' || ch === ')' || ch === '=') {
          prevWord = '';
        }
      }
      i++;
    }
  }

  // Encode delta-compressed Uint32Array per LSP/Monaco semantic tokens protocol
  const data = new Uint32Array(tokens.length * 5);
  let lastLine = 0;
  let lastCol = 0;
  for (let idx = 0; idx < tokens.length; idx++) {
    const t = tokens[idx];
    const dLine = t.line - lastLine;
    const dCol = dLine === 0 ? t.col - lastCol : t.col;
    const base = idx * 5;
    data[base] = dLine;
    data[base + 1] = dCol;
    data[base + 2] = t.len;
    data[base + 3] = t.type;
    data[base + 4] = t.mod;
    lastLine = t.line;
    lastCol = t.col;
  }
  return data;
}

export function registerSemanticHighlighter() {
  if (registered) return;
  registered = true;

  const legend: monaco.languages.SemanticTokensLegend = {
    tokenTypes: SEMANTIC_TOKEN_TYPES,
    tokenModifiers: SEMANTIC_TOKEN_MODIFIERS,
  };

  const languages = ['java', 'kotlin', 'python', 'go', 'typescript', 'javascript', 'rust', 'cpp', 'c'];
  for (const lang of languages) {
    monaco.languages.registerDocumentSemanticTokensProvider(lang, {
      getLegend: () => legend,
      onDidChange(listener) {
        const fn = () => listener();
        changeListeners.add(fn);
        return { dispose: () => { changeListeners.delete(fn); } };
      },
      provideDocumentSemanticTokens(model) {
        return { data: tokenizeModelSemantic(model) };
      },
      releaseDocumentSemanticTokens() {},
    });
  }
}
