import { RoleColorRule } from '../types';

export interface CodeRoleBlock {
  roleId: string;
  roleName: string;
  color: string;
  startLine: number;
  endLine: number;
  label: string;
}

export const DEFAULT_ROLE_COLOR_RULES: RoleColorRule[] = [
  {
    id: 'api',
    name: '接口 / 控制器 (API / Route)',
    color: '#38bdf8',
    keywords: [
      '@RestController', '@Controller', '@RequestMapping', '@GetMapping', '@PostMapping', '@PutMapping', '@DeleteMapping',
      '@app.route', '@router.', '@api_view', 'HandleFunc', 'Controller', 'Handler', 'Router', 'Endpoint', 'Api', '/api/', 'routes/', 'controllers/', 'handlers/',
    ],
    enabled: true,
  },
  {
    id: 'service',
    name: '业务逻辑 (Service / Domain)',
    color: '#34d399',
    keywords: [
      '@Service', '@Transactional', 'Service', 'UseCase', 'Manager', 'Domain', 'Workflow', 'Engine', 'Orchestrator', 'Processor',
      'service/', 'services/', 'domain/', 'biz/',
    ],
    enabled: true,
  },
  {
    id: 'data',
    name: '数据 / 数据库 (DAO / SQL / Model)',
    color: '#f59e0b',
    keywords: [
      '@Repository', '@Mapper', '@Entity', '@Table', '@TableName', 'Repository', 'Mapper', 'Dao', 'Entity', 'Schema', 'Model', 'Gateway',
      'SELECT ', 'INSERT INTO', 'UPDATE ', 'DELETE FROM', 'CREATE TABLE', '.sql', 'dao/', 'repo/', 'repository/', 'mapper/', 'models/', 'db/',
    ],
    enabled: true,
  },
  {
    id: 'config',
    name: '配置 / 安全 / 工具 (Config / Util)',
    color: '#a78bfa',
    keywords: [
      '@Configuration', '@Bean', '@Component', 'Config', 'Settings', 'Security', 'Auth', 'Filter', 'Interceptor', 'Middleware', 'Util', 'Helper', 'Common',
      'config/', 'utils/', 'middleware/', 'security/', '.yml', '.yaml', '.properties', '.env', 'pom.xml',
    ],
    enabled: true,
  },
  {
    id: 'test',
    name: '测试 / 断言 (Test / Spec)',
    color: '#f472b6',
    keywords: [
      '@Test', '@ParameterizedTest', '@pytest', 'def test_', 'func Test', 'describe(', 'it(', 'test(', 'assert ', 'expect(',
      'Test.java', 'Tests.java', '_test.go', 'test_', '.test.', '.spec.', 'tests/', '__tests__/',
    ],
    enabled: true,
  },
  {
    id: 'ui',
    name: '视图 / 组件 (UI / View)',
    color: '#2dd4bf',
    keywords: [
      'React.FC', 'useState(', 'useEffect(', '<template>', 'export default function', 'className=',
      '.tsx', '.jsx', '.vue', '.css', '.scss', '.html', 'components/', 'pages/', 'views/', 'styles/',
    ],
    enabled: true,
  },
];

const RESOLVED_RULES_CACHE = new WeakMap<object, RoleColorRule[]>();
const DEFAULT_RESOLVED_SINGLETON: RoleColorRule[] = DEFAULT_ROLE_COLOR_RULES.map((r) => ({
  ...r,
  keywords: r.keywords.map((k) => k.trim()),
}));

