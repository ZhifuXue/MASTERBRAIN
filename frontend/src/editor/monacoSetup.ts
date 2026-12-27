import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { ImportedTheme, LiveTemplate } from '../types';
import { bindMonacoRegistry } from './monacoRegistry';
import { registerSemanticHighlighter } from './semanticHighlighter';

let initialized = false;
let liveTemplatesRegistered = false;

export function initMonaco() {
  if (initialized) return;
  initialized = true;

  (self as any).MonacoEnvironment = {
    getWorker(_: any, label: string) {
      if (label === 'json') return new jsonWorker();
      if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
      if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
      if (label === 'typescript' || label === 'javascript') return new tsWorker();
      return new editorWorker();
    },
  };

  // JetBrains New UI Dark — Authentic Rich Darcula/Islands Semantic Highlighting
  monaco.editor.defineTheme('jetlite-darcula', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '7A7E85', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'CF8E6D' },
      { token: 'string', foreground: '6AAB73' },
      { token: 'number', foreground: '2AACB8' },
      { token: 'type', foreground: 'E5C07B' },
      { token: 'class', foreground: 'E5C07B' },
      { token: 'interface', foreground: '4EC9B0' },
      { token: 'enum', foreground: 'D19A66' },
      { token: 'typeParameter', foreground: '50B8C8' },
      { token: 'namespace', foreground: '9DA8C8' },
      { token: 'function', foreground: '56A8F5' },
      { token: 'function.declaration', foreground: '56A8F5', fontStyle: 'bold' },
      { token: 'method', foreground: '79C0FF' },
      { token: 'method.declaration', foreground: '56A8F5', fontStyle: 'bold' },
      { token: 'decorator', foreground: 'D5B778' },
      { token: 'annotation', foreground: 'D5B778' },
      { token: 'property', foreground: 'C77DBB' },
      { token: 'parameter', foreground: 'E8A87C' },
      { token: 'variable.readonly', foreground: 'D78CD0', fontStyle: 'bold italic' },
      { token: 'constant', foreground: 'D78CD0', fontStyle: 'italic' },
      { token: 'identifier', foreground: 'BCBEC4' },
      { token: 'tag', foreground: 'D5B778' },
      { token: 'attribute.name', foreground: 'BABABA' },
      { token: 'attribute.value', foreground: '6AAB73' },
      // JetBrains Semantic Local Variable 6-Hue Palette
      { token: 'varHue0', foreground: '6EE7B7' },
      { token: 'varHue1', foreground: '93C5FD' },
      { token: 'varHue2', foreground: 'FCD34D' },
      { token: 'varHue3', foreground: 'F9A8D4' },
      { token: 'varHue4', foreground: 'C4B5FD' },
      { token: 'varHue5', foreground: '67E8F9' },
    ],
    colors: {
      'editor.background': '#11141c',
      'editor.foreground': '#d0d5e2',
      'editor.lineHighlightBackground': '#181d29',
      'editor.selectionBackground': '#24478c',
      'editor.inactiveSelectionBackground': '#1c2f54',
      'editorLineNumber.foreground': '#4f586b',
      'editorLineNumber.activeForeground': '#b4bfd4',
      'editorGutter.background': '#11141c',
      'editorCursor.foreground': '#7fb2ff',
      'editorIndentGuide.background1': '#1f2534',
      'editorIndentGuide.activeBackground1': '#364159',
      'diffEditor.insertedTextBackground': '#224f3655',
      'diffEditor.removedTextBackground': '#5c242e55',
    },
  });

  // Obsidian Studio — Deeper Neutral Low-Glare Dark with Rich Semantic Colors
  monaco.editor.defineTheme('jetlite-islands', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6E7480', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'D49573' },
      { token: 'string', foreground: '70B37A' },
      { token: 'number', foreground: '39B5C2' },
      { token: 'type', foreground: 'EAC884' },
      { token: 'class', foreground: 'EAC884' },
      { token: 'interface', foreground: '54D6BC' },
      { token: 'enum', foreground: 'DAA472' },
      { token: 'typeParameter', foreground: '5EC4D4' },
      { token: 'namespace', foreground: 'A5B0D0' },
      { token: 'function', foreground: '61AEF7' },
      { token: 'function.declaration', foreground: '61AEF7', fontStyle: 'bold' },
      { token: 'method', foreground: '86C8FF' },
      { token: 'method.declaration', foreground: '61AEF7', fontStyle: 'bold' },
      { token: 'decorator', foreground: 'DFC282' },
      { token: 'annotation', foreground: 'DFC282' },
      { token: 'property', foreground: 'CE85C2' },
      { token: 'parameter', foreground: 'EEB086' },
      { token: 'variable.readonly', foreground: 'DF95D8', fontStyle: 'bold italic' },
      { token: 'constant', foreground: 'CE85C2', fontStyle: 'italic' },
      { token: 'varHue0', foreground: '6EE7B7' },
      { token: 'varHue1', foreground: '93C5FD' },
      { token: 'varHue2', foreground: 'FCD34D' },
      { token: 'varHue3', foreground: 'F9A8D4' },
      { token: 'varHue4', foreground: 'C4B5FD' },
      { token: 'varHue5', foreground: '67E8F9' },
    ],
    colors: {
      'editor.background': '#0c0f16',
      'editor.foreground': '#d4d9e6',
      'editor.lineHighlightBackground': '#141925',
      'editor.selectionBackground': '#24478c',
      'editorLineNumber.foreground': '#475063',
      'editorLineNumber.activeForeground': '#b0bcd2',
      'editorGutter.background': '#0c0f16',
      'editorCursor.foreground': '#86b7ff',
      'editorIndentGuide.background1': '#1c2130',
      'editorIndentGuide.activeBackground1': '#313b52',
      'diffEditor.insertedTextBackground': '#224f3655',
      'diffEditor.removedTextBackground': '#5c242e55',
    },
  });

  // IntelliJ Light — Crisp Semantic Colors for Daylight Coding
  monaco.editor.defineTheme('jetlite-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8C8C8C', fontStyle: 'italic' },
      { token: 'keyword', foreground: '0033B3', fontStyle: 'bold' },
      { token: 'string', foreground: '067D17' },
      { token: 'number', foreground: '1750EB' },
      { token: 'type', foreground: '1D5D9B' },
      { token: 'class', foreground: '1D5D9B' },
      { token: 'interface', foreground: '137E75' },
      { token: 'enum', foreground: '9A5B13' },
      { token: 'typeParameter', foreground: '0E7490' },
      { token: 'namespace', foreground: '5B6478' },
      { token: 'function', foreground: '00627A' },
      { token: 'function.declaration', foreground: '00627A', fontStyle: 'bold' },
      { token: 'method', foreground: '0550AE' },
      { token: 'method.declaration', foreground: '00627A', fontStyle: 'bold' },
      { token: 'decorator', foreground: '9E880D' },
      { token: 'annotation', foreground: '9E880D' },
      { token: 'property', foreground: '871094' },
      { token: 'parameter', foreground: '9F4D00' },
      { token: 'variable.readonly', foreground: '871094', fontStyle: 'bold italic' },
      { token: 'constant', foreground: '871094', fontStyle: 'italic' },
      { token: 'varHue0', foreground: '047857' },
      { token: 'varHue1', foreground: '1D4ED8' },
      { token: 'varHue2', foreground: 'B45309' },
      { token: 'varHue3', foreground: 'BE185D' },
      { token: 'varHue4', foreground: '6D28D9' },
      { token: 'varHue5', foreground: '0E7490' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#171c26',
      'editor.lineHighlightBackground': '#f5f7fc',
      'editor.selectionBackground': '#b5d5ff',
      'editorLineNumber.foreground': '#a6adbc',
      'editorLineNumber.activeForeground': '#485063',
      'editorGutter.background': '#ffffff',
    },
  });

  // Register JetBrains-grade multi-language semantic tokens provider
  registerSemanticHighlighter();

  // Flush any themes, live templates, or SQL schema queued before Monaco loaded
  bindMonacoRegistry({
    onTheme: (t) => registerImportedTheme(t),
    onTemplates: (tpls) => registerLiveTemplates(tpls),
    onSQLSchema: (sc) => updateSQLSchemaCompletions(sc),
  });
}

