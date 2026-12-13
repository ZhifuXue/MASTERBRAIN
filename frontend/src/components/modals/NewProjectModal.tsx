import React, { useEffect, useState } from 'react';
import {
  Coffee, Cpu, FileCode2, FolderOpen, Globe, Layers, Rocket, Sparkles, Terminal, Check,
} from 'lucide-react';
import { api } from '../../api/client';

export interface CreatedProjectPayload {
  ok: boolean;
  projectDir: string;
  entryFile: string;
  createdFiles: string[];
  gitInited: boolean;
  venvCreated: boolean;
  venvPython?: string;
  message: string;
}

interface NewProjectModalProps {
  open: boolean;
  defaultLocation: string;
  onClose: () => void;
  onCreated: (res: CreatedProjectPayload) => void;
}

type GeneratorCategory =
  | 'java'
  | 'spring-boot'
  | 'python'
  | 'go'
  | 'web-ts'
  | 'rust'
  | 'cpp'
  | 'empty';

const GENERATORS: { id: GeneratorCategory; label: string; badge: string; desc: string; icon: React.ReactNode }[] = [
  { id: 'java', label: 'Java', badge: 'IntelliJ', desc: '标准 Java 工程（支持 Maven / Gradle / 原生结构）', icon: <Coffee size={14} color="#f59e0b" /> },
  { id: 'spring-boot', label: 'Spring Boot', badge: 'Spring Initializr', desc: 'Spring Boot 3.4 微服务脚手架与常用 Starter 依赖勾选', icon: <Rocket size={14} color="#22c55e" /> },
  { id: 'python', label: 'Python', badge: 'PyCharm', desc: 'Pure Python / FastAPI / Flask + 一键创建 .venv 虚拟环境', icon: <Terminal size={14} color="#38bdf8" /> },
  { id: 'go', label: 'Go (Golang)', badge: 'Go Module', desc: '标准 go.mod 工程与可执行 main + 单元测试模板', icon: <Cpu size={14} color="#06b6d4" /> },
  { id: 'web-ts', label: 'React / Vue / Node', badge: 'TypeScript', desc: 'React 19 + Vite、Vue 3 + Vite 或 Node.js + TS 工程', icon: <Globe size={14} color="#818cf8" /> },
  { id: 'rust', label: 'Rust (Cargo)', badge: 'Cargo', desc: '标准 Cargo.toml + src/main.rs 系统级工程', icon: <Layers size={14} color="#fb923c" /> },
  { id: 'cpp', label: 'C / C++ (CMake)', badge: 'CMake', desc: '跨平台 CMakeLists.txt + C++20 main.cpp 工程', icon: <FileCode2 size={14} color="#a78bfa" /> },
  { id: 'empty', label: 'Empty Project', badge: '通用', desc: '干净空白工程目录（可选初始化 Git 与 README）', icon: <Sparkles size={14} color="#94a3b8" /> },
];

const SPRING_STARTERS = [
  { id: 'web', label: 'Spring Web (REST MVC)' },
  { id: 'lombok', label: 'Lombok' },
  { id: 'mybatis', label: 'MyBatis Spring Boot' },
  { id: 'jpa', label: 'Spring Data JPA' },
  { id: 'mysql', label: 'MySQL Driver' },
  { id: 'postgresql', label: 'PostgreSQL Driver' },
  { id: 'validation', label: 'Bean Validation' },
  { id: 'actuator', label: 'Spring Boot Actuator' },
];

