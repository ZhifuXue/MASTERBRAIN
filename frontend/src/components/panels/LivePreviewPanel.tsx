import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronDown, ChevronRight, Code2, Copy, ExternalLink, Eye, FileText,
  Globe, Image as ImageIcon, Laptop, ListTree, Maximize2, Monitor, Moon, Play,
  RefreshCw, Search, Smartphone, Sun, Table2, Tablet, Terminal, Trash2, ZoomIn, ZoomOut,
} from 'lucide-react';
import { api, getApiConfig } from '../../api/client';
import { FilePreviewMode, PortProcess } from '../../types';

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
    return { flavor: 'csv', defaultMode: 'editor', label: 'CSV Table Preview' };
  }
  if (['json', 'yaml', 'yml'].includes(ext) || lang === 'json' || lang === 'yaml') {
    return { flavor: 'json-api', defaultMode: 'editor', label: 'JSON / OpenAPI Preview' };
  }
  if (['css', 'scss', 'less', 'jsx', 'tsx', 'vue', 'js', 'ts'].includes(ext)) {
    return { flavor: 'web-code', defaultMode: 'editor', label: 'WebStorm Preview' };
  }
  return null;
}

interface LivePreviewPanelProps {
  flavor: PreviewFlavor;
  filePath?: string;
  relPath?: string;
  workspaceRoot?: string;
  content?: string;
  scrollFraction?: number;
  initialUrl?: string;
  onUpdateContent?: (nextContent: string) => void;
  onJumpToLine?: (line: number) => void;
  onRunSnippet?: (lang: string, code: string) => void;
  onCreateHttpScratch?: (httpText: string) => void;
}

async function openUrlInSystemBrowser(url: string) {
  if (!url) return;
  try {
    if (window.jetlite?.openExternal) {
      await window.jetlite.openExternal(url);
      return;
    }
  } catch {}
  try {
    await api('/api/system/open-url', { method: 'POST', body: JSON.stringify({ url }) });
    return;
  } catch {}
  window.open(url, '_blank', 'noopener,noreferrer');
}

function buildRawAssetUrl(targetPath: string, baseDir?: string): string {
  const { base, token } = getApiConfig();
  const usp = new URLSearchParams({ path: targetPath });
  if (baseDir) usp.set('base', baseDir);
  if (token) usp.set('token', token);
  return `${base}/api/preview/raw?${usp.toString()}`;
}

function buildWorkspacePreviewUrl(relPath: string): string {
  const { base, token } = getApiConfig();
  const seg = token || 'local';
  const cleanRel = (relPath || 'index.html').replace(/\\/g, '/').replace(/^\/+/, '');
  const encodedRel = cleanRel
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/');
  return `${base}/preview/${seg}/${encodedRel}`;
}

function dirnameOf(p?: string): string {
  if (!p) return '';
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx > 0 ? p.slice(0, idx) : '';
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==================== LIGHTWEIGHT BUILT-IN MERMAID SVG ENGINE ====================
function renderMermaidSvg(code: string): string {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  if (lines.length === 0) return '';

  const header = lines[0].toLowerCase();

  // Sequence Diagram Renderer
  if (header.startsWith('sequencediagram')) {
    const actors: string[] = [];
    const msgs: { from: string; to: string; text: string; dashed: boolean }[] = [];
    const ensureActor = (a: string) => {
      const clean = a.trim();
      if (clean && !actors.includes(clean)) actors.push(clean);
      return clean;
    };
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i];
      const pm = l.match(/^(?:participant|actor)\s+([A-Za-z0-9_\u4e00-\u9fa5-]+)(?:\s+as\s+(.+))?$/i);
      if (pm) {
        ensureActor(pm[2] || pm[1]);
        continue;
      }
      const mm = l.match(/^([A-Za-z0-9_\u4e00-\u9fa5-]+)\s*(-->>|--?>|->>|->)\s*([A-Za-z0-9_\u4e00-\u9fa5-]+)\s*:\s*(.*)$/);
      if (mm) {
        const from = ensureActor(mm[1]);
        const to = ensureActor(mm[3]);
        msgs.push({ from, to, text: mm[4].trim(), dashed: mm[2].startsWith('--') });
      }
    }
    if (actors.length === 0) return '';
    const colW = 165;
    const width = Math.max(360, actors.length * colW + 40);
    const height = 95 + msgs.length * 46;
    const actorX = (a: string) => 30 + actors.indexOf(a) * colW + 65;

    let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;height:auto;display:block;margin:0 auto" xmlns="http://www.w3.org/2000/svg">`;
    svg += `<defs><marker id="m-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#5ce8ff"/></marker></defs>`;
    actors.forEach((a) => {
      const cx = actorX(a);
      svg += `<line x1="${cx}" y1="44" x2="${cx}" y2="${height - 18}" stroke="rgba(92,232,255,0.22)" stroke-dasharray="4 3"/>`;
      svg += `<rect x="${cx - 56}" y="12" width="112" height="30" rx="6" fill="#0d1522" stroke="rgba(92,232,255,0.48)"/>`;
      svg += `<text x="${cx}" y="31" text-anchor="middle" fill="#eaf2f8" font-size="12" font-family="Inter,sans-serif" font-weight="600">${escapeHtml(a.slice(0, 15))}</text>`;
    });
    msgs.forEach((m, idx) => {
      const y = 74 + idx * 44;
      const x1 = actorX(m.from);
      const x2 = actorX(m.to);
      if (x1 === x2) {
        svg += `<path d="M ${x1} ${y} L ${x1 + 36} ${y} L ${x1 + 36} ${y + 18} L ${x1 + 4} ${y + 18}" fill="none" stroke="#5ce8ff" stroke-width="1.4" marker-end="url(#m-arr)"/>`;
        svg += `<text x="${x1 + 42}" y="${y + 13}" fill="#9fb3c8" font-size="11">${escapeHtml(m.text)}</text>`;
      } else {
        svg += `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${m.dashed ? '#19f0a0' : '#5ce8ff'}" stroke-width="1.5" ${m.dashed ? 'stroke-dasharray="5 3"' : ''} marker-end="url(#m-arr)"/>`;
        svg += `<text x="${(x1 + x2) / 2}" y="${y - 6}" text-anchor="middle" fill="#dce7f2" font-size="11">${escapeHtml(m.text)}</text>`;
      }
    });
    svg += `</svg>`;
    return svg;
  }

  // Flowchart / Graph TD / LR Renderer
  const isLR = /\b(lr|rl)\b/i.test(header);
  const nodes = new Map<string, string>();
  const edges: { from: string; to: string; label: string }[] = [];

  const parseNodeToken = (raw: string): string => {
    const t = raw.trim();
    const m = t.match(/^([A-Za-z0-9_.-]+)\s*(?:\["?([^"\]]+)"?\]|\("?([^"\)]+)"?\)|\{"?([^"\}]+)"?\})?$/);
    if (m) {
      const id = m[1];
      const lbl = m[2] || m[3] || m[4] || nodes.get(id) || id;
      nodes.set(id, lbl);
      return id;
    }
    nodes.set(t, nodes.get(t) || t);
    return t;
  };

  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^(subgraph|end|style|classDef|class|click)\b/i.test(l)) continue;
    const em = l.match(/^(.+?)\s*(?:-->|---|-\.->|==>)(?:\|([^|]+)\|)?\s*(.+)$/);
    if (em) {
      const from = parseNodeToken(em[1]);
      const to = parseNodeToken(em[3]);
      edges.push({ from, to, label: (em[2] || '').trim() });
    } else {
      parseNodeToken(l);
    }
  }

  const nodeList = Array.from(nodes.entries());
  if (nodeList.length === 0) return '';

  // Simple layered layout
  const indeg = new Map<string, number>();
  nodeList.forEach(([id]) => indeg.set(id, 0));
  edges.forEach((e) => indeg.set(e.to, (indeg.get(e.to) || 0) + 1));

  const level = new Map<string, number>();
  nodeList.forEach(([id]) => level.set(id, 0));
  for (let pass = 0; pass < nodeList.length; pass++) {
    edges.forEach((e) => {
      const nextLv = Math.min(12, (level.get(e.from) || 0) + 1);
      if (nextLv > (level.get(e.to) || 0)) level.set(e.to, nextLv);
    });
  }

  const buckets = new Map<number, [string, string][]>();
  nodeList.forEach((entry) => {
    const lv = level.get(entry[0]) || 0;
    const arr = buckets.get(lv) || [];
    arr.push(entry);
    buckets.set(lv, arr);
  });

  const maxLv = Math.max(...Array.from(buckets.keys()), 0);
  const maxPerBucket = Math.max(...Array.from(buckets.values()).map((b) => b.length), 1);
  const nodeW = 148;
  const nodeH = 38;
  const gapMain = isLR ? 195 : 74;
  const gapCross = isLR ? 62 : 172;

  const width = isLR ? (maxLv + 1) * gapMain + 40 : Math.max(320, maxPerBucket * gapCross + 40);
  const height = isLR ? Math.max(120, maxPerBucket * gapCross + 36) : (maxLv + 1) * gapMain + 24;

  const coords = new Map<string, { x: number; y: number }>();
  buckets.forEach((items, lv) => {
    items.forEach(([id], idx) => {
      if (isLR) {
        const totalH = items.length * gapCross;
        const startY = (height - totalH) / 2 + gapCross / 2;
        coords.set(id, { x: 24 + lv * gapMain + nodeW / 2, y: startY + idx * gapCross });
      } else {
        const totalW = items.length * gapCross;
        const startX = (width - totalW) / 2 + gapCross / 2;
        coords.set(id, { x: startX + idx * gapCross, y: 18 + lv * gapMain + nodeH / 2 });
      }
    });
  });

  let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;height:auto;display:block;margin:0 auto" xmlns="http://www.w3.org/2000/svg">`;
  svg += `<defs><marker id="f-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="#00d2ee"/></marker></defs>`;

  edges.forEach((e) => {
    const p1 = coords.get(e.from);
    const p2 = coords.get(e.to);
    if (!p1 || !p2) return;
    const x1 = isLR ? p1.x + nodeW / 2 : p1.x;
    const y1 = isLR ? p1.y : p1.y + nodeH / 2;
    const x2 = isLR ? p2.x - nodeW / 2 : p2.x;
    const y2 = isLR ? p2.y : p2.y - nodeH / 2;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const d = isLR
      ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
    svg += `<path d="${d}" fill="none" stroke="rgba(0,210,238,0.68)" stroke-width="1.6" marker-end="url(#f-arr)"/>`;
    if (e.label) {
      svg += `<rect x="${mx - 28}" y="${my - 9}" width="56" height="17" rx="4" fill="#070b12" stroke="rgba(92,232,255,0.28)"/>`;
      svg += `<text x="${mx}" y="${my + 3}" text-anchor="middle" fill="#7cf3ff" font-size="10">${escapeHtml(e.label.slice(0, 12))}</text>`;
    }
  });

  nodeList.forEach(([id, lbl]) => {
    const p = coords.get(id);
    if (!p) return;
    svg += `<rect x="${p.x - nodeW / 2}" y="${p.y - nodeH / 2}" width="${nodeW}" height="${nodeH}" rx="7" fill="#0c131f" stroke="rgba(92,232,255,0.45)" stroke-width="1.2"/>`;
    svg += `<text x="${p.x}" y="${p.y + 4}" text-anchor="middle" fill="#eaf2f8" font-size="11.5" font-family="Inter,sans-serif" font-weight="600">${escapeHtml(lbl.slice(0, 18))}</text>`;
  });

  svg += `</svg>`;
  return svg;
}