export function registerImportedTheme(theme: ImportedTheme) {
  initMonaco();
  monaco.editor.defineTheme(theme.id, {
    base: theme.dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: theme.tokenRules || [],
    colors: theme.editorColors || {},
  });
}

export function monacoThemeForApp(appTheme: string): string {
  if (appTheme === 'intellij-light') return 'jetlite-light';
  if (appTheme === 'islands-dark') return 'jetlite-islands';
  if (appTheme === 'darcula') return 'jetlite-darcula';
  return appTheme; // imported JetBrains theme id
}

let liveTemplateDisposables: monaco.IDisposable[] = [];

export function registerLiveTemplates(templates: LiveTemplate[]) {
  for (const d of liveTemplateDisposables) {
    try { d.dispose(); } catch {}
  }
  liveTemplateDisposables = [];
  liveTemplatesRegistered = false;
  if (!templates || !templates.length) return;
  liveTemplatesRegistered = true;

  const byLang = new Map<string, LiveTemplate[]>();
  for (const t of templates) {
    const langKey = t.language === 'all' ? '*' : t.language;
    const arr = byLang.get(langKey) || [];
    arr.push(t);
    byLang.set(langKey, arr);
  }

  for (const [lang, list] of byLang.entries()) {
    const disp = monaco.languages.registerCompletionItemProvider(lang, {
      provideCompletionItems(model, position) {
        const word = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        return {
          suggestions: list.map((tpl) => ({
            label: tpl.abbrev,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: `JetBrains Live Template: ${tpl.description}`,
            insertText: tpl.template,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
          })),
        };
      },
    });
    liveTemplateDisposables.push(disp);
  }
}

