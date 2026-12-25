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

function tokenizeModelSemantic(model: monaco.editor.ITextModel): Uint32Array {
  if (!semanticEnabled) return new Uint32Array(0);
  const lineCount = Math.min(model.getLineCount(), 2200);
  const lang = model.getLanguageId();
  const isPython = lang === 'python';

  // Pass 1: discover declared interfaces, enums, classes, parameters & local variables in this file
  const declaredInterfaces = new Set<string>();
  const declaredEnums = new Set<string>();
  const declaredParams = new Set<string>();
  const declaredLocals = new Set<string>();

  const lines: string[] = new Array(lineCount);
  for (let l = 0; l < lineCount; l++) {
    const text = model.getLineContent(l + 1);
    lines[l] = text;

    let m: RegExpExecArray | null;
    const ifaceRe = /\b(?:interface|trait|protocol)\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    while ((m = ifaceRe.exec(text)) !== null) declaredInterfaces.add(m[1]);

    const enumRe = /\benum\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    while ((m = enumRe.exec(text)) !== null) declaredEnums.add(m[1]);

    // Extract parameter names from method/function signatures
    const sigMatch = text.match(/(?:def|func|function|\b(?:public|private|protected|static|async)\s+[A-Za-z0-9_<>,\[\]?]+\s+)\s*[A-Za-z_][A-Za-z0-9_]*\s*\(([^)]{1,220})\)/);
    if (sigMatch && sigMatch[1]) {
      for (const seg of sigMatch[1].split(',')) {
        const clean = seg.replace(/=.*$/, '').trim();
        if (!clean) continue;
        // Python / TS `name: Type` vs Java/C `Type name`
        let pName = '';
        if (clean.includes(':')) {
          pName = clean.split(':')[0].replace(/^\*+|\.\.\./, '').trim();
        } else {
          const parts = clean.split(/\s+/);
          pName = parts[parts.length - 1].replace(/^\*+|\.\.\./, '').trim();
        }
        if (/^[a-z_][A-Za-z0-9_]*$/.test(pName) && !KEYWORDS.has(pName)) {
          declaredParams.add(pName);
        }
      }
    }

    // Local variables (for optional JetBrains semantic variable hue mode)
    if (semanticVarColors) {
      const localRe = /\b(?:const|let|var)\s+([a-z_][A-Za-z0-9_]*)\b|^\s+([a-z_][A-Za-z0-9_]*)\s*(?::=|=[^=])/g;
      while ((m = localRe.exec(text)) !== null) {
        const v = m[1] || m[2];
        if (v && !KEYWORDS.has(v)) declaredLocals.add(v);
      }
    }
  }

  const tokens: RawToken[] = [];
  let inBlockComment = false;

  for (let l = 0; l < lineCount; l++) {
    const line = lines[l];
    const n = line.length;
    if (n === 0 || n > 1000) continue;

    let i = 0;
    let prevWord = '';
    let prevChar = '';

    while (i < n) {
      const ch = line[i];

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

      // Skip string literals cleanly
      if (ch === '"' || ch === '\'' || ch === '`') {
        const quote = ch;
        i++;
        while (i < n) {
          if (line[i] === '\\') { i += 2; continue; }
          if (line[i] === quote) { i++; break; }
          i++;
        }
        prevChar = quote;
        prevWord = '';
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
        // Peek next non-space char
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
            // CONSTANT_NAME
            tokens.push({ line: l, col: i, len: word.length, type: TOK_VARIABLE, mod: MOD_READONLY });
          } else if (/^[A-Z]$/.test(word) && (prevChar === '<' || prevChar === ',' || nextChar === '>' || nextChar === ',')) {
            // Generic single-letter Type Parameter <T, K, V>
            tokens.push({ line: l, col: i, len: word.length, type: TOK_TYPE_PARAM, mod: 0 });
          } else if (declaredInterfaces.has(word) || (/^I[A-Z][a-z]/.test(word) && nextChar !== '(')) {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_INTERFACE, mod: 0 });
          } else if (declaredEnums.has(word)) {
            tokens.push({ line: l, col: i, len: word.length, type: TOK_ENUM, mod: 0 });
          } else if (nextChar === '(') {
            // Function / Method declaration vs call
            const isDecl = prevWord !== '' && prevChar !== '.' && !['return', 'throw', 'await', 'yield', 'case', 'in', 'new'].includes(prevWord);
            tokens.push({
              line: l,
              col: i,
              len: word.length,
              type: prevChar === '.' ? TOK_METHOD : TOK_FUNCTION,
              mod: isDecl ? MOD_DECL : 0,
            });
          } else if (prevChar === '.') {
            // Property / instance field access (this.foo, self.bar, obj.prop)
            tokens.push({ line: l, col: i, len: word.length, type: TOK_PROPERTY, mod: 0 });
          } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
            // PascalCase Type / Class reference
            tokens.push({ line: l, col: i, len: word.length, type: TOK_CLASS, mod: 0 });
          } else if (declaredParams.has(word)) {
            tokens.push({
              line: l,
              col: i,
              len: word.length,
              type: semanticVarColors ? hashVarHue(word) : TOK_PARAMETER,
              mod: 0,
            });
          } else if (semanticVarColors && declaredLocals.has(word)) {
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
        if (ch === ';' || ch === '{' || ch === '}' || ch === '(' || ch === ')' || ch === '=') {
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