// ==================== GFM MARKDOWN AST BLOCK PARSER ====================
interface MdHeading {
  level: number;
  text: string;
  id: string;
  line: number;
}

interface MdBlock {
  kind:
    | 'heading'
    | 'code'
    | 'mermaid'
    | 'table'
    | 'alert'
    | 'blockquote'
    | 'list'
    | 'hr'
    | 'math'
    | 'html-svg'
    | 'paragraph';
  line: number;
  level?: number;
  id?: string;
  text?: string;
  lang?: string;
  alertType?: 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';
  headers?: string[];
  aligns?: ('left' | 'center' | 'right')[];
  rows?: string[][];
  ordered?: boolean;
  items?: { text: string; checked?: boolean; line: number }[];
}

function slugifyHeading(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[`*_~[\]()]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^\w\u4e00-\u9fa5-]/g, '') || 'section'
  );
}

function parseMarkdownBlocks(src: string): { blocks: MdBlock[]; headings: MdHeading[] } {
  const lines = (src || '').split(/\r?\n/);
  const blocks: MdBlock[] = [];
  const headings: MdHeading[] = [];
  let i = 0;

  // Optional YAML frontmatter table at line 0
  if (lines[0]?.trim() === '---') {
    let endFm = -1;
    for (let j = 1; j < Math.min(lines.length, 40); j++) {
      if (lines[j].trim() === '---') {
        endFm = j;
        break;
      }
    }
    if (endFm > 0) {
      const fmRows: string[][] = [];
      for (let j = 1; j < endFm; j++) {
        const kv = lines[j].match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
        if (kv) fmRows.push([kv[1], kv[2]]);
      }
      if (fmRows.length > 0) {
        blocks.push({
          kind: 'table',
          line: 1,
          headers: ['Metadata', 'Value'],
          aligns: ['left', 'left'],
          rows: fmRows,
        });
      }
      i = endFm + 1;
    }
  }

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lineNum = i + 1;

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([^\s`~]*)/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = (fenceMatch[2] || '').toLowerCase();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const body = buf.join('\n');
      if (lang === 'mermaid') {
        blocks.push({ kind: 'mermaid', line: lineNum, text: body });
      } else {
        blocks.push({ kind: 'code', line: lineNum, lang, text: body });
      }
      continue;
    }

    // Display Math $$ ... $$
    if (trimmed.startsWith('$$')) {
      if (trimmed.endsWith('$$') && trimmed.length > 4) {
        blocks.push({ kind: 'math', line: lineNum, text: trimmed.slice(2, -2).trim() });
        i++;
        continue;
      }
      const buf: string[] = [trimmed.slice(2)];
      i++;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        buf.push(lines[i].trim().slice(0, -2));
        i++;
      }
      blocks.push({ kind: 'math', line: lineNum, text: buf.join('\n').trim() });
      continue;
    }

    // Inline multi-line <svg ...>...</svg>
    if (trimmed.startsWith('<svg')) {
      const buf: string[] = [raw];
      while (i + 1 < lines.length && !buf.join('\n').includes('</svg>')) {
        i++;
        buf.push(lines[i]);
      }
      i++;
      blocks.push({ kind: 'html-svg', line: lineNum, text: buf.join('\n') });
      continue;
    }

    // Horizontal Rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'hr', line: lineNum });
      i++;
      continue;
    }

    // ATX Heading (# .. ######)
    const hm = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hm) {
      const level = hm[1].length;
      const text = hm[2];
      const id = `${slugifyHeading(text)}-${lineNum}`;
      headings.push({ level, text, id, line: lineNum });
      blocks.push({ kind: 'heading', line: lineNum, level, text, id });
      i++;
      continue;
    }

    // GFM Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const splitCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitCells(lines[i]);
      const alignCells = splitCells(lines[i + 1]);
      const aligns: ('left' | 'center' | 'right')[] = alignCells.map((a) =>
        a.startsWith(':') && a.endsWith(':') ? 'center' : a.endsWith(':') ? 'right' : 'left'
      );
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitCells(lines[i]));
        i++;
      }
      blocks.push({ kind: 'table', line: lineNum, headers, aligns, rows });
      continue;
    }

    // Blockquote & GitHub Alerts (> [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION])
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const alertMatch = qLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
      if (alertMatch) {
        const alertType = alertMatch[1].toUpperCase() as MdBlock['alertType'];
        const rest = [alertMatch[2], ...qLines.slice(1)].filter(Boolean).join('\n');
        blocks.push({ kind: 'alert', line: lineNum, alertType, text: rest });
      } else {
        blocks.push({ kind: 'blockquote', line: lineNum, text: qLines.join('\n') });
      }
      continue;
    }

    // Unordered / Task / Ordered Lists
    const ulMatch = raw.match(/^\s*[-*+]\s+(.*)$/);
    const olMatch = raw.match(/^\s*\d+\.\s+(.*)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: { text: string; checked?: boolean; line: number }[] = [];
      while (i < lines.length) {
        const l = lines[i];
        const m = ordered ? l.match(/^\s*\d+\.\s+(.*)$/) : l.match(/^\s*[-*+]\s+(.*)$/);
        if (!m) break;
        const itemText = m[1];
        const taskM = itemText.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskM) {
          items.push({ text: taskM[2], checked: taskM[1].toLowerCase() === 'x', line: i + 1 });
        } else {
          items.push({ text: itemText, line: i + 1 });
        }
        i++;
      }
      blocks.push({ kind: 'list', line: lineNum, ordered, items });
      continue;
    }

    // Paragraph
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|`{3,}|~{3,}|>\s?|[-*+]\s|\d+\.\s|(-{3,}|\*{3,}|_{3,})$|\$\$)/.test(lines[i].trim())
    ) {
      pLines.push(lines[i]);
      i++;
    }
    if (pLines.length === 0) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ kind: 'paragraph', line: lineNum, text: pLines.join('\n') });
  }

  return { blocks, headings };
}

// Inline Markdown formatter (images, links, inline code, bold, italic, strike, kbd, inline math)
function renderInlineNodes(text: string, baseDir?: string): React.ReactNode[] {
  if (!text) return [];
  const pattern =
    /(!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|<kbd>([^<]+)<\/kbd>|\$([^$\n]+)\$|<img\s+[^>]*src=["']([^"']+)["'][^>]*>)/g;

  const out: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  const resolveImgSrc = (rawSrc: string) => {
    const clean = rawSrc.trim().split(/\s+/)[0].replace(/^['"]|['"]$/g, '');
    if (/^(https?:|data:|blob:)/i.test(clean)) return clean;
    return buildRawAssetUrl(clean, baseDir);
  };

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push(text.slice(lastIdx, match.index));
    }
    key++;
    if (match[1].startsWith('![')) {
      const alt = match[2] || '';
      const src = resolveImgSrc(match[3] || '');
      out.push(
        <img
          key={key}
          src={src}
          alt={alt}
          style={{ maxWidth: '100%', borderRadius: 7, margin: '6px 0', border: '1px solid var(--border)' }}
        />
      );
    } else if (match[12]) {
      const src = resolveImgSrc(match[12]);
      const wMatch = match[1].match(/width=["']?(\d+)["']?/i);
      out.push(
        <img
          key={key}
          src={src}
          alt=""
          style={{
            maxWidth: '100%',
            width: wMatch ? Number(wMatch[1]) : undefined,
            borderRadius: 7,
            verticalAlign: 'middle',
          }}
        />
      );
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const label = match[4];
      const href = match[5].trim();
      out.push(
        <a
          key={key}
          href={href}
          onClick={(e) => {
            e.preventDefault();
            if (/^https?:\/\//i.test(href)) {
              openUrlInSystemBrowser(href);
            } else if (href.startsWith('#')) {
              const targetEl = document.querySelector(`[data-heading-slug="${href.slice(1)}"]`);
              targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          }}
          style={{ color: 'var(--accent-text)', textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}
        >
          {renderInlineNodes(label, baseDir)}
        </a>
      );
    } else if (match[6] !== undefined) {
      out.push(
        <code
          key={key}
          className="mono"
          style={{
            padding: '1.5px 5.5px',
            borderRadius: 4,
            fontSize: '0.9em',
            background: 'rgba(0, 210, 238, 0.1)',
            border: '1px solid rgba(92, 232, 255, 0.2)',
            color: 'var(--accent-text)',
          }}
        >
          {match[6]}
        </code>
      );
    } else if (match[7] !== undefined) {
      out.push(<strong key={key} style={{ fontWeight: 700 }}>{match[7]}</strong>);
    } else if (match[8] !== undefined) {
      out.push(<del key={key} style={{ opacity: 0.65 }}>{match[8]}</del>);
    } else if (match[9] !== undefined) {
      out.push(<em key={key}>{match[9]}</em>);
    } else if (match[10] !== undefined) {
      out.push(<span key={key} className="kbd">{match[10]}</span>);
    } else if (match[11] !== undefined) {
      out.push(
        <span
          key={key}
          className="mono"
          style={{
            padding: '1px 5px',
            borderRadius: 4,
            background: 'rgba(25, 240, 160, 0.08)',
            color: 'var(--green-bright)',
            fontStyle: 'italic',
          }}
        >
          {match[11]}
        </span>
      );
    }
    lastIdx = pattern.lastIndex;
  }

  if (lastIdx < text.length) {
    out.push(text.slice(lastIdx));
  }
  return out;
}

// RFC-4180 CSV / TSV parser
function parseDelimitedGrid(raw: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const text = (raw || '').slice(0, 400_000);

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(cell);
        cell = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell);
        if (row.some((c) => c.length > 0) || rows.length > 0) rows.push(row);
        row = [];
        cell = '';
        if (rows.length >= 1000) break;
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// Lightweight OpenAPI / Swagger YAML-or-JSON detector & endpoint extractor
interface OpenApiSummary {
  title: string;
  version: string;
  description?: string;
  serverUrl: string;
  endpoints: { method: string; path: string; summary: string }[];
}

function tryExtractOpenApi(content: string): OpenApiSummary | null {
  const trimmed = (content || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (!obj || (!obj.openapi && !obj.swagger) || !obj.paths) return null;
      const endpoints: { method: string; path: string; summary: string }[] = [];
      for (const [p, ops] of Object.entries<any>(obj.paths || {})) {
        for (const m of ['get', 'post', 'put', 'delete', 'patch', 'options', 'head']) {
          if (ops && ops[m]) {
            endpoints.push({
              method: m.toUpperCase(),
              path: p,
              summary: ops[m].summary || ops[m].operationId || ops[m].description || '',
            });
          }
        }
      }
      return {
        title: obj.info?.title || 'OpenAPI Specification',
        version: obj.info?.version || String(obj.openapi || obj.swagger),
        description: obj.info?.description,
        serverUrl: obj.servers?.[0]?.url || (obj.host ? `https://${obj.host}${obj.basePath || ''}` : 'http://localhost:8080'),
        endpoints,
      };
    } catch {
      return null;
    }
  }
  // Simple YAML OpenAPI detection
  if (!/^(openapi|swagger)\s*:/m.test(trimmed) || !/^paths\s*:/m.test(trimmed)) return null;
  const titleM = trimmed.match(/^\s*title\s*:\s*["']?([^"'\n]+)["']?/m);
  const verM = trimmed.match(/^\s*version\s*:\s*["']?([^"'\n]+)["']?/m);
  const endpoints: { method: string; path: string; summary: string }[] = [];
  const lines = trimmed.split(/\r?\n/);
  let inPaths = false;
  let curPath = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^paths\s*:/.test(l)) {
      inPaths = true;
      continue;
    }
    if (inPaths && /^[A-Za-z0-9_-]+\s*:/.test(l)) {
      inPaths = false;
      continue;
    }
    if (!inPaths) continue;
    const pm = l.match(/^\s{2}(\/[^\s:]*)\s*:/);
    if (pm) {
      curPath = pm[1];
      continue;
    }
    const mm = l.match(/^\s{4}(get|post|put|delete|patch)\s*:/i);
    if (mm && curPath) {
      let sum = '';
      for (let j = i + 1; j < Math.min(lines.length, i + 7); j++) {
        const sm = lines[j].match(/^\s{6,}summary\s*:\s*["']?([^"'\n]+)["']?/);
        if (sm) {
          sum = sm[1];
          break;
        }
      }
      endpoints.push({ method: mm[1].toUpperCase(), path: curPath, summary: sum });
    }
  }
  return {
    title: titleM?.[1]?.trim() || 'OpenAPI YAML Spec',
    version: verM?.[1]?.trim() || '3.0',
    serverUrl: 'http://localhost:8080',
    endpoints,
  };
}