let sqlCompletionRegistered = false;
let liveSQLSchema: { tables?: { name: string; type: string }[]; columns?: Record<string, { name: string; type: string; primaryKey?: boolean }[]> } | null = null;

function parseSQLTableAliases(fullSQL: string): { aliases: Map<string, string>; referencedTables: Set<string> } {
  const aliases = new Map<string, string>();
  const referencedTables = new Set<string>();
  const re = /\b(?:FROM|JOIN|UPDATE|INTO)\s+[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?(?:\s+(?:AS\s+)?[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?)?/gi;
  const reserved = new Set(['WHERE', 'ON', 'SET', 'INNER', 'LEFT', 'RIGHT', 'OUTER', 'CROSS', 'JOIN', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'VALUES', 'SELECT']);
  let m: RegExpExecArray | null;
  while ((m = re.exec(fullSQL)) !== null) {
    const tbl = m[1];
    const alias = m[2];
    if (tbl) referencedTables.add(tbl.toLowerCase());
    if (tbl && alias && !reserved.has(alias.toUpperCase())) {
      aliases.set(alias.toLowerCase(), tbl);
    }
  }
  return { aliases, referencedTables };
}

export function updateSQLSchemaCompletions(
  schema: { tables?: { name: string; type: string }[]; columns?: Record<string, { name: string; type: string; primaryKey?: boolean }[]> } | null
) {
  initMonaco();
  liveSQLSchema = schema;
  if (sqlCompletionRegistered) return;
  sqlCompletionRegistered = true;

  const sqlKeywords = [
    'SELECT', 'FROM', 'WHERE', 'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'ON',
    'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'INSERT INTO', 'VALUES',
    'UPDATE', 'SET', 'DELETE FROM', 'CREATE TABLE', 'ALTER TABLE', 'CREATE INDEX',
    'DISTINCT', 'COUNT(*)', 'SUM(', 'AVG(', 'MIN(', 'MAX(', 'COALESCE(', 'EXPLAIN',
    'AND', 'OR', 'IN (', 'NOT IN (', 'BETWEEN', 'LIKE', 'IS NULL', 'IS NOT NULL',
    'CASE WHEN', 'THEN', 'ELSE', 'END', 'WITH', 'AS', 'UNION ALL',
  ];

  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.'],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const suggestions: monaco.languages.CompletionItem[] = [];

      const { aliases: aliasMap, referencedTables } = parseSQLTableAliases(model.getValue());

      // Table.Column OR Alias.Column dot-completion (e.g. SELECT u. FROM users u)
      const dotMatch = linePrefix.match(/([A-Za-z_][A-Za-z0-9_]*)\.\w*$/);
      if (dotMatch && liveSQLSchema?.columns) {
        const rawRef = dotMatch[1];
        const resolvedTbl = aliasMap.get(rawRef.toLowerCase()) || rawRef;
        const cols = liveSQLSchema.columns[resolvedTbl] ||
          Object.entries(liveSQLSchema.columns).find(([k]) => k.toLowerCase() === resolvedTbl.toLowerCase())?.[1] || [];
        for (const c of cols) {
          suggestions.push({
            label: c.name,
            kind: c.primaryKey ? monaco.languages.CompletionItemKind.Constant : monaco.languages.CompletionItemKind.Field,
            detail: `${resolvedTbl}.${c.name} (${c.type}${c.primaryKey ? ' PK' : ''})`,
            insertText: c.name,
            range,
          });
        }
        if (suggestions.length > 0) return { suggestions };
      }

      const includeAllCols = referencedTables.size > 0 || word.word.length >= 2;
      const seenCol = new Set<string>();
      for (const t of liveSQLSchema?.tables || []) {
        const cols = liveSQLSchema?.columns?.[t.name] || [];
        suggestions.push({
          label: t.name,
          kind: monaco.languages.CompletionItemKind.Struct,
          detail: `${t.type} · ${cols.slice(0, 5).map((c) => c.name).join(', ')}${cols.length > 5 ? '...' : ''}`,
          insertText: t.name,
          range,
        });
        if (includeAllCols && (referencedTables.size === 0 || referencedTables.has(t.name.toLowerCase()))) {
          for (const c of cols) {
            if (seenCol.has(c.name) && referencedTables.size === 0) continue;
            seenCol.add(c.name);
            suggestions.push({
              label: c.name,
              kind: monaco.languages.CompletionItemKind.Field,
              detail: `${t.name}.${c.name} (${c.type})`,
              insertText: c.name,
              range,
            });
          }
        }
      }

      for (const kw of sqlKeywords) {
        suggestions.push({
          label: kw,
          kind: monaco.languages.CompletionItemKind.Keyword,
          detail: 'SQL Keyword',
          insertText: kw,
          range,
        });
      }
      return { suggestions };
    },
  });
}

export { monaco };