export const NewProjectModal: React.FC<NewProjectModalProps> = ({
  open,
  defaultLocation,
  onClose,
  onCreated,
}) => {
  const [category, setCategory] = useState<GeneratorCategory>('java');
  const [name, setName] = useState('demo-app');
  const [location, setLocation] = useState(defaultLocation || '');
  const [initGit, setInitGit] = useState(true);
  const [sampleCode, setSampleCode] = useState(true);

  // Java / Spring options
  const [javaBuild, setJavaBuild] = useState<'maven' | 'gradle' | 'native'>('maven');
  const [javaVersion, setJavaVersion] = useState('17');
  const [groupId, setGroupId] = useState('com.example');
  const [artifactId, setArtifactId] = useState('demo-app');
  const [springDeps, setSpringDeps] = useState<string[]>(['web', 'lombok', 'mysql']);

  // Python options
  const [pyFramework, setPyFramework] = useState<'python-pure' | 'python-fastapi' | 'python-flask'>('python-pure');
  const [createVenv, setCreateVenv] = useState(false);
  const [pythonBin, setPythonBin] = useState('');

  // Go & Web options
  const [goModule, setGoModule] = useState('example.com/demo-app');
  const [webFramework, setWebFramework] = useState<'react-ts' | 'vue-ts' | 'node-ts'>('react-ts');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open && defaultLocation && !location) {
      setLocation(defaultLocation);
    }
  }, [open, defaultLocation]);

  useEffect(() => {
    const clean = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-') || 'app';
    setArtifactId(clean);
    setGoModule(`example.com/${clean}`);
  }, [name]);

  if (!open) return null;

  const toggleSpringDep = (id: string) => {
    setSpringDeps((prev) => (prev.includes(id) ? prev.filter((d) => d !== id) : [...prev, id]));
  };

  const resolveTemplate = (): string => {
    switch (category) {
      case 'java':
        return javaBuild === 'gradle' ? 'java-gradle' : javaBuild === 'native' ? 'java-native' : 'java-maven';
      case 'spring-boot':
        return 'spring-boot';
      case 'python':
        return pyFramework;
      case 'go':
        return 'go-mod';
      case 'web-ts':
        return webFramework;
      case 'rust':
        return 'rust-cargo';
      case 'cpp':
        return 'cpp-cmake';
      default:
        return 'empty';
    }
  };

  const handleBrowseLocation = async () => {
    if (window.jetlite?.openFolderDialog) {
      const picked = await window.jetlite.openFolderDialog();
      if (picked) setLocation(picked);
    }
  };

  const handleCreate = async () => {
    if (!name.trim()) {
      setError('请输入项目名称 (Project Name)');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const template = resolveTemplate();
      const pkg =
        category === 'go'
          ? goModule.trim()
          : `${groupId.trim() || 'com.example'}.${(artifactId || name).replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'app'}`;
      const res = await api<CreatedProjectPayload>('/api/workspace/create-project', {
        method: 'POST',
        body: JSON.stringify({
          template,
          name: name.trim(),
          location: location.trim(),
          groupId: groupId.trim(),
          artifactId: artifactId.trim() || name.trim(),
          packageName: pkg,
          javaVersion,
          buildSystem: javaBuild,
          dependencies: springDeps,
          createVenv: category === 'python' ? createVenv : false,
          pythonBin: pythonBin.trim(),
          sampleCode,
          initGit,
        }),
      });
      onCreated(res);
      onClose();
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const sep = location.includes('\\') ? '\\' : '/';
  const previewPath = location ? `${location.replace(/[\\/]+$/, '')}${sep}${name.trim() || ''}` : name.trim();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="new-project-modal"
        style={{ width: 820, maxWidth: '95vw', height: 560, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-header" style={{ padding: '10px 14px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700 }}>
            <Sparkles size={14} color="var(--accent-text)" /> 新建项目 · New Project (IntelliJ / PyCharm 标准脚手架)
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '230px 1fr' }}>
          {/* Left Generator Sidebar */}
          <div
            style={{
              borderRight: '1px solid var(--border)',
              background: 'var(--bg-panel-alt)',
              padding: 8,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', padding: '4px 8px', textTransform: 'uppercase' }}>
              Generators
            </div>
            {GENERATORS.map((g) => {
              const active = category === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  data-testid={`new-proj-gen-${g.id}`}
                  onClick={() => setCategory(g.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 7,
                    border: 'none',
                    cursor: 'pointer',
                    textAlign: 'left',
                    background: active ? 'var(--bg-active)' : 'transparent',
                    color: active ? 'var(--accent-text)' : 'var(--text-primary)',
                    boxShadow: active ? 'inset 2px 0 0 var(--accent)' : 'none',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: active ? 600 : 500 }}>
                    {g.icon}
                    {g.label}
                  </span>
                  <span
                    style={{
                      fontSize: 9.5,
                      padding: '1px 5px',
                      borderRadius: 4,
                      background: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                      color: active ? 'var(--accent-text)' : 'var(--text-muted)',
                    }}
                  >
                    {g.badge}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right Configuration Panel */}
          <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 13 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', paddingBottom: 8, borderBottom: '1px solid var(--border)' }}>
              {GENERATORS.find((g) => g.id === category)?.desc}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>项目名称 (Name)</span>
                <input
                  className="input mono"
                  data-testid="new-project-name-input"
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="my-project"
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>存放目录 (Location)</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input mono"
                    data-testid="new-project-location-input"
                    style={{ flex: 1 }}
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="/path/to/projects"
                  />
                  {window.jetlite?.openFolderDialog && (
                    <button type="button" className="btn btn-sm" onClick={handleBrowseLocation} title="浏览目录">
                      <FolderOpen size={13} />
                    </button>
                  )}
                </div>
              </label>
            </div>

            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: -6 }}>
              将创建于: <code className="mono" style={{ color: 'var(--accent-text)' }}>{previewPath}</code>
            </div>

            <div style={{ display: 'flex', gap: 18, alignItems: 'center', fontSize: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={initGit} onChange={(e) => setInitGit(e.target.checked)} />
                初始化 Git 仓库 (<code className="mono">git init</code>)
              </label>
              {category !== 'empty' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={sampleCode} onChange={(e) => setSampleCode(e.target.checked)} />
                  生成可运行示例代码 (Add sample code)
                </label>
              )}
            </div>

            {/* Category-Specific Fields */}
            {category === 'java' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 11, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', width: 95 }}>构建系统:</span>
                  <div className="segmented">
                    <button type="button" className={`seg-btn ${javaBuild === 'maven' ? 'active' : ''}`} onClick={() => setJavaBuild('maven')}>Maven (pom.xml)</button>
                    <button type="button" className={`seg-btn ${javaBuild === 'gradle' ? 'active' : ''}`} onClick={() => setJavaBuild('gradle')}>Gradle (Kotlin)</button>
                    <button type="button" className={`seg-btn ${javaBuild === 'native' ? 'active' : ''}`} onClick={() => setJavaBuild('native')}>IntelliJ Native</button>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>JDK 版本</span>
                    <select className="select" value={javaVersion} onChange={(e) => setJavaVersion(e.target.value)}>
                      <option value="21">Java 21 LTS</option>
                      <option value="17">Java 17 LTS</option>
                      <option value="11">Java 11</option>
                      <option value="8">Java 8</option>
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Group ID</span>
                    <input className="input mono" value={groupId} onChange={(e) => setGroupId(e.target.value)} />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Artifact ID</span>
                    <input className="input mono" value={artifactId} onChange={(e) => setArtifactId(e.target.value)} />
                  </label>
                </div>
              </div>
            )}

            {category === 'spring-boot' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>JDK 版本</span>
                    <select className="select" value={javaVersion} onChange={(e) => setJavaVersion(e.target.value)}>
                      <option value="21">Java 21 LTS</option>
                      <option value="17">Java 17 LTS</option>
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Group ID</span>
                    <input className="input mono" value={groupId} onChange={(e) => setGroupId(e.target.value)} />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Artifact ID</span>
                    <input className="input mono" value={artifactId} onChange={(e) => setArtifactId(e.target.value)} />
                  </label>
                </div>

                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    Spring Boot 3.4 Starter 依赖勾选:
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    {SPRING_STARTERS.map((st) => {
                      const checked = springDeps.includes(st.id);
                      return (
                        <label
                          key={st.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 7,
                            padding: '6px 9px',
                            borderRadius: 6,
                            border: `1px solid ${checked ? 'var(--accent)' : 'var(--border)'}`,
                            background: checked ? 'var(--bg-active-soft)' : 'var(--bg-panel-alt)',
                            fontSize: 11.5,
                            cursor: 'pointer',
                          }}
                        >
                          <input type="checkbox" checked={checked} onChange={() => toggleSpringDep(st.id)} />
                          <span>{st.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {category === 'python' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 11, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', width: 85 }}>项目类型:</span>
                  <div className="segmented">
                    <button type="button" className={`seg-btn ${pyFramework === 'python-pure' ? 'active' : ''}`} onClick={() => setPyFramework('python-pure')}>Pure Python</button>
                    <button type="button" className={`seg-btn ${pyFramework === 'python-fastapi' ? 'active' : ''}`} onClick={() => setPyFramework('python-fastapi')}>FastAPI 服务</button>
                    <button type="button" className={`seg-btn ${pyFramework === 'python-flask' ? 'active' : ''}`} onClick={() => setPyFramework('python-flask')}>Flask Web</button>
                  </div>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                  <input type="checkbox" checked={createVenv} onChange={(e) => setCreateVenv(e.target.checked)} />
                  自动创建独立虚拟环境 (<code className="mono">python -m venv .venv</code>) 并设为当前项目解释器
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>基础 Python 解释器（留空自动探测系统 python3 / python）</span>
                  <input
                    className="input mono"
                    placeholder="python3"
                    value={pythonBin}
                    onChange={(e) => setPythonBin(e.target.value)}
                  />
                </label>
              </div>
            )}

            {category === 'go' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Go Module 路径 (<code className="mono">go.mod</code>)</span>
                  <input className="input mono" value={goModule} onChange={(e) => setGoModule(e.target.value)} placeholder="github.com/yourname/project" />
                </label>
              </div>
            )}

            {category === 'web-ts' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>前端 / Node 框架模板:</span>
                <div className="segmented">
                  <button type="button" className={`seg-btn ${webFramework === 'react-ts' ? 'active' : ''}`} onClick={() => setWebFramework('react-ts')}>React 19 + Vite + TS</button>
                  <button type="button" className={`seg-btn ${webFramework === 'vue-ts' ? 'active' : ''}`} onClick={() => setWebFramework('vue-ts')}>Vue 3 + Vite + TS</button>
                  <button type="button" className={`seg-btn ${webFramework === 'node-ts' ? 'active' : ''}`} onClick={() => setWebFramework('node-ts')}>Node.js + TypeScript</button>
                </div>
              </div>
            )}

            {error && (
              <div style={{ padding: '7px 10px', borderRadius: 7, background: 'var(--red-soft)', color: 'var(--red)', fontSize: 12 }}>
                {error}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
          }}
        >
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消 (Cancel)
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="new-project-create-btn"
            onClick={handleCreate}
            disabled={busy || !name.trim()}
          >
            <Check size={13} /> {busy ? '正在创建项目...' : '创建项目 (Create)'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default NewProjectModal;