// ==================== MAIN COMPONENT ====================
export const LivePreviewPanel: React.FC<LivePreviewPanelProps> = ({
  flavor,
  filePath,
  relPath,
  workspaceRoot,
  content = '',
  scrollFraction,
  initialUrl,
  onUpdateContent,
  onJumpToLine,
  onRunSnippet,
  onCreateHttpScratch,
}) => {
  const baseDir = useMemo(() => dirnameOf(filePath) || workspaceRoot || '', [filePath, workspaceRoot]);

  // ---------- Markdown State ----------
  const [mdTocOpen, setMdTocOpen] = useState(false);
  const [mdSyncScroll, setMdSyncScroll] = useState(true);
  const [mdPaperLight, setMdPaperLight] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const mdScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (flavor !== 'markdown' || !mdSyncScroll || scrollFraction === undefined || !mdScrollRef.current) return;
    const el = mdScrollRef.current;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = Math.round(max * scrollFraction);
  }, [flavor, mdSyncScroll, scrollFraction]);

  // ---------- WebStorm HTML / Browser Preview State ----------
  type ViewportPreset = 'full' | 'desktop' | 'tablet' | 'mobile';
  const [viewport, setViewport] = useState<ViewportPreset>('full');
  const [autoReload, setAutoReload] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [debouncedHtml, setDebouncedHtml] = useState(content);
  const [webSourceMode, setWebSourceMode] = useState<'buffer' | 'url'>(
    flavor === 'browser' || initialUrl ? 'url' : 'buffer'
  );
  const [customUrl, setCustomUrl] = useState(initialUrl || '');
  const [activeUrl, setActiveUrl] = useState(initialUrl || '');
  const [devPorts, setDevPorts] = useState<PortProcess[]>([]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleLogs, setConsoleLogs] = useState<{ level: string; msg: string; time: string }[]>([]);

  useEffect(() => {
    setDebouncedHtml(content);
    setConsoleLogs([]);
    setWebSourceMode(flavor === 'browser' || initialUrl ? 'url' : 'buffer');
  }, [flavor, filePath, initialUrl]);

  useEffect(() => {
    if (!autoReload) return;
    const t = setTimeout(() => setDebouncedHtml(content), 140);
    return () => clearTimeout(t);
  }, [content, autoReload]);

  useEffect(() => {
    if (reloadNonce > 0) setDebouncedHtml(content);
  }, [reloadNonce]);

  useEffect(() => {
    if (flavor !== 'html' && flavor !== 'web-code' && flavor !== 'browser') return;
    api<PortProcess[]>('/api/system/ports')
      .then((list) => {
        const webPorts = (list || []).filter((p) => p.port >= 1024 && p.port !== 47921);
        setDevPorts(webPorts.slice(0, 8));
        if ((flavor === 'browser') && !activeUrl) {
          const preferred = webPorts.find((p) => [5173, 3000, 8080, 4200, 4321, 8000].includes(p.port));
          if (preferred) {
            const u = `http://localhost:${preferred.port}`;
            setCustomUrl(u);
            setActiveUrl(u);
          } else {
            const wsUrl = buildWorkspacePreviewUrl('index.html');
            setCustomUrl(wsUrl);
            setActiveUrl(wsUrl);
          }
        }
      })
      .catch(() => {});
  }, [flavor]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (!ev.data || ev.data.__masterbrainPreviewConsole !== true) return;
      const now = new Date();
      const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
      setConsoleLogs((prev) => [...prev.slice(-79), { level: ev.data.level || 'log', msg: String(ev.data.msg || ''), time: ts }]);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // ---------- SVG & Image Inspector State ----------
  const [imgZoom, setImgZoom] = useState(100);
  const [imgBg, setImgBg] = useState<'checker' | 'dark' | 'light'>('checker');
  const [naturalDim, setNaturalDim] = useState<{ w: number; h: number } | null>(null);

  // ---------- CSV & JSON State ----------
  const [gridQuery, setGridQuery] = useState('');
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  // ---------- All Derived Memoized Models (Unconditional Hook Order!) ----------
  const parsedMd = useMemo(
    () => (flavor === 'markdown' ? parseMarkdownBlocks(content) : { blocks: [], headings: [] }),
    [flavor, content]
  );

  const csvDelim = (filePath || '').toLowerCase().endsWith('.tsv') ? '\t' : ',';
  const csvGrid = useMemo(
    () => (flavor === 'csv' ? parseDelimitedGrid(content, csvDelim) : []),
    [flavor, content, csvDelim]
  );
  const csvBodyRows = useMemo(() => {
    if (flavor !== 'csv') return [];
    const q = gridQuery.trim().toLowerCase();
    let rows = csvGrid.slice(1);
    if (q) {
      rows = rows.filter((r) => r.some((c) => c.toLowerCase().includes(q)));
    }
    if (sortCol !== null) {
      rows = [...rows].sort((a, b) => {
        const av = a[sortCol] || '';
        const bv = b[sortCol] || '';
        const an = Number(av);
        const bn = Number(bv);
        const cmp = !isNaN(an) && !isNaN(bn) && av !== '' && bv !== '' ? an - bn : av.localeCompare(bv);
        return sortAsc ? cmp : -cmp;
      });
    }
    return rows;
  }, [flavor, csvGrid, gridQuery, sortCol, sortAsc]);

  const openApi = useMemo(
    () => (flavor === 'json-api' ? tryExtractOpenApi(content) : null),
    [flavor, content]
  );
  const parsedJson = useMemo(() => {
    if (flavor !== 'json-api') return { ok: false, err: '', val: null };
    if ((filePath || '').toLowerCase().endsWith('.yaml') || (filePath || '').toLowerCase().endsWith('.yml')) {
      return { ok: false, err: '', val: null };
    }
    try {
      return { ok: true, err: '', val: JSON.parse(content || 'null') };
    } catch (e: any) {
      return { ok: false, err: e.message || String(e), val: null };
    }
  }, [flavor, content, filePath]);

  const workspaceFileUrl = useMemo(() => {
    if (relPath && /\.(html?|svg)$/i.test(relPath)) {
      return buildWorkspacePreviewUrl(relPath);
    }
    return buildWorkspacePreviewUrl('index.html');
  }, [relPath]);

  const baseHrefForBuffer = useMemo(() => {
    const dirRel = dirnameOf((relPath || 'index.html').replace(/\\/g, '/'));
    const prefix = dirRel ? `${dirRel}/` : '';
    return buildWorkspacePreviewUrl(prefix);
  }, [relPath]);

  const consoleBridgeScript = `<script>(function(){
    var send=function(level,args){try{parent.postMessage({__masterbrainPreviewConsole:true,level:level,msg:Array.prototype.map.call(args,function(a){return typeof a==='object'?JSON.stringify(a):String(a)}).join(' ')},'*')}catch(e){}};
    ['log','info','warn','error'].forEach(function(k){var orig=console[k];console[k]=function(){send(k,arguments);if(orig)orig.apply(console,arguments);}});
    window.addEventListener('error',function(e){send('error',[e.message+' ('+(e.filename||'inline')+':'+(e.lineno||0)+')']);});
  })();</script>`;

  const liveSrcDoc = useMemo(() => {
    if (flavor !== 'html' && flavor !== 'web-code' && flavor !== 'browser') return '';
    if (webSourceMode === 'url') return '';
    const ext = (filePath || '').toLowerCase().split('.').pop() || '';

    if (ext === 'css' || ext === 'scss' || ext === 'less') {
      const vars = Array.from(debouncedHtml.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)).slice(0, 18);
      const classes = Array.from(new Set(Array.from(debouncedHtml.matchAll(/\.([A-Za-z_-][A-Za-z0-9_-]*)/g)).map((m) => m[1]))).slice(0, 16);
      return `<!doctype html><html><head><meta charset="utf-8"><base href="${baseHrefForBuffer}">${consoleBridgeScript}<style>
        body{font-family:Inter,-apple-system,sans-serif;padding:20px;margin:0;background:#0a0f17;color:#eaf2f8}
        .spec-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:8px;margin-top:10px}
        .spec-chip{padding:8px 10px;border-radius:6px;border:1px solid rgba(140,195,230,0.16);background:#0f1622;font-size:11.5px;display:flex;align-items:center;gap:8px}
        .swatch{width:18px;height:18px;border-radius:4px;border:1px solid rgba(255,255,255,0.22);flex-shrink:0}
      </style><style>${debouncedHtml}</style></head><body>
        <h3 style="margin:0 0 6px;font-size:14px">WebStorm CSS Live Style Preview · ${escapeHtml(relPath || 'styles.css')}</h3>
        <div style="font-size:12px;opacity:0.72;margin-bottom:14px">实时注入当前样式表（检测到 ${vars.length} 个 CSS 变量 · ${classes.length} 个类选择器）</div>
        ${vars.length > 0 ? `<div class="spec-grid">${vars.map((v) => `<div class="spec-chip"><span class="swatch" style="background:var(${v[1]})"></span><div><div style="font-family:monospace;font-size:11px">${escapeHtml(v[1])}</div><div style="font-size:10px;opacity:0.65">${escapeHtml(v[2].trim().slice(0, 22))}</div></div></div>`).join('')}</div>` : ''}
        <div style="margin-top:18px;padding:14px;border-radius:8px;border:1px dashed rgba(140,195,230,0.2)">
          <div style="font-size:11px;opacity:0.65;margin-bottom:10px">Detected Class Specimens:</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px">${classes.map((c) => `<div class="${escapeHtml(c)}" style="padding:6px 10px;border-radius:5px;border:1px solid rgba(255,255,255,0.12)">.${escapeHtml(c)}</div>`).join('') || '<button class="btn btn-primary">Sample Button</button>'}</div>
        </div>
      </body></html>`;
    }

    if (['js', 'ts', 'jsx', 'tsx', 'vue'].includes(ext)) {
      if (ext === 'vue') {
        const tplMatch = debouncedHtml.match(/<template[^>]*>([\s\S]*?)<\/template>/i);
        const styleMatch = debouncedHtml.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
        return `<!doctype html><html><head><meta charset="utf-8"><base href="${baseHrefForBuffer}">${consoleBridgeScript}<style>body{font-family:Inter,sans-serif;padding:18px;margin:0}${styleMatch ? styleMatch[1] : ''}</style></head><body>${tplMatch ? tplMatch[1] : '<div style="opacity:.7">No &lt;template&gt; block found. Switch address bar to localhost dev server for full Vite HMR.</div>'}</body></html>`;
      }
      if (ext === 'jsx' || ext === 'tsx') {
        const jsxBodyMatch = debouncedHtml.match(/return\s*\(([\s\S]*?)\)\s*;/);
        const markup = (jsxBodyMatch ? jsxBodyMatch[1] : '')
          .replace(/className=/g, 'class=')
          .replace(/\{`([^`]*)`\}/g, '$1')
          .replace(/\{['"]([^'"]*)['"]\}/g, '$1');
        return `<!doctype html><html><head><meta charset="utf-8"><base href="${baseHrefForBuffer}">${consoleBridgeScript}<style>body{font-family:Inter,-apple-system,sans-serif;padding:18px;margin:0;background:#0b1018;color:#eaf2f8}</style></head><body>${markup || `<div style="font-size:12.5px;line-height:1.6"><b>React Component Sandbox</b><br/>可在上方地址栏一键切换至本机运行中的 Vite / Next 开发服务器（如 <code>http://localhost:5173</code> 或 <code>:3000</code>）实时预览完整应用。</div>`}</body></html>`;
      }
      return `<!doctype html><html><head><meta charset="utf-8">${consoleBridgeScript}<style>body{font-family:monospace;padding:16px;background:#080c13;color:#5ce8ff;font-size:12.5px}</style></head><body><div id="app">Running ${escapeHtml(relPath || 'script.js')} — open Console drawer below to inspect output.</div><script>try{\n${debouncedHtml}\n}catch(e){console.error(e.message||e);}</script></body></html>`;
    }

    const raw = debouncedHtml || '';
    const inject = `<base href="${baseHrefForBuffer}">${consoleBridgeScript}`;
    if (/<head[^>]*>/i.test(raw)) {
      return raw.replace(/<head[^>]*>/i, (m) => `${m}${inject}`);
    }
    if (/<html[^>]*>/i.test(raw)) {
      return raw.replace(/<html[^>]*>/i, (m) => `${m}<head>${inject}</head>`);
    }
    return `<!doctype html><html><head><meta charset="utf-8">${inject}</head><body>${raw}</body></html>`;
  }, [flavor, webSourceMode, debouncedHtml, baseHrefForBuffer, filePath, relPath]);

  // =========================================================================
  // 1. MARKDOWN LIVE PREVIEW RENDERER
  // =========================================================================
  if (flavor === 'markdown') {
    const handleToggleCheckbox = (lineOneIndexed: number) => {
      if (!onUpdateContent) return;
      const lines = content.split(/\r?\n/);
      const idx = lineOneIndexed - 1;
      if (idx < 0 || idx >= lines.length) return;
      lines[idx] = lines[idx].replace(/\[([ xX])\]/, (_, cur) => (cur.toLowerCase() === 'x' ? '[ ]' : '[x]'));
      onUpdateContent(lines.join('\n'));
    };

    const alertStyles: Record<string, { border: string; bg: string; fg: string; label: string }> = {
      NOTE: { border: '#00c8e6', bg: 'rgba(0, 200, 230, 0.09)', fg: '#5ce8ff', label: 'NOTE · 说明' },
      TIP: { border: '#19f0a0', bg: 'rgba(25, 240, 160, 0.09)', fg: '#19f0a0', label: 'TIP · 技巧' },
      IMPORTANT: { border: '#38bdf8', bg: 'rgba(56, 189, 248, 0.1)', fg: '#7dd3fc', label: 'IMPORTANT · 重要' },
      WARNING: { border: '#f7c948', bg: 'rgba(247, 201, 72, 0.1)', fg: '#f7c948', label: 'WARNING · 注意' },
      CAUTION: { border: '#ff496c', bg: 'rgba(255, 73, 108, 0.1)', fg: '#ff6b88', label: 'CAUTION · 警告' },
    };

    return (
      <div
        data-testid="markdown-live-preview"
        style={{
          flex: 1,
          minWidth: 0,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          background: mdPaperLight ? '#f8fafc' : 'var(--bg-editor)',
          color: mdPaperLight ? '#0f172a' : 'var(--text-primary)',
          borderLeft: '1px solid var(--border)',
        }}
      >
        {/* Markdown Preview Header Bar */}
        <div
          style={{
            height: 32,
            padding: '0 10px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
            color: 'var(--text-primary)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <FileText size={13} color="var(--accent-text)" />
            <span className="mono" style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-text)', whiteSpace: 'nowrap' }}>
              MD PREVIEW
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {relPath || 'Document.md'} · {parsedMd.headings.length} 章节
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${mdTocOpen ? 'active' : ''}`}
              data-testid="md-toc-toggle-btn"
              style={{ padding: '2px 7px', fontSize: 11, ...(mdTocOpen ? { color: 'var(--accent-text)', background: 'var(--bg-active-soft)' } : {}) }}
              onClick={() => setMdTocOpen((o) => !o)}
              title="显示 / 隐藏 Markdown 章节目录大纲 (Outline TOC)"
            >
              <ListTree size={12} /> 大纲
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ padding: '2px 7px', fontSize: 11, ...(mdSyncScroll ? { color: 'var(--green-bright)' } : { color: 'var(--text-muted)' }) }}
              onClick={() => setMdSyncScroll((s) => !s)}
              title="切换与代码编辑器的双向同步滚动 (Sync Scroll)"
            >
              Sync {mdSyncScroll ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ padding: '2px 6px' }}
              onClick={() => setMdPaperLight((l) => !l)}
              title="切换深色赛博预览 / 亮色纸张阅读背景"
            >
              {mdPaperLight ? <Moon size={12} /> : <Sun size={12} />}
            </button>
          </div>
        </div>

        {/* Body + Floating Glassmorphic TOC Drawer (never squeezes article column in split view!) */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden', position: 'relative' }}>
          {mdTocOpen && (
            <div
              data-testid="md-toc-sidebar"
              style={{
                position: 'absolute',
                top: 8,
                right: 12,
                width: 224,
                maxHeight: 'calc(100% - 18px)',
                zIndex: 25,
                borderRadius: 9,
                border: '1px solid var(--border-strong)',
                background: 'rgba(11, 16, 26, 0.94)',
                backdropFilter: 'blur(12px)',
                boxShadow: '0 14px 36px rgba(0, 0, 0, 0.62)',
                color: 'var(--text-primary)',
                overflowY: 'auto',
                padding: '8px 6px',
              }}
            >
              <div className="mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent-text)', padding: '2px 6px 6px', letterSpacing: '0.06em', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>OUTLINE // 目录</span>
                <span style={{ color: 'var(--text-muted)', cursor: 'pointer' }} onClick={() => setMdTocOpen(false)}>×</span>
              </div>
              {parsedMd.headings.map((h) => (
                <div
                  key={h.id}
                  className="tree-row"
                  style={{ paddingLeft: 6 + (h.level - 1) * 10, height: 25, fontSize: 11.5 }}
                  onClick={() => {
                    onJumpToLine?.(h.line);
                    const el = mdScrollRef.current?.querySelector(`[data-md-id="${h.id}"]`);
                    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {h.text.replace(/[`*_~]/g, '')}
                  </span>
                </div>
              ))}
              {parsedMd.headings.length === 0 && (
                <div style={{ padding: 8, fontSize: 11, color: 'var(--text-muted)' }}>暂无 `#` 标题章节</div>
              )}
            </div>
          )}

          <div
            ref={mdScrollRef}
            className="selectable"
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '20px 24px 44px',
              lineHeight: 1.68,
              fontSize: 13.5,
            }}
          >
            <div style={{ maxWidth: 820, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 13 }}>
              {parsedMd.blocks.map((b, idx) => {
                if (b.kind === 'heading') {
                  const sizes = [24, 19.5, 16, 14.2, 13, 12.2];
                  const fs = sizes[(b.level || 1) - 1] || 14;
                  const slug = slugifyHeading(b.text || '');
                  return (
                    <div
                      key={idx}
                      data-md-id={b.id}
                      data-heading-slug={slug}
                      data-source-line={b.line}
                      onDoubleClick={() => onJumpToLine?.(b.line)}
                      style={{
                        fontSize: fs,
                        fontWeight: 700,
                        lineHeight: 1.32,
                        marginTop: (b.level || 1) <= 2 ? 10 : 4,
                        paddingBottom: (b.level || 1) <= 2 ? 6 : 0,
                        borderBottom: (b.level || 1) <= 2 ? '1px solid var(--border)' : 'none',
                        cursor: onJumpToLine ? 'pointer' : 'default',
                      }}
                      title="双击跳转到编辑器对应源码行"
                    >
                      {renderInlineNodes(b.text || '', baseDir)}
                    </div>
                  );
                }

                if (b.kind === 'hr') {
                  return <hr key={idx} style={{ border: 'none', borderTop: '1px solid var(--border-strong)', margin: '6px 0' }} />;
                }

                if (b.kind === 'mermaid') {
                  const svgMarkup = renderMermaidSvg(b.text || '');
                  return (
                    <div
                      key={idx}
                      data-testid="md-mermaid-diagram"
                      data-source-line={b.line}
                      style={{
                        padding: '14px 16px',
                        borderRadius: 8,
                        border: '1px solid rgba(92, 232, 255, 0.25)',
                        background: '#070b12',
                        overflowX: 'auto',
                      }}
                    >
                      <div className="mono" style={{ fontSize: 10, color: 'var(--accent-text)', marginBottom: 8, letterSpacing: '0.06em' }}>
                        MERMAID DIAGRAM // 架构流程图
                      </div>
                      {svgMarkup ? (
                        <div dangerouslySetInnerHTML={{ __html: svgMarkup }} />
                      ) : (
                        <pre className="mono" style={{ fontSize: 11.5, color: '#9fb3c8' }}>{b.text}</pre>
                      )}
                    </div>
                  );
                }

                if (b.kind === 'html-svg') {
                  const safeSvg = (b.text || '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+\s*=/gi, ' data-blocked=');
                  return (
                    <div
                      key={idx}
                      style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', textAlign: 'center', overflowX: 'auto' }}
                      dangerouslySetInnerHTML={{ __html: safeSvg }}
                    />
                  );
                }

                if (b.kind === 'math') {
                  return (
                    <div
                      key={idx}
                      className="mono"
                      style={{
                        padding: '10px 14px',
                        borderRadius: 7,
                        background: 'rgba(25, 240, 160, 0.06)',
                        border: '1px solid rgba(25, 240, 160, 0.22)',
                        color: mdPaperLight ? '#047857' : 'var(--green-bright)',
                        textAlign: 'center',
                        fontSize: 13,
                      }}
                    >
                      {b.text}
                    </div>
                  );
                }

                if (b.kind === 'code') {
                  const runnable = ['bash', 'sh', 'zsh', 'sql', 'http'].includes(b.lang || '');
                  return (
                    <div
                      key={idx}
                      data-source-line={b.line}
                      style={{
                        borderRadius: 8,
                        border: '1px solid var(--border-strong)',
                        background: '#060a11',
                        color: '#dce7f2',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: 27,
                          padding: '0 10px',
                          background: '#0d1420',
                          borderBottom: '1px solid rgba(140, 195, 230, 0.1)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          fontSize: 10.5,
                        }}
                      >
                        <span className="mono" style={{ color: '#5ce8ff', fontWeight: 600, textTransform: 'uppercase' }}>
                          {b.lang || 'code'}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          {runnable && onRunSnippet && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ height: 20, padding: '0 6px', fontSize: 10.5, color: '#19f0a0' }}
                              onClick={() => onRunSnippet(b.lang || 'sh', b.text || '')}
                              title={`一键执行此 ${(b.lang || '').toUpperCase()} 代码块`}
                            >
                              <Play size={10} fill="#19f0a0" /> Run
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ height: 20, padding: '0 6px', fontSize: 10.5, color: '#9fb3c8' }}
                            onClick={() => {
                              navigator.clipboard?.writeText(b.text || '');
                              setCopiedIdx(idx);
                              setTimeout(() => setCopiedIdx(null), 1400);
                            }}
                          >
                            {copiedIdx === idx ? <Check size={10.5} color="#19f0a0" /> : <Copy size={10.5} />}
                            {copiedIdx === idx ? '已复制' : '复制'}
                          </button>
                        </div>
                      </div>
                      <pre
                        className="mono"
                        style={{
                          padding: '11px 14px',
                          margin: 0,
                          overflowX: 'auto',
                          fontSize: 12.2,
                          lineHeight: 1.56,
                        }}
                      >
                        {b.text}
                      </pre>
                    </div>
                  );
                }

                if (b.kind === 'alert') {
                  const st = alertStyles[b.alertType || 'NOTE'] || alertStyles.NOTE;
                  return (
                    <div
                      key={idx}
                      style={{
                        padding: '10px 14px',
                        borderRadius: 7,
                        borderLeft: `3px solid ${st.border}`,
                        background: st.bg,
                      }}
                    >
                      <div className="mono" style={{ fontSize: 11, fontWeight: 700, color: st.fg, marginBottom: 4 }}>
                        {st.label}
                      </div>
                      <div style={{ fontSize: 13 }}>{renderInlineNodes(b.text || '', baseDir)}</div>
                    </div>
                  );
                }

                if (b.kind === 'blockquote') {
                  return (
                    <blockquote
                      key={idx}
                      style={{
                        padding: '7px 14px',
                        borderLeft: '3px solid var(--accent)',
                        background: 'rgba(0, 200, 230, 0.05)',
                        borderRadius: '0 6px 6px 0',
                        color: mdPaperLight ? '#334155' : 'var(--text-secondary)',
                      }}
                    >
                      {renderInlineNodes(b.text || '', baseDir)}
                    </blockquote>
                  );
                }

                if (b.kind === 'table') {
                  return (
                    <div key={idx} style={{ overflowX: 'auto', borderRadius: 7, border: '1px solid var(--border-strong)' }}>
                      <table className="data-table" style={{ fontFamily: 'var(--font-ui)', fontSize: 12.5 }}>
                        <thead>
                          <tr>
                            {(b.headers || []).map((h, hi) => (
                              <th key={hi} style={{ textAlign: b.aligns?.[hi] || 'left' }}>
                                {renderInlineNodes(h, baseDir)}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {(b.rows || []).map((r, ri) => (
                            <tr key={ri}>
                              {(b.headers || []).map((_, ci) => (
                                <td key={ci} style={{ textAlign: b.aligns?.[ci] || 'left', whiteSpace: 'normal' }}>
                                  {renderInlineNodes(r[ci] || '', baseDir)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                }

                if (b.kind === 'list') {
                  const ListTag = b.ordered ? 'ol' : 'ul';
                  const hasTask = (b.items || []).some((it) => it.checked !== undefined);
                  return (
                    <ListTag
                      key={idx}
                      style={{
                        paddingLeft: hasTask ? 6 : 22,
                        listStyle: hasTask ? 'none' : undefined,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      }}
                    >
                      {(b.items || []).map((it, li) => (
                        <li key={li} style={{ display: hasTask ? 'flex' : undefined, alignItems: 'flex-start', gap: 8 }}>
                          {it.checked !== undefined && (
                            <input
                              type="checkbox"
                              checked={it.checked}
                              onChange={() => handleToggleCheckbox(it.line)}
                              style={{ marginTop: 4, accentColor: '#00c8e6', cursor: 'pointer' }}
                              title="点击直接切换源码中的 Markdown 任务复选框"
                            />
                          )}
                          <span style={{ textDecoration: it.checked ? 'line-through' : 'none', opacity: it.checked ? 0.65 : 1 }}>
                            {renderInlineNodes(it.text, baseDir)}
                          </span>
                        </li>
                      ))}
                    </ListTag>
                  );
                }

                return (
                  <p
                    key={idx}
                    data-source-line={b.line}
                    onDoubleClick={() => onJumpToLine?.(b.line)}
                    style={{ margin: 0, whiteSpace: 'pre-wrap' }}
                  >
                    {renderInlineNodes(b.text || '', baseDir)}
                  </p>
                );
              })}

              {parsedMd.blocks.length === 0 && (
                <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
                  开始输入 Markdown 内容，此处将实时渲染标题、表格、任务清单、代码块与 Mermaid 架构图。
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 2. WEBSTORM SVG & IMAGE ASSET STUDIO
  // =========================================================================
  if (flavor === 'svg' || flavor === 'image') {
    const rawImgUrl = filePath ? buildRawAssetUrl(filePath, baseDir) : '';
    const svgViewBoxMatch = flavor === 'svg' ? content.match(/viewBox=["']([^"']+)["']/i) : null;
    const canvasBgStyle: React.CSSProperties =
      imgBg === 'checker'
        ? {
            backgroundColor: '#0c1118',
            backgroundImage:
              'linear-gradient(45deg, #161f2c 25%, transparent 25%), linear-gradient(-45deg, #161f2c 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #161f2c 75%), linear-gradient(-45deg, transparent 75%, #161f2c 75%)',
            backgroundSize: '18px 18px',
            backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0',
          }
        : imgBg === 'light'
          ? { background: '#f8fafc' }
          : { background: '#05070b' };

    const safeSvg =
      flavor === 'svg'
        ? content.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+\s*=/gi, ' data-blocked=')
        : '';

    return (
      <div
        data-testid="svg-image-preview"
        style={{
          flex: 1,
          minWidth: 0,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          borderLeft: '1px solid var(--border)',
          background: 'var(--bg-editor)',
        }}
      >
        <div
          style={{
            height: 33,
            padding: '0 10px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5 }}>
            <ImageIcon size={13} color="var(--accent-text)" />
            <span className="mono" style={{ fontWeight: 600, color: 'var(--accent-text)' }}>
              {flavor === 'svg' ? 'SVG LIVE STUDIO' : 'IMAGE INSPECTOR'}
            </span>
            {naturalDim && (
              <span className="pill mono">{naturalDim.w} × {naturalDim.h}px</span>
            )}
            {svgViewBoxMatch && (
              <span className="pill mono">viewBox: {svgViewBoxMatch[1]}</span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <div className="segmented">
              <button type="button" className={`seg-btn ${imgBg === 'checker' ? 'active' : ''}`} style={{ padding: '2px 7px', fontSize: 10.5 }} onClick={() => setImgBg('checker')}>
                透明格
              </button>
              <button type="button" className={`seg-btn ${imgBg === 'dark' ? 'active' : ''}`} style={{ padding: '2px 7px', fontSize: 10.5 }} onClick={() => setImgBg('dark')}>
                深色
              </button>
              <button type="button" className={`seg-btn ${imgBg === 'light' ? 'active' : ''}`} style={{ padding: '2px 7px', fontSize: 10.5 }} onClick={() => setImgBg('light')}>
                亮白
              </button>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setImgZoom((z) => Math.max(25, z - 25))} title="Zoom Out"><ZoomOut size={12.5} /></button>
            <button type="button" className="btn btn-ghost btn-sm mono" style={{ fontSize: 11 }} onClick={() => setImgZoom(100)}>{imgZoom}%</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setImgZoom((z) => Math.min(400, z + 25))} title="Zoom In"><ZoomIn size={12.5} /></button>
          </div>
        </div>

        <div
          style={{
            flex: 1,
            overflow: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            ...canvasBgStyle,
          }}
        >
          {flavor === 'svg' ? (
            <div
              style={{
                transform: `scale(${imgZoom / 100})`,
                transformOrigin: 'center center',
                transition: 'transform 0.12s ease',
                maxWidth: '90%',
                maxHeight: '90%',
              }}
              dangerouslySetInnerHTML={{ __html: safeSvg }}
            />
          ) : (
            <img
              src={rawImgUrl}
              alt={relPath || 'Image preview'}
              onLoad={(e) => setNaturalDim({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              style={{
                transform: `scale(${imgZoom / 100})`,
                transformOrigin: 'center center',
                transition: 'transform 0.12s ease',
                maxWidth: '92%',
                maxHeight: '92%',
                objectFit: 'contain',
                borderRadius: 4,
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 3. WEBSTORM / DATAGRIP CSV & TSV DATA GRID PREVIEW
  // =========================================================================
  if (flavor === 'csv') {
    const headers = csvGrid[0] || [];
    const bodyRows = csvBodyRows;

    return (
      <div
        data-testid="csv-table-preview"
        style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)', background: 'var(--bg-editor)' }}
      >
        <div style={{ height: 33, padding: '0 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5 }}>
            <Table2 size={13} color="var(--accent-text)" />
            <span className="mono" style={{ fontWeight: 600, color: 'var(--accent-text)' }}>CSV TABLE PREVIEW</span>
            <span className="pill">{bodyRows.length} 行 × {headers.length} 列</span>
          </div>
          <input
            className="input"
            style={{ width: 190, height: 24, fontSize: 11.5 }}
            placeholder="过滤表格行..."
            value={gridQuery}
            onChange={(e) => setGridQuery(e.target.value)}
          />
        </div>
        <div style={{ flex: 1, overflow: 'auto' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: 42 }}>#</th>
                {headers.map((h, ci) => (
                  <th
                    key={ci}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      if (sortCol === ci) setSortAsc((a) => !a);
                      else {
                        setSortCol(ci);
                        setSortAsc(true);
                      }
                    }}
                  >
                    {h || `Col_${ci + 1}`} {sortCol === ci ? (sortAsc ? '↑' : '↓') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((r, ri) => (
                <tr key={ri}>
                  <td style={{ color: 'var(--text-muted)' }}>{ri + 1}</td>
                  {headers.map((_, ci) => (
                    <td key={ci}>{r[ci] ?? ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 4. WEBSTORM JSON TREE & OPENAPI / SWAGGER REST EXPLORER PREVIEW
  // =========================================================================
  if (flavor === 'json-api') {
    const methodColors: Record<string, string> = {
      GET: '#00c8e6',
      POST: '#19f0a0',
      PUT: '#f7c948',
      PATCH: '#ff9f2e',
      DELETE: '#ff496c',
    };

    return (
      <div
        data-testid="json-openapi-preview"
        style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)', background: 'var(--bg-editor)' }}
      >
        <div style={{ height: 33, padding: '0 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5 }}>
            <Code2 size={13} color="var(--accent-text)" />
            <span className="mono" style={{ fontWeight: 600, color: 'var(--accent-text)' }}>
              {openApi ? `OPENAPI SWAGGER // ${openApi.version}` : 'JSON STRUCTURED PREVIEW'}
            </span>
          </div>
          {openApi && <span className="pill pill-green">{openApi.endpoints.length} Endpoints</span>}
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
          {openApi ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--bg-panel)', border: '1px solid var(--border-strong)' }}>
                <div style={{ fontSize: 15, fontWeight: 700 }}>{openApi.title}</div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--accent-text)', marginTop: 4 }}>
                  Server: {openApi.serverUrl}
                </div>
                {openApi.description && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>{openApi.description}</div>
                )}
              </div>

              {openApi.endpoints.map((ep, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 7,
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <span
                    className="mono"
                    style={{
                      minWidth: 56,
                      textAlign: 'center',
                      padding: '2px 7px',
                      borderRadius: 5,
                      fontSize: 10.5,
                      fontWeight: 800,
                      background: 'rgba(255,255,255,0.05)',
                      color: methodColors[ep.method] || 'var(--accent-text)',
                      border: `1px solid ${methodColors[ep.method] || 'var(--border-strong)'}`,
                    }}
                  >
                    {ep.method}
                  </span>
                  <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{ep.path}</span>
                  <span style={{ flex: 1, fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ep.summary}
                  </span>
                  {onCreateHttpScratch && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onCreateHttpScratch(`### ${ep.summary || ep.path}\n${ep.method} ${openApi.serverUrl.replace(/\/$/, '')}${ep.path}\nAccept: application/json\n`)
                      }
                    >
                      Try .http
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : parsedJson.ok ? (
            <JsonTreeNode name="root" value={parsedJson.val} depth={0} defaultExpanded />
          ) : (
            <div style={{ padding: 14, borderRadius: 7, background: 'var(--red-soft)', border: '1px solid rgba(255,73,108,0.35)', color: 'var(--red)', fontSize: 12 }}>
              {parsedJson.err ? `JSON 语法校验提示: ${parsedJson.err}` : 'YAML 文件支持自动识别 OpenAPI / Swagger 接口文档预览。'}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 5. WEBSTORM LIVE BROWSER & HTML / CSS / JS / COMPONENT PREVIEW STUDIO
  // =========================================================================
  const viewportSize: Record<ViewportPreset, { w: string; h: string; label: string }> = {
    full: { w: '100%', h: '100%', label: '100%' },
    desktop: { w: '1280px', h: '800px', label: '1280×800' },
    tablet: { w: '768px', h: '1024px', label: '768×1024' },
    mobile: { w: '390px', h: '844px', label: '390×844' },
  };

  const externalOpenTarget = webSourceMode === 'url' && activeUrl ? activeUrl : workspaceFileUrl;

  return (
    <div
      data-testid="webstorm-live-preview"
      style={{
        flex: 1,
        minWidth: 0,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        borderLeft: '1px solid var(--border)',
        background: 'var(--bg-editor)',
      }}
    >
      {/* WebStorm Built-in Browser Chrome & Responsive Viewport Bar */}
      <div
        style={{
          padding: '5px 8px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--bg-panel-alt)',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        {/* Mode Pill: Built-in Buffer vs Localhost URL */}
        {flavor !== 'browser' && (
          <div className="segmented">
            <button
              type="button"
              className={`seg-btn ${webSourceMode === 'buffer' ? 'active' : ''}`}
              style={{ padding: '2px 7px', fontSize: 10.5 }}
              onClick={() => setWebSourceMode('buffer')}
              title="实时渲染当前编辑器未保存修改（零保存毫秒级热预览）"
            >
              实时缓冲
            </button>
            <button
              type="button"
              className={`seg-btn ${webSourceMode === 'url' ? 'active' : ''}`}
              style={{ padding: '2px 7px', fontSize: 10.5 }}
              onClick={() => {
                setWebSourceMode('url');
                if (!activeUrl) {
                  setCustomUrl(workspaceFileUrl);
                  setActiveUrl(workspaceFileUrl);
                }
              }}
              title="连接工作区静态服务或本机 localhost:5173 / :3000 开发服务器"
            >
              URL / DevServer
            </button>
          </div>
        )}

        {/* Address Bar */}
        {webSourceMode === 'url' ? (
          <div style={{ flex: 1, minWidth: 170, display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              className="input mono"
              data-testid="webpreview-url-input"
              style={{ flex: 1, height: 25, fontSize: 11 }}
              placeholder="http://localhost:5173 或 http://localhost:3000"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && customUrl.trim()) {
                  const u = /^https?:\/\//i.test(customUrl.trim()) ? customUrl.trim() : `http://${customUrl.trim()}`;
                  setCustomUrl(u);
                  setActiveUrl(u);
                  setReloadNonce((n) => n + 1);
                }
              }}
            />
            {devPorts.length > 0 && (
              <select
                className="select mono"
                style={{ width: 92, height: 25, fontSize: 10.5, padding: '0 4px' }}
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  setCustomUrl(e.target.value);
                  setActiveUrl(e.target.value);
                }}
                title="一键切换至检测到的本机开发端口"
              >
                <option value="">端口 ({devPorts.length})</option>
                <option value={workspaceFileUrl}>Built-in</option>
                {devPorts.map((p) => (
                  <option key={p.port} value={`http://localhost:${p.port}`}>
                    :{p.port} ({p.process || 'dev'})
                  </option>
                ))}
              </select>
            )}
          </div>
        ) : (
          <div
            className="mono"
            style={{
              flex: 1,
              minWidth: 130,
              height: 25,
              padding: '0 8px',
              borderRadius: 5,
              background: 'var(--bg-input)',
              border: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              color: 'var(--text-secondary)',
              overflow: 'hidden',
            }}
          >
            <Globe size={11.5} color="var(--green-bright)" />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              built-in://{relPath || 'index.html'}
            </span>
          </div>
        )}

        {/* Responsive Device Emulation Switcher */}
        <div className="segmented" data-testid="preview-viewport-bar">
          <button
            type="button"
            className={`seg-btn ${viewport === 'full' ? 'active' : ''}`}
            style={{ padding: '2px 6px' }}
            onClick={() => setViewport('full')}
            title="自适应窗口宽度 (Responsive 100%)"
          >
            <Maximize2 size={11.5} />
          </button>
          <button
            type="button"
            className={`seg-btn ${viewport === 'desktop' ? 'active' : ''}`}
            style={{ padding: '2px 6px' }}
            onClick={() => setViewport('desktop')}
            title="Desktop (1280×800)"
          >
            <Monitor size={11.5} />
          </button>
          <button
            type="button"
            className={`seg-btn ${viewport === 'tablet' ? 'active' : ''}`}
            style={{ padding: '2px 6px' }}
            onClick={() => setViewport('tablet')}
            title="Tablet / iPad (768×1024)"
          >
            <Tablet size={11.5} />
          </button>
          <button
            type="button"
            className={`seg-btn ${viewport === 'mobile' ? 'active' : ''}`}
            style={{ padding: '2px 6px' }}
            onClick={() => setViewport('mobile')}
            title="Mobile / iPhone (390×844)"
          >
            <Smartphone size={11.5} />
          </button>
        </div>

        {/* Reload, Auto-Reload, Console & System Browser Pop-Out */}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ padding: '2px 6px', fontSize: 10.5, color: autoReload ? 'var(--green-bright)' : 'var(--text-muted)' }}
          onClick={() => setAutoReload((a) => !a)}
          title="输入代码时毫秒级自动热更新预览 (Live Reload on Edit)"
        >
          Auto
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ padding: '2px 6px' }}
          onClick={() => {
            setConsoleLogs([]);
            setReloadNonce((n) => n + 1);
          }}
          title="强制刷新预览 (Reload)"
        >
          <RefreshCw size={12} />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ padding: '2px 6px', fontSize: 10.5, ...(consoleOpen ? { color: 'var(--accent-text)', background: 'var(--bg-active-soft)' } : {}) }}
          onClick={() => setConsoleOpen((c) => !c)}
          title="查看预览页面 console.log 与 JS 运行时报错"
        >
          <Terminal size={11.5} />
          {consoleLogs.length > 0 && <span className="pill" style={{ padding: '0 4px' }}>{consoleLogs.length}</span>}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="preview-open-external-btn"
          style={{ height: 24, padding: '0 7px', fontSize: 11 }}
          onClick={() => openUrlInSystemBrowser(externalOpenTarget)}
          title="在系统默认浏览器（Chrome / Edge / Safari）中打开此页面"
        >
          <ExternalLink size={11} color="var(--accent-text)" /> 浏览器
        </button>
      </div>

      {/* Live Iframe Stage */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          display: 'flex',
          justifyContent: 'center',
          alignItems: viewport === 'full' ? 'stretch' : 'flex-start',
          padding: viewport === 'full' ? 0 : 16,
          background: viewport === 'full' ? '#ffffff' : '#06090f',
        }}
      >
        <div
          style={{
            width: viewportSize[viewport].w,
            height: viewport === 'full' ? '100%' : viewportSize[viewport].h,
            maxWidth: '100%',
            background: '#ffffff',
            borderRadius: viewport === 'full' ? 0 : 10,
            border: viewport === 'full' ? 'none' : '1px solid var(--border-strong)',
            boxShadow: viewport === 'full' ? 'none' : '0 14px 36px rgba(0, 0, 0, 0.55)',
            overflow: 'hidden',
            flexShrink: 0,
          }}
        >
          {webSourceMode === 'url' ? (
            <iframe
              key={`url-${activeUrl}-${reloadNonce}`}
              data-testid="webstorm-preview-iframe"
              title="WebStorm URL Live Preview"
              src={activeUrl || workspaceFileUrl}
              style={{ width: '100%', height: '100%', border: 'none', background: '#ffffff' }}
            />
          ) : (
            <iframe
              key={`buf-${reloadNonce}`}
              data-testid="webstorm-preview-iframe"
              title="WebStorm Live Buffer Preview"
              srcDoc={liveSrcDoc}
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
              style={{ width: '100%', height: '100%', border: 'none', background: '#ffffff' }}
            />
          )}
        </div>
      </div>

      {/* Collapsible WebStorm Live JS Console Drawer */}
      {consoleOpen && (
        <div
          data-testid="webstorm-preview-console"
          style={{
            height: 128,
            borderTop: '1px solid var(--border-strong)',
            background: 'var(--bg-panel)',
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
          }}
        >
          <div style={{ height: 25, padding: '0 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5 }}>
            <span className="mono" style={{ fontWeight: 700, color: 'var(--accent-text)' }}>
              PREVIEW CONSOLE // JS 输出与异常 ({consoleLogs.length})
            </span>
            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '1px 5px' }} onClick={() => setConsoleLogs([])}>
              <Trash2 size={11} /> 清空
            </button>
          </div>
          <div className="mono selectable" style={{ flex: 1, overflowY: 'auto', padding: '6px 10px', fontSize: 11.5, lineHeight: 1.5 }}>
            {consoleLogs.map((l, idx) => (
              <div
                key={idx}
                style={{
                  color: l.level === 'error' ? 'var(--red)' : l.level === 'warn' ? 'var(--yellow)' : 'var(--text-primary)',
                  borderBottom: '1px solid rgba(255,255,255,0.03)',
                  padding: '2px 0',
                }}
              >
                <span style={{ color: 'var(--text-muted)', marginRight: 8 }}>[{l.time}]</span>
                <span>{l.msg}</span>
              </div>
            ))}
            {consoleLogs.length === 0 && (
              <div style={{ color: 'var(--text-muted)' }}>暂无 console.log 或运行时异常输出。</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// Interactive Collapsible JSON Tree Node
const JsonTreeNode: React.FC<{ name: string; value: any; depth: number; defaultExpanded?: boolean }> = ({
  name,
  value,
  depth,
  defaultExpanded = false,
}) => {
  const isObj = value !== null && typeof value === 'object';
  const [open, setOpen] = useState(defaultExpanded || depth < 2);

  if (!isObj) {
    const valColor =
      typeof value === 'string'
        ? 'var(--green-bright)'
        : typeof value === 'number'
          ? 'var(--cyan)'
          : typeof value === 'boolean'
            ? 'var(--orange)'
            : 'var(--text-muted)';
    return (
      <div className="mono" style={{ paddingLeft: depth * 15, fontSize: 12, lineHeight: 1.6 }}>
        {name !== 'root' && <span style={{ color: 'var(--accent-text)' }}>"{name}": </span>}
        <span style={{ color: valColor }}>{typeof value === 'string' ? `"${value}"` : String(value)}</span>
      </div>
    );
  }

  const isArr = Array.isArray(value);
  const entries = isArr ? value.map((v, idx) => [String(idx), v] as const) : Object.entries(value);

  return (
    <div className="mono" style={{ paddingLeft: depth === 0 ? 0 : 15, fontSize: 12, lineHeight: 1.6 }}>
      <div
        onClick={() => setOpen((o) => !o)}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', userSelect: 'none' }}
      >
        {open ? <ChevronDown size={12} color="var(--text-muted)" /> : <ChevronRight size={12} color="var(--text-muted)" />}
        {name !== 'root' && <span style={{ color: 'var(--accent-text)' }}>"{name}": </span>}
        <span style={{ color: 'var(--text-secondary)' }}>
          {isArr ? `Array(${entries.length})` : `Object{${entries.length}}`}
        </span>
      </div>
      {open && (
        <div>
          {entries.slice(0, 250).map(([k, v]) => (
            <JsonTreeNode key={k} name={k} value={v} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
};

export default LivePreviewPanel;
