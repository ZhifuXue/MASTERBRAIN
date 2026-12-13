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

  // Authentic JetBrains Darcula / New UI Dark theme
  monaco.editor.defineTheme('jetlite-darcula', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '7A7E85', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'CF8E6D', fontStyle: 'bold' },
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
      'editor.background': '#15171c',
      'editor.foreground': '#c8ccd4',
      'editor.lineHighlightBackground': '#1d212a',
      'editor.selectionBackground': '#264780',
      'editorLineNumber.foreground': '#4a5162',
      'editorLineNumber.activeForeground': '#aeb5c4',
      'editorGutter.background': '#15171c',
      'editorCursor.foreground': '#e4e8f0',
      'editorIndentGuide.background1': '#242934',
      'diffEditor.insertedTextBackground': '#254a3688',
      'diffEditor.removedTextBackground': '#52252b88',
    },
  });

  // JetBrains Islands Dark (Midnight Obsidian Pro)
  monaco.editor.defineTheme('jetlite-islands', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '697286', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'e89b66', fontStyle: 'bold' },
      { token: 'string', foreground: '6ec898' },
      { token: 'number', foreground: '4fc0cf' },
      { token: 'function', foreground: '6ea4ff' },
      { token: 'type', foreground: '58c7d8' },
      { token: 'constant', foreground: 'd9a959', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#101218',
      'editor.foreground': '#d5dae6',
      'editor.lineHighlightBackground': '#171b24',
      'editor.selectionBackground': '#264273',
      'editorLineNumber.foreground': '#454c5e',
      'editorLineNumber.activeForeground': '#aeb6c8',
      'editorGutter.background': '#101218',
      'editorCursor.foreground': '#e6eaf2',
      'editorIndentGuide.background1': '#1f2430',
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
