import { FilePreviewMode } from '../types';

export type PreviewFlavor =
  | 'markdown'
  | 'html'
  | 'svg'
  | 'image'
  | 'csv'
  | 'json-api'
  | 'web-code'
  | 'browser';

export function detectPreviewFlavor(
  filePath?: string,
  language?: string,
  isBinary?: boolean
): { flavor: PreviewFlavor; defaultMode: FilePreviewMode; label: string } | null {
  const lower = (filePath || '').toLowerCase();
  const ext = lower.includes('.') ? lower.split('.').pop() || '' : '';
  const lang = (language || '').toLowerCase();

  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif'].includes(ext)) {
    return { flavor: 'image', defaultMode: 'preview', label: 'Image Preview' };
  }
  if (isBinary) return null;

  if (['md', 'mdx', 'markdown'].includes(ext) || lang === 'markdown') {
    return { flavor: 'markdown', defaultMode: 'split', label: 'Markdown Preview' };
  }
  if (['html', 'htm'].includes(ext) || lang === 'html') {
    return { flavor: 'html', defaultMode: 'split', label: 'WebStorm Live Preview' };
  }
  if (ext === 'svg') {
    return { flavor: 'svg', defaultMode: 'split', label: 'SVG Live Studio' };
  }
  if (['csv', 'tsv'].includes(ext)) {
    return { flavor: 'csv', defaultMode: 'editor', label: 'CSV Table' };
  }
  if (['json', 'yaml', 'yml'].includes(ext) || lang === 'json' || lang === 'yaml') {
    return { flavor: 'json-api', defaultMode: 'editor', label: 'JSON / OpenAPI' };
  }
  if (['css', 'scss', 'less', 'jsx', 'tsx', 'vue', 'js', 'ts'].includes(ext)) {
    return { flavor: 'web-code', defaultMode: 'editor', label: 'WebStorm Preview' };
  }
  return null;
}
