import React, { useEffect, useRef, useState } from 'react';
import { FilePlus, FolderOpen, FolderPlus, Sparkles, X } from 'lucide-react';
import { api } from '../../api/client';

export interface NewItemModalProps {
  open: boolean;
  initialIsDir: boolean;
  baseDir: string;
  workspaceRoot: string;
  defaultProjectsDir: string;
  onClose: () => void;
  onCreated: (opts: { createdPath: string; isDir: boolean; openedWorkspace?: string }) => void;
  onCreateScratch?: () => void;
}

interface FileTemplateOption {
  id: string;
  label: string;
  ext: string;
  badge: string;
  placeholder: string;
  buildContent: (fileName: string, relDir: string) => string;
}

const FILE_TEMPLATES: FileTemplateOption[] = [
  {
    id: 'empty',
    label: '空文件',
    ext: '',
    badge: 'FILE',
    placeholder: '例如 main.py, src/App.tsx, README.md',
    buildContent: () => '',
  },
  {
    id: 'py',
    label: 'Python',
    ext: '.py',
    badge: 'Py',
    placeholder: '例如 app.py 或 services/worker.py',
    buildContent: (name) =>
      `#!/usr/bin/env python3\n"""${name}"""\n\n\ndef main() -> None:\n    print("Hello from ${name}")\n\n\nif __name__ == "__main__":\n    main()\n`,
  },
  {
    id: 'java',
    label: 'Java Class',
    ext: '.java',
    badge: 'J',
    placeholder: '例如 Main.java 或 com/demo/UserService.java',
    buildContent: (name, relDir) => {
      const cls = name.replace(/\.java$/i, '').replace(/[^a-zA-Z0-9_$]/g, '') || 'Main';
      const cleanedDir = relDir.replace(/\\/g, '/').replace(/^.*?(?:src\/main\/java|src)\/?/, '').replace(/^\/+|\/+$/g, '');
      const pkg = cleanedDir ? `package ${cleanedDir.replace(/\//g, '.')};\n\n` : '';
      return `${pkg}public class ${cls} {\n    public static void main(String[] args) {\n        System.out.println("${cls} ready");\n    }\n}\n`;
    },
  },
  {
    id: 'go',
    label: 'Go File',
    ext: '.go',
    badge: 'Go',
    placeholder: '例如 main.go 或 internal/handler/api.go',
    buildContent: (_name, relDir) => {
      const segs = relDir.replace(/\\/g, '/').split('/').filter(Boolean);
      const pkg = segs.length > 0 ? segs[segs.length - 1].replace(/[^a-zA-Z0-9_]/g, '') || 'main' : 'main';
      if (pkg === 'main') {
        return `package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Hello from JetLite")\n}\n`;
      }
      return `package ${pkg}\n`;
    },
  },
  {
    id: 'ts',
    label: 'TypeScript',
    ext: '.ts',
    badge: 'TS',
    placeholder: '例如 index.ts 或 utils/helper.ts',
    buildContent: (name) => `// ${name}\n\nexport function run(): void {\n  console.log('${name} loaded');\n}\n`,
  },
  {
    id: 'tsx',
    label: 'React TSX',
    ext: '.tsx',
    badge: 'TX',
    placeholder: '例如 components/Card.tsx',
    buildContent: (name) => {
      const comp = name.replace(/\.(tsx|jsx)$/i, '').replace(/[^a-zA-Z0-9_]/g, '') || 'Component';
      return `import React from 'react';\n\nexport const ${comp}: React.FC = () => {\n  return (\n    <div>\n      <h2>${comp}</h2>\n    </div>\n  );\n};\n`;
    },
  },
  {
    id: 'sql',
    label: 'SQL Script',
    ext: '.sql',
    badge: 'DB',
    placeholder: '例如 schema.sql 或 migrations/001_init.sql',
    buildContent: (name) => `-- ${name}\nSELECT 1;\n`,
  },
  {
    id: 'http',
    label: 'HTTP Request',
    ext: '.http',
    badge: 'HT',
    placeholder: '例如 api-test.http',
    buildContent: () => `### Health Check\nGET https://httpbin.org/get\nAccept: application/json\n`,
  },
  {
    id: 'md',
    label: 'Markdown',
    ext: '.md',
    badge: 'MD',
    placeholder: '例如 README.md 或 docs/design.md',
    buildContent: (name) => `# ${name.replace(/\.md$/i, '')}\n\n`,
  },
];

