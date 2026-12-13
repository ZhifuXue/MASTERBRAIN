import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { ImportedTheme, LiveTemplate } from '../types';
import { bindMonacoRegistry } from './monacoRegistry';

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

  // Cyber-Minimalist Carbon (Flagship Default Dark)
  monaco.editor.defineTheme('jetlite-darcula', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '5B6B82', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'FF9F43', fontStyle: 'bold' },
      { token: 'string', foreground: '2EE59D' },
      { token: 'number', foreground: '38F2FF' },
      { token: 'type', foreground: '7CF3FF' },
      { token: 'class', foreground: '7CF3FF' },
      { token: 'function', foreground: '38BDF8' },
      { token: 'identifier', foreground: 'DCE7F2' },
      { token: 'annotation', foreground: 'F7C948' },
      { token: 'constant', foreground: '5CE8FF', fontStyle: 'italic' },
      { token: 'tag', foreground: 'FF9F43' },
      { token: 'attribute.name', foreground: '93C5FD' },
      { token: 'attribute.value', foreground: '2EE59D' },
    ],
    colors: {
      'editor.background': '#06090f',
      'editor.foreground': '#dce7f2',
      'editor.lineHighlightBackground': '#0c1320',
      'editor.selectionBackground': '#0b3d54',
      'editorLineNumber.foreground': '#3c4c63',
      'editorLineNumber.activeForeground': '#5ce8ff',
      'editorGutter.background': '#06090f',
      'editorCursor.foreground': '#24e3ff',
      'editorIndentGuide.background1': '#121b28',
      'diffEditor.insertedTextBackground': '#0e5a3e66',
      'diffEditor.removedTextBackground': '#631d2f66',
    },
  });

  // Tactical Onyx Stealth
  monaco.editor.defineTheme('jetlite-islands', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '626D82', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'F7C948', fontStyle: 'bold' },
      { token: 'string', foreground: '34D399' },
      { token: 'number', foreground: '38F2FF' },
      { token: 'function', foreground: '5CE8FF' },
      { token: 'type', foreground: '93C5FD' },
      { token: 'constant', foreground: 'FF9F43', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#090b10',
      'editor.foreground': '#dde5f0',
      'editor.lineHighlightBackground': '#121620',
      'editor.selectionBackground': '#173a56',
      'editorLineNumber.foreground': '#424c5e',
      'editorLineNumber.activeForeground': '#f7c948',
      'editorGutter.background': '#090b10',
      'editorCursor.foreground': '#f7c948',
      'editorIndentGuide.background1': '#19202c',
    },
  });

  // IntelliJ Light
  monaco.editor.defineTheme('jetlite-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8C8C8C', fontStyle: 'italic' },
      { token: 'keyword', foreground: '0033B3', fontStyle: 'bold' },
      { token: 'string', foreground: '067D17' },
      { token: 'number', foreground: '1750EB' },
      { token: 'function', foreground: '00627A' },
      { token: 'annotation', foreground: '9E880D' },
      { token: 'constant', foreground: '871094', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#080808',
      'editor.lineHighlightBackground': '#f5f8fe',
      'editor.selectionBackground': '#a6d2ff',
      'editorLineNumber.foreground': '#aeb3c2',
      'editorGutter.background': '#ffffff',
    },
  });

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

export function registerLiveTemplates(templates: LiveTemplate[]) {
  if (liveTemplatesRegistered || !templates.length) return;
  liveTemplatesRegistered = true;

  const byLang = new Map<string, LiveTemplate[]>();
  for (const t of templates) {
    const arr = byLang.get(t.language) || [];
    arr.push(t);
    byLang.set(t.language, arr);
  }

  for (const [lang, list] of byLang.entries()) {
    monaco.languages.registerCompletionItemProvider(lang, {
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
  }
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
    'UPDATE', 'SET', 'DELETE FROM', 'CREATE TABLE', 'ALTER TABLE', 'INDEX',
    'DISTINCT', 'COUNT(*)', 'EXPLAIN', 'AND', 'OR', 'IN', 'IS NULL', 'IS NOT NULL',
  ];

  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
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

      // Table.Column dot-completion
      const dotMatch = linePrefix.match(/([A-Za-z_][A-Za-z0-9_]*)\.\w*$/);
      if (dotMatch && liveSQLSchema?.columns) {
        const tbl = dotMatch[1];
        const cols = liveSQLSchema.columns[tbl] ||
          Object.entries(liveSQLSchema.columns).find(([k]) => k.toLowerCase() === tbl.toLowerCase())?.[1] || [];
        for (const c of cols) {
          suggestions.push({
            label: c.name,
            kind: c.primaryKey ? monaco.languages.CompletionItemKind.Constant : monaco.languages.CompletionItemKind.Field,
            detail: `${tbl}.${c.name} (${c.type}${c.primaryKey ? ' PK' : ''})`,
            insertText: c.name,
            range,
          });
        }
        if (suggestions.length > 0) return { suggestions };
      }

      // Live tables & views
      for (const t of liveSQLSchema?.tables || []) {
        const cols = liveSQLSchema?.columns?.[t.name] || [];
        suggestions.push({
          label: t.name,
          kind: monaco.languages.CompletionItemKind.Struct,
          detail: `${t.type} · ${cols.slice(0, 5).map((c) => c.name).join(', ')}${cols.length > 5 ? '...' : ''}`,
          insertText: t.name,
          range,
        });
        for (const c of cols) {
          suggestions.push({
            label: c.name,
            kind: monaco.languages.CompletionItemKind.Field,
            detail: `${t.name}.${c.name} (${c.type})`,
            insertText: c.name,
            range,
          });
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

let sqlCompletionRegistered = false;
let liveSQLSchema: { tables?: { name: string; type: string }[]; columns?: Record<string, { name: string; type: string; primaryKey?: boolean }[]> } | null = null;

export { monaco };