export function resolveRoleRules(custom?: RoleColorRule[] | null): RoleColorRule[] {
  if (!custom || custom.length === 0) {
    return DEFAULT_RESOLVED_SINGLETON;
  }
  // If caller already passed a resolved rule array containing all default IDs, return or cache directly
  const cached = RESOLVED_RULES_CACHE.get(custom);
  if (cached) return cached;

  const byId = new Map<string, RoleColorRule>();
  for (const def of DEFAULT_RESOLVED_SINGLETON) {
    byId.set(def.id, def);
  }
  const customOnly: RoleColorRule[] = [];
  for (const r of custom) {
    if (!r || !r.id) continue;
    if (byId.has(r.id)) {
      byId.set(r.id, { ...byId.get(r.id)!, ...r, keywords: Array.isArray(r.keywords) ? r.keywords : byId.get(r.id)!.keywords });
    } else {
      customOnly.push({ ...r, keywords: Array.isArray(r.keywords) ? r.keywords : [] });
    }
  }
  const resolved = [...Array.from(byId.values()), ...customOnly];
  RESOLVED_RULES_CACHE.set(custom, resolved);
  RESOLVED_RULES_CACHE.set(resolved, resolved);
  return resolved;
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || '#38bdf8').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(num)) return `rgba(56, 189, 248, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function matchRuleText(text: string, rules: RoleColorRule[]): RoleColorRule | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  let best: { rule: RoleColorRule; score: number } | null = null;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    let score = 0;
    for (const kw of rule.keywords) {
      if (!kw) continue;
      const kl = kw.toLowerCase();
      if (kw.startsWith('@') || kw.endsWith('(') || kw.endsWith('/') || kw.startsWith('.')) {
        if (lower.includes(kl)) score += 4;
      } else if (lower.includes(kl)) {
        score += 2;
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { rule, score };
    }
  }
  return best ? best.rule : null;
}

const PATH_ROLE_MEMO = new Map<string, { rulesRef: RoleColorRule[]; role: RoleColorRule | null }>();

/**
 * Classifies a file's primary architectural role (for JetBrains File Colors in Tabs & Project Tree).
 */
export function detectFileRole(
  relPath: string,
  content?: string,
  customRules?: RoleColorRule[] | null
): RoleColorRule | null {
  const rules = resolveRoleRules(customRules);
  const normPath = (relPath || '').replace(/\\/g, '/');
  if (!content && normPath) {
    const hit = PATH_ROLE_MEMO.get(normPath);
    if (hit && hit.rulesRef === rules) return hit.role;
  }
  const testRule = rules.find((r) => r.id === 'test' && r.enabled);
  let found: RoleColorRule | null = null;
  if (testRule && /(?:^|\/)(?:test_[^/]+\.py|[^/]+(?:Test|Tests|Spec)\.[a-z]+|[^/]+_test\.go|[^/]+\.(?:test|spec)\.[a-z]+)$/i.test(normPath)) {
    found = testRule;
  } else {
    found = matchRuleText(normPath, rules);
  }
  if (!content && normPath) {
    if (PATH_ROLE_MEMO.size > 4000) PATH_ROLE_MEMO.clear();
    PATH_ROLE_MEMO.set(normPath, { rulesRef: rules, role: found });
  }
  if (found) return found;
  if (content) {
    return matchRuleText(content.slice(0, 1400), rules);
  }
  return null;
}

// Fast bounded linear-time block starter (zero catastrophic backtracking on long lines)
const RE_BLOCK_START = /^\s*(?:export\s+)?(?:default\s+)?(?:(?:public|private|protected|internal|static|final|abstract|async|override|open|suspend)\s+){0,5}(?:(?:class|interface|struct|enum|record|trait|def|func|function|const|let|var)\s+[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_<>,\[\]?]{0,64}\s+[A-Za-z_][A-Za-z0-9_]*\s*\()/;
const RE_DECORATOR = /^\s*@[A-Za-z_][A-Za-z0-9_.]*/;

/**
 * Analyzes code into functional role blocks so different responsibilities inside
 * the SAME file (API handler vs Service logic vs DAO/SQL vs Config/Util vs Test vs UI)
 * receive distinct visual accent colors.
 */
export function analyzeCodeRoleBlocks(
  content: string,
  language: string,
  relPath: string,
  customRules?: RoleColorRule[] | null
): CodeRoleBlock[] {
  if (!content || content.length > 360000) return [];
  const rules = resolveRoleRules(customRules);
  const allLines = content.split(/\r?\n/);
  const lines = allLines.length > 3600 ? allLines.slice(0, 3600) : allLines;
  if (lines.length === 0 || (lines.length === 1 && !lines[0].trim())) return [];

  const lang = (language || '').toLowerCase();
  const isPython = lang === 'python';
  const blocks: CodeRoleBlock[] = [];

  if (lang === 'sql' || lang === 'yaml' || lang === 'css' || lang === 'scss' || lang === 'html' || lang === 'json') {
    const fRole = detectFileRole(relPath, content, rules);
    if (fRole) {
      blocks.push({
        roleId: fRole.id,
        roleName: fRole.name,
        color: fRole.color,
        startLine: 1,
        endLine: Math.min(lines.length, 400),
        label: fRole.name,
      });
    }
    return blocks;
  }

  let i = 0;
  while (i < lines.length && blocks.length < 120) {
    const raw = lines[i];
    if (raw.length > 500) {
      i++;
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      i++;
      continue;
    }

    // Collect leading annotations / decorators (@GetMapping, @Service, @Test, @pytest.fixture)
    let startIdx = i;
    const decLines: string[] = [];
    while (i < lines.length && RE_DECORATOR.test(lines[i])) {
      decLines.push(lines[i]);
      i++;
    }
    if (i >= lines.length) break;

    const headerLine = lines[i];
    const isDecl = RE_BLOCK_START.test(headerLine) && !/^\s*(if|for|while|switch|catch|return|else|elif|with|try|except)\b/.test(headerLine);
    if (!isDecl) {
      if (decLines.length === 0) i++;
      continue;
    }

    // Determine end of function/method/block (indentation for Python, brace-depth for C-like langs)
    let endIdx = i;
    if (isPython) {
      const baseIndent = headerLine.search(/\S/);
      let j = i + 1;
      while (j < lines.length && j - i < 160) {
        const lt = lines[j].trim();
        if (lt !== '') {
          const ind = lines[j].search(/\S/);
          if (ind <= baseIndent && !lt.startsWith('#')) break;
        }
        endIdx = j;
        j++;
      }
      // Trim trailing blank lines
      while (endIdx > i && lines[endIdx].trim() === '') endIdx--;
    } else {
      let depth = 0;
      let sawBrace = false;
      let j = i;
      while (j < lines.length && j - i < 180) {
        const lineStr = lines[j];
        for (let k = 0; k < lineStr.length; k++) {
          if (lineStr[k] === '{') { depth++; sawBrace = true; }
          else if (lineStr[k] === '}') { depth--; }
        }
        endIdx = j;
        if (sawBrace && depth <= 0) break;
        if (!sawBrace && lineStr.includes(';') && j - i <= 2) break;
        j++;
      }
    }

    // Only color method/function/self-contained blocks (skip outer class wrapper if it spans almost entire file with child methods)
    const isOuterClass = /^\s*(?:export\s+)?(?:public\s+|private\s+|protected\s+)?(?:abstract\s+|final\s+|static\s+)?(?:class|interface|struct)\s+/.test(headerLine);
    const blockSpan = endIdx - startIdx + 1;
    const blockSample = [...decLines, headerLine, ...lines.slice(i + 1, Math.min(endIdx + 1, i + 14))].join('\n');

    if (isOuterClass && blockSpan >= 4) {
      // Classify class header lines only so individual methods inside can still have their own role colors!
      const classRole = matchRuleText([...decLines, headerLine].join('\n'), rules);
      if (classRole) {
        blocks.push({
          roleId: classRole.id,
          roleName: classRole.name,
          color: classRole.color,
          startLine: startIdx + 1,
          endLine: i + 1,
          label: `${classRole.name}`,
        });
      }
      i = i + 1;
      continue;
    }

    const matched = matchRuleText(blockSample, rules);
    if (matched) {
      blocks.push({
        roleId: matched.id,
        roleName: matched.name,
        color: matched.color,
        startLine: startIdx + 1,
        endLine: endIdx + 1,
        label: matched.name,
      });
    }
    i = Math.max(i + 1, endIdx + 1);
  }

  // Fallback: if no fine-grained blocks matched, apply file-level role header indicator
  if (blocks.length === 0) {
    const fileRole = detectFileRole(relPath, content, rules);
    if (fileRole) {
      blocks.push({
        roleId: fileRole.id,
        roleName: fileRole.name,
        color: fileRole.color,
        startLine: 1,
        endLine: Math.min(lines.length, 300),
        label: fileRole.name,
      });
    }
  }

  return blocks;
}