export const NewItemModal: React.FC<NewItemModalProps> = ({
  open,
  initialIsDir,
  baseDir,
  workspaceRoot,
  defaultProjectsDir,
  onClose,
  onCreated,
  onCreateScratch,
}) => {
  const [isDir, setIsDir] = useState(initialIsDir);
  const [nameInput, setNameInput] = useState('');
  const [templateId, setTemplateId] = useState('empty');
  const [projectDirInput, setProjectDirInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setIsDir(initialIsDir);
      setNameInput('');
      setTemplateId('empty');
      setErrMsg('');
      const fallbackProj = defaultProjectsDir
        ? `${defaultProjectsDir}${defaultProjectsDir.includes('\\') ? '\\' : '/'}my-project`
        : 'my-project';
      setProjectDirInput(workspaceRoot || fallbackProj);
      const t = setTimeout(() => inputRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [open, initialIsDir, workspaceRoot, defaultProjectsDir]);

  if (!open) return null;

  const activeTemplate = FILE_TEMPLATES.find((t) => t.id === templateId) || FILE_TEMPLATES[0];
  const effectiveBase = workspaceRoot ? (baseDir || workspaceRoot) : projectDirInput.trim();
  const sep = effectiveBase.includes('\\') ? '\\' : '/';

  const normalizeTargetName = (raw: string): string => {
    let trimmed = raw.trim().replace(/^[\\/]+/, '');
    if (!trimmed) return '';
    if (!isDir && activeTemplate.ext && !trimmed.includes('.') && !trimmed.endsWith('/') && !trimmed.endsWith('\\')) {
      trimmed += activeTemplate.ext;
    }
    return trimmed;
  };

  const handleBrowseFolder = async () => {
    if (window.jetlite?.openFolderDialog) {
      const picked = await window.jetlite.openFolderDialog();
      if (picked) setProjectDirInput(picked);
    }
  };

  const handleSubmit = async () => {
    const finalRel = normalizeTargetName(nameInput);
    if (!finalRel && !(!workspaceRoot && isDir && projectDirInput.trim())) {
      setErrMsg(isDir ? '请输入新建文件夹名称（支持多级目录如 src/utils）' : '请输入新建文件名（例如 app.py 或 src/Main.java）');
      inputRef.current?.focus();
      return;
    }
    if (!effectiveBase) {
      setErrMsg('请指定工程目录路径');
      return;
    }

    setBusy(true);
    setErrMsg('');
    try {
      let openedWS: string | undefined;
      let targetBase = effectiveBase;
      // If no workspace is open yet, create & open the project directory automatically!
      if (!workspaceRoot) {
        const wsInfo = await api<{ root: string }>('/api/workspace/open', {
          method: 'POST',
          body: JSON.stringify({ path: projectDirInput.trim(), createIfMissing: true }),
        });
        openedWS = wsInfo.root;
        targetBase = wsInfo.root;
        if (isDir && !finalRel) {
          onCreated({ createdPath: wsInfo.root, isDir: true, openedWorkspace: openedWS });
          onClose();
          return;
        }
      }

      const targetSep = targetBase.includes('\\') ? '\\' : '/';
      const normalizedRel = finalRel.replace(/[\\/]+/g, targetSep);
      const fullTarget = `${targetBase.replace(/[\\/]+$/, '')}${targetSep}${normalizedRel}`;

      let content = '';
      if (!isDir && activeTemplate.id !== 'empty') {
        const parts = finalRel.replace(/\\/g, '/').split('/');
        const baseFileName = parts[parts.length - 1];
        const parentRel = parts.slice(0, -1).join('/');
        content = activeTemplate.buildContent(baseFileName, parentRel);
      }

      const res = await api<{ ok: boolean; path?: string }>('/api/fs/create', {
        method: 'POST',
        body: JSON.stringify({ path: fullTarget, isDir, content }),
      });

      onCreated({
        createdPath: res.path || fullTarget,
        isDir,
        openedWorkspace: openedWS,
      });
      onClose();
    } catch (e: any) {
      setErrMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const finalPreviewRel = normalizeTargetName(nameInput);
  const previewPath = effectiveBase
    ? `${effectiveBase.replace(/[\\/]+$/, '')}${finalPreviewRel ? `${sep}${finalPreviewRel.replace(/[\\/]+/g, sep)}` : ''}`
    : finalPreviewRel;

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 11500 }}
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          handleSubmit();
        }
      }}
    >
      <div className="modal" style={{ width: 540, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            {isDir ? <FolderPlus size={16} color="var(--accent-hover)" /> : <FilePlus size={16} color="var(--accent-hover)" />}
            <span>{isDir ? '新建文件夹 / 包 · New Directory' : '新建文件 · New File'}</span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
        </div>

        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Mode Switcher */}
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${!isDir ? 'btn-primary' : ''}`}
              onClick={() => setIsDir(false)}
            >
              <FilePlus size={13} /> 新建文件 (File)
            </button>
            <button
              type="button"
              className={`btn btn-sm ${isDir ? 'btn-primary' : ''}`}
              onClick={() => setIsDir(true)}
            >
              <FolderPlus size={13} /> 新建目录 / 包 (Directory)
            </button>
            {!workspaceRoot && onCreateScratch && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => {
                  onClose();
                  onCreateScratch();
                }}
              >
                <Sparkles size={12} /> 临时草稿 (Scratch)
              </button>
            )}
          </div>

          {/* When no workspace is open yet, allow creating/selecting a project folder */}
          {!workspaceRoot && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: 'rgba(53, 116, 240, 0.08)',
                border: '1px solid rgba(53, 116, 240, 0.25)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                当前尚未打开工程目录，系统将自动创建并打开以下本地工程目录：
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                  value={projectDirInput}
                  onChange={(e) => setProjectDirInput(e.target.value)}
                  placeholder="输入本地新工程目录路径..."
                />
                {window.jetlite?.openFolderDialog && (
                  <button type="button" className="btn btn-sm" onClick={handleBrowseFolder}>
                    <FolderOpen size={13} /> 浏览...
                  </button>
                )}
              </div>
            </div>
          )}

          {/* File Templates */}
          {!isDir && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {FILE_TEMPLATES.map((tpl) => {
                const active = tpl.id === templateId;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    className="btn btn-sm"
                    style={{
                      padding: '3px 8px',
                      fontSize: 11.5,
                      borderColor: active ? 'var(--accent)' : 'var(--border)',
                      background: active ? 'rgba(53, 116, 240, 0.18)' : 'var(--bg-elevated)',
                      color: active ? 'var(--text-bright)' : 'var(--text-secondary)',
                    }}
                    onClick={() => {
                      setTemplateId(tpl.id);
                      inputRef.current?.focus();
                    }}
                  >
                    <span style={{ fontWeight: 700, fontSize: 10, opacity: 0.85 }}>{tpl.badge}</span>
                    <span>{tpl.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* File / Directory Name Input */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
              {isDir
                ? '目录名称（支持多级路径，如 src/main/java/com/demo）'
                : `文件名称${activeTemplate.ext ? `（自动补全 ${activeTemplate.ext}，支持多级路径）` : '（支持多级路径，如 src/app.py）'}`}
            </label>
            <input
              ref={inputRef}
              className="input"
              data-testid="new-item-name-input"
              style={{ width: '100%', padding: '8px 10px', fontSize: 13, fontFamily: 'var(--font-mono)' }}
              placeholder={isDir ? '例如 src/components 或 pkg/api' : activeTemplate.placeholder}
              value={nameInput}
              onChange={(e) => {
                setNameInput(e.target.value);
                if (errMsg) setErrMsg('');
              }}
            />
          </div>

          {/* Target path preview */}
          <div
            style={{
              fontSize: 11,
              color: 'var(--text-muted)',
              fontFamily: 'var(--font-mono)',
              padding: '6px 9px',
              borderRadius: 6,
              background: 'var(--bg-input)',
              border: '1px solid var(--border)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={previewPath}
          >
            目标路径: {previewPath || '—'}
          </div>

          {errMsg && (
            <div
              style={{
                fontSize: 12,
                color: '#ff7b86',
                background: 'rgba(229, 83, 96, 0.12)',
                border: '1px solid rgba(229, 83, 96, 0.3)',
                borderRadius: 6,
                padding: '7px 10px',
              }}
            >
              {errMsg}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 }}>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              取消 (Esc)
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="new-item-submit-btn"
              onClick={handleSubmit}
              disabled={busy}
            >
              {busy ? '正在创建...' : isDir ? '创建目录 (Enter)' : '创建并打开 (Enter)'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
