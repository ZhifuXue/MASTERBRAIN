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

  // JetBrains New UI Dark — Calm Studio Graphite & Authentic Darcula/Islands Syntax
  monaco.editor.defineTheme('jetlite-darcula', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '7A7E85', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'CF8E6D' },
      { token: 'string', foreground: '6AAB73' },
      { token: 'number', foreground: '2AACB8' },
      { token: 'type', foreground: 'BCBEC4' },
      { token: 'class', foreground: 'BCBEC4' },
      { token: 'function', foreground: '56A8F5' },
      { token: 'identifier', foreground: 'BCBEC4' },
      { token: 'annotation', foreground: 'B3AE60' },
      { token: 'constant', foreground: 'C77DBB', fontStyle: 'italic' },
      { token: 'tag', foreground: 'D5B778' },
      { token: 'attribute.name', foreground: 'BABABA' },
      { token: 'attribute.value', foreground: '6AAB73' },
    ],
    colors: {
      'editor.background': '#16181d',
      'editor.foreground': '#bcbec4',
      'editor.lineHighlightBackground': '#1e222a',
      'editor.selectionBackground': '#214283',
      'editor.inactiveSelectionBackground': '#1d2d4a',
      'editorLineNumber.foreground': '#4e5461',
      'editorLineNumber.activeForeground': '#a7b0c2',
      'editorGutter.background': '#16181d',
      'editorCursor.foreground': '#ced0d6',
      'editorIndentGuide.background1': '#252932',
      'editorIndentGuide.activeBackground1': '#394150',
      'diffEditor.insertedTextBackground': '#224f3655',
      'diffEditor.removedTextBackground': '#5c242e55',
    },
  });

  // Obsidian Studio — Deeper Neutral Low-Glare Dark
  monaco.editor.defineTheme('jetlite-islands', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6E7480', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'D49573' },
      { token: 'string', foreground: '70B37A' },
      { token: 'number', foreground: '39B5C2' },
      { token: 'function', foreground: '61AEF7' },
      { token: 'type', foreground: 'C5C8CE' },
      { token: 'annotation', foreground: 'C0BA68' },
      { token: 'constant', foreground: 'CE85C2', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#12141a',
      'editor.foreground': '#c4c7ce',
      'editor.lineHighlightBackground': '#1a1e26',
      'editor.selectionBackground': '#234482',
      'editorLineNumber.foreground': '#474e5c',
      'editorLineNumber.activeForeground': '#a4adc0',
      'editorGutter.background': '#12141a',
      'editorCursor.foreground': '#d4d7de',
      'editorIndentGuide.background1': '#212530',
      'diffEditor.insertedTextBackground': '#224f3655',
      'diffEditor.removedTextBackground': '#5c242e55',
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
      'editor.foreground': '#171c26',
      'editor.lineHighlightBackground': '#f5f7fc',
      'editor.selectionBackground': '#b5d5ff',
      'editorLineNumber.foreground': '#a6adbc',
      'editorLineNumber.activeForeground': '#485063',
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
