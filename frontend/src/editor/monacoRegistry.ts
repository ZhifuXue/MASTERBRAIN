import { ImportedTheme, LiveTemplate } from '../types';

export type SQLSchemaHint = {
  tables?: { name: string; type: string }[];
  columns?: Record<string, { name: string; type: string; primaryKey?: boolean }[]>;
} | null;

interface RegistryHooks {
  onTheme: (theme: ImportedTheme) => void;
  onTemplates: (templates: LiveTemplate[]) => void;
  onSQLSchema: (schema: SQLSchemaHint) => void;
}

const queuedThemes = new Map<string, ImportedTheme>();
let queuedTemplates: LiveTemplate[] = [];
let latestSQLSchema: SQLSchemaHint = null;
let activeHooks: RegistryHooks | null = null;

export function queueImportedTheme(theme: ImportedTheme): void {
  queuedThemes.set(theme.id, theme);
  if (activeHooks) {
    activeHooks.onTheme(theme);
  }
}

export function queueLiveTemplates(templates: LiveTemplate[]): void {
  queuedTemplates = templates || [];
  if (activeHooks && queuedTemplates.length > 0) {
    activeHooks.onTemplates(queuedTemplates);
  }
}

export function queueSQLSchema(schema: SQLSchemaHint): void {
  latestSQLSchema = schema;
  if (activeHooks && schema) {
    activeHooks.onSQLSchema(schema);
  }
}

export function bindMonacoRegistry(hooks: RegistryHooks): void {
  activeHooks = hooks;
  for (const t of queuedThemes.values()) {
    hooks.onTheme(t);
  }
  if (queuedTemplates.length > 0) {
    hooks.onTemplates(queuedTemplates);
  }
  if (latestSQLSchema) {
    hooks.onSQLSchema(latestSQLSchema);
  }
}
