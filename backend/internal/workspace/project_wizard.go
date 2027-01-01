package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"jetlite-core/internal/sysproc"
)

type CreateProjectRequest struct {
	Template     string   `json:"template"`     // "java-maven", "java-gradle", "java-native", "spring-boot", "python-pure", "python-fastapi", "python-flask", "go-mod", "react-ts", "vue-ts", "node-ts", "rust-cargo", "cpp-cmake", "empty"
	Name         string   `json:"name"`         // Project folder name
	Location     string   `json:"location"`     // Parent folder (defaults to DefaultProjectsDir)
	GroupID      string   `json:"groupId"`      // Java/Maven/Spring e.g. "com.example"
	ArtifactID   string   `json:"artifactId"`   // Java/Maven/Spring e.g. "demo"
	PackageName  string   `json:"packageName"`  // Java package or Go module
	JavaVersion  string   `json:"javaVersion"`  // "17", "21", "11", "8"
	BuildSystem  string   `json:"buildSystem"`  // "maven", "gradle-kts", "gradle", "intellij"
	Dependencies []string `json:"dependencies"` // Spring Boot starters: "web", "jpa", "mybatis", "mysql", "postgresql", "sqlite", "lombok", "validation", "actuator"
	CreateVenv   bool     `json:"createVenv"`   // Python: run `python -m venv .venv`
	PythonBin    string   `json:"pythonBin"`    // Base python interpreter
	SampleCode   bool     `json:"sampleCode"`   // Generate starter sample code
	InitGit      bool     `json:"initGit"`      // Initialize Git repository
}

type CreateProjectResult struct {
	OK           bool     `json:"ok"`
	ProjectDir   string   `json:"projectDir"`
	EntryFile    string   `json:"entryFile"`
	CreatedFiles []string `json:"createdFiles"`
	GitInited    bool     `json:"gitInited"`
	VenvCreated  bool     `json:"venvCreated"`
	VenvPython   string   `json:"venvPython,omitempty"`
	Message      string   `json:"message"`
}

func sanitizePkgIdent(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '_' {
			b.WriteRune(r)
		}
	}
	res := strings.Trim(b.String(), ".")
	if res == "" {
		return "com.example.app"
	}
	return res
}

func CreateProjectFromTemplate(req CreateProjectRequest) (*CreateProjectResult, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return nil, errors.New("请输入项目名称 (Project Name)")
	}
	parent := strings.TrimSpace(req.Location)
	if parent == "" {
		parent = DefaultProjectsDir()
	} else {
		parent = filepath.Clean(filepath.FromSlash(parent))
	}
	projDir, err := filepath.Abs(filepath.Join(parent, name))
	if err != nil {
		return nil, err
	}
	if entries, rdErr := os.ReadDir(projDir); rdErr == nil && len(entries) > 0 {
		return nil, fmt.Errorf("目标目录 %s 已存在且非空，请更换项目名称", projDir)
	}
	if err := os.MkdirAll(projDir, 0755); err != nil {
		return nil, fmt.Errorf("无法创建项目目录: %w", err)
	}

	var created []string
	writeRel := func(relSlash, content string) (string, error) {
		full := filepath.Join(projDir, filepath.FromSlash(relSlash))
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			return "", err
		}
		if err := os.WriteFile(full, []byte(content), 0644); err != nil {
			return "", err
		}
		created = append(created, relSlash)
		return full, nil
	}

	javaVer := strings.TrimSpace(req.JavaVersion)
	if javaVer == "" {
		javaVer = "17"
	}
	groupID := strings.TrimSpace(req.GroupID)
	if groupID == "" {
		groupID = "com.example"
	}
	artifactID := strings.TrimSpace(req.ArtifactID)
	if artifactID == "" {
		artifactID = strings.ToLower(strings.ReplaceAll(name, " ", "-"))
	}
	pkgName := strings.TrimSpace(req.PackageName)
	if pkgName == "" {
		pkgName = sanitizePkgIdent(groupID + "." + strings.ReplaceAll(artifactID, "-", ""))
	}
	pkgSlash := strings.ReplaceAll(pkgName, ".", "/")

	var entryFile string
	tpl := strings.TrimSpace(req.Template)
	if tpl == "" {
		tpl = "java-maven"
	}

	switch tpl {
	case "java-maven":
		pom := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <groupId>%s</groupId>
    <artifactId>%s</artifactId>
    <version>1.0-SNAPSHOT</version>
    <name>%s</name>

    <properties>
        <maven.compiler.source>%s</maven.compiler.source>
        <maven.compiler.target>%s</maven.compiler.target>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>
</project>
`, groupID, artifactID, name, javaVer, javaVer)
		_, _ = writeRel("pom.xml", pom)
		_, _ = writeRel(".gitignore", "target/\n.idea/\n*.iml\n*.class\n*.log\n.DS_Store\n")
		_ = os.MkdirAll(filepath.Join(projDir, "src", "main", "resources"), 0755)
		_ = os.MkdirAll(filepath.Join(projDir, "src", "test", "java", filepath.FromSlash(pkgSlash)), 0755)
		mainJava := fmt.Sprintf(`package %s;

public class Main {
    public static void main(String[] args) {
        System.out.println("Hello from %s (MASTERBRAIN Java %s)!");
    }
}
`, pkgName, name, javaVer)
		entryFile, _ = writeRel("src/main/java/"+pkgSlash+"/Main.java", mainJava)

	case "java-gradle":
		kts := fmt.Sprintf(`plugins {
    java
    application
}

group = "%s"
version = "1.0-SNAPSHOT"

repositories {
    mavenCentral()
}

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(%s))
    }
}

application {
    mainClass.set("%s.Main")
}
`, groupID, javaVer, pkgName)
		_, _ = writeRel("build.gradle.kts", kts)
		_, _ = writeRel("settings.gradle.kts", fmt.Sprintf("rootProject.name = %q\n", artifactID))
		_, _ = writeRel(".gitignore", ".gradle/\nbuild/\n.idea/\n*.class\n")
		mainJava := fmt.Sprintf(`package %s;

public class Main {
    public static void main(String[] args) {
        System.out.println("Hello from %s (Gradle + Java %s)!");
    }
}
`, pkgName, name, javaVer)
		entryFile, _ = writeRel("src/main/java/"+pkgSlash+"/Main.java", mainJava)

	case "java-native":
		_, _ = writeRel(".gitignore", "out/\n*.class\n.DS_Store\n")
		mainJava := fmt.Sprintf(`package %s;

public class Main {
    public static void main(String[] args) {
        System.out.println("Hello from %s!");
    }
}
`, pkgName, name)
		entryFile, _ = writeRel("src/"+pkgSlash+"/Main.java", mainJava)

	case "spring-boot":
		depSet := map[string]bool{}
		for _, d := range req.Dependencies {
			depSet[strings.ToLower(strings.TrimSpace(d))] = true
		}
		if len(depSet) == 0 {
			depSet["web"] = true
		}
		var depXML strings.Builder
		addDep := func(g, a, ver, scope string) {
			depXML.WriteString("        <dependency>\n")
			depXML.WriteString(fmt.Sprintf("            <groupId>%s</groupId>\n", g))
			depXML.WriteString(fmt.Sprintf("            <artifactId>%s</artifactId>\n", a))
			if ver != "" {
				depXML.WriteString(fmt.Sprintf("            <version>%s</version>\n", ver))
			}
			if scope != "" {
				depXML.WriteString(fmt.Sprintf("            <scope>%s</scope>\n", scope))
			}
			depXML.WriteString("        </dependency>\n")
		}
		if depSet["web"] {
			addDep("org.springframework.boot", "spring-boot-starter-web", "", "")
		} else {
			addDep("org.springframework.boot", "spring-boot-starter", "", "")
		}
		if depSet["jpa"] {
			addDep("org.springframework.boot", "spring-boot-starter-data-jpa", "", "")
		}
		if depSet["validation"] {
			addDep("org.springframework.boot", "spring-boot-starter-validation", "", "")
		}
		if depSet["actuator"] {
			addDep("org.springframework.boot", "spring-boot-starter-actuator", "", "")
		}
		if depSet["mybatis"] {
			addDep("org.mybatis.spring.boot", "mybatis-spring-boot-starter", "3.0.4", "")
		}
		if depSet["mysql"] {
			addDep("com.mysql", "mysql-connector-j", "", "runtime")
		}
		if depSet["postgresql"] {
			addDep("org.postgresql", "postgresql", "", "runtime")
		}
		if depSet["lombok"] {
			addDep("org.projectlombok", "lombok", "", "provided")
		}
		addDep("org.springframework.boot", "spring-boot-starter-test", "", "test")

		pom := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>
    <parent>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-parent</artifactId>
        <version>3.4.1</version>
        <relativePath/>
    </parent>

    <groupId>%s</groupId>
    <artifactId>%s</artifactId>
    <version>0.0.1-SNAPSHOT</version>
    <name>%s</name>
    <description>Spring Boot project generated by MASTERBRAIN IDE</description>

    <properties>
        <java.version>%s</java.version>
    </properties>

    <dependencies>
%s    </dependencies>

    <build>
        <plugins>
            <plugin>
                <groupId>org.springframework.boot</groupId>
                <artifactId>spring-boot-maven-plugin</artifactId>
            </plugin>
        </plugins>
    </build>
</project>
`, groupID, artifactID, name, javaVer, depXML.String())
		_, _ = writeRel("pom.xml", pom)
		_, _ = writeRel(".gitignore", "target/\n.idea/\n*.iml\n*.log\n.DS_Store\n")

		yml := fmt.Sprintf("spring:\n  application:\n    name: %s\nserver:\n  port: 8080\n", artifactID)
		if depSet["mysql"] {
			yml += "  datasource:\n    url: jdbc:mysql://127.0.0.1:3306/app_db?useSSL=false&serverTimezone=UTC&characterEncoding=utf8\n    username: root\n    password: \"\"\n"
		}
		_, _ = writeRel("src/main/resources/application.yml", yml)

		appJava := fmt.Sprintf(`package %s;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class Application {
    public static void main(String[] args) {
        SpringApplication.run(Application.class, args);
    }
}
`, pkgName)
		entryFile, _ = writeRel("src/main/java/"+pkgSlash+"/Application.java", appJava)

		if depSet["web"] {
			ctrlJava := fmt.Sprintf(`package %s.controller;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import java.util.Map;

@RestController
public class HelloController {
    @GetMapping("/api/hello")
    public Map<String, Object> hello() {
        return Map.of("status", "ok", "service", %q);
    }
}
`, pkgName, artifactID)
			_, _ = writeRel("src/main/java/"+pkgSlash+"/controller/HelloController.java", ctrlJava)
		}

	case "python-pure", "python-fastapi", "python-flask":
		_, _ = writeRel(".gitignore", ".venv/\nvenv/\n__pycache__/\n*.pyc\n.pytest_cache/\n.env\n.DS_Store\n")
		if tpl == "python-fastapi" {
			_, _ = writeRel("requirements.txt", "fastapi>=0.115.0\nuvicorn[standard]>=0.32.0\npydantic>=2.9.0\n")
			code := `from fastapi import FastAPI

app = FastAPI(title="` + name + `")


@app.get("/")
def read_root():
    return {"status": "ok", "service": "` + name + `"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
`
			entryFile, _ = writeRel("main.py", code)
		} else if tpl == "python-flask" {
			_, _ = writeRel("requirements.txt", "flask>=3.1.0\n")
			code := `from flask import Flask, jsonify

app = Flask(__name__)


@app.get("/")
def index():
    return jsonify({"status": "ok", "service": "` + name + `"})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
`
			entryFile, _ = writeRel("app.py", code)
		} else {
			_, _ = writeRel("requirements.txt", "# Add Python dependencies here\npytest>=8.0.0\n")
			code := fmt.Sprintf(`#!/usr/bin/env python3
"""%s — Created with MASTERBRAIN IDE"""


def greet(user: str) -> str:
    return f"Hello, {user}! Welcome to %s."


def main() -> None:
    print(greet("Developer"))


if __name__ == "__main__":
    main()
`, name, name)
			entryFile, _ = writeRel("main.py", code)
		}

	case "go-mod":
		modPath := strings.TrimSpace(req.PackageName)
		if modPath == "" {
			modPath = "example.com/" + artifactID
		}
		_, _ = writeRel("go.mod", fmt.Sprintf("module %s\n\ngo 1.22\n", modPath))
		_, _ = writeRel(".gitignore", "bin/\n*.exe\n*.test\n*.out\n.DS_Store\n")
		entryFile, _ = writeRel("main.go", fmt.Sprintf(`package main

import "fmt"

func main() {
	fmt.Println("Hello from %s (Go + MASTERBRAIN)!")
}
`, name))
		_, _ = writeRel("main_test.go", `package main

import "testing"

func TestSanity(t *testing.T) {
	if 1+1 != 2 {
		t.Fatal("math broken")
	}
}
`)

	case "react-ts":
		_, _ = writeRel(".gitignore", "node_modules/\ndist/\n.DS_Store\n")
		_, _ = writeRel("package.json", fmt.Sprintf(`{
  "name": %q,
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.1",
    "@vitejs/plugin-react": "^4.3.4",
    "typescript": "^5.6.3",
    "vite": "^5.4.11"
  }
}
`, artifactID))
		_, _ = writeRel("tsconfig.json", `{"compilerOptions":{"target":"ES2022","lib":["ES2022","DOM","DOM.Iterable"],"module":"ESNext","moduleResolution":"bundler","jsx":"react-jsx","strict":true,"noEmit":true},"include":["src"]}`+"\n")
		_, _ = writeRel("vite.config.ts", "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()] });\n")
		_, _ = writeRel("index.html", fmt.Sprintf("<!doctype html>\n<html><head><meta charset=\"UTF-8\" /><title>%s</title></head><body><div id=\"root\"></div><script type=\"module\" src=\"/src/main.tsx\"></script></body></html>\n", name))
		_, _ = writeRel("src/main.tsx", "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport { App } from './App';\n\nReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);\n")
		entryFile, _ = writeRel("src/App.tsx", fmt.Sprintf("import React, { useState } from 'react';\n\nexport const App: React.FC = () => {\n  const [count, setCount] = useState(0);\n  return (\n    <main style={{ fontFamily: 'system-ui', padding: 32 }}>\n      <h1>%s</h1>\n      <button onClick={() => setCount((c) => c + 1)}>Count: {count}</button>\n    </main>\n  );\n};\n", name))

	case "vue-ts":
		_, _ = writeRel(".gitignore", "node_modules/\ndist/\n.DS_Store\n")
		_, _ = writeRel("package.json", fmt.Sprintf(`{
  "name": %q,
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  },
  "dependencies": {
    "vue": "^3.5.13"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5.2.1",
    "typescript": "^5.6.3",
    "vite": "^5.4.11"
  }
}
`, artifactID))
		_, _ = writeRel("index.html", fmt.Sprintf("<!doctype html>\n<html><head><meta charset=\"UTF-8\" /><title>%s</title></head><body><div id=\"app\"></div><script type=\"module\" src=\"/src/main.ts\"></script></body></html>\n", name))
		_, _ = writeRel("src/main.ts", "import { createApp } from 'vue';\nimport App from './App.vue';\ncreateApp(App).mount('#app');\n")
		entryFile, _ = writeRel("src/App.vue", fmt.Sprintf("<script setup lang=\"ts\">\nimport { ref } from 'vue';\nconst count = ref(0);\n</script>\n\n<template>\n  <main style=\"font-family: system-ui; padding: 32px\">\n    <h1>%s</h1>\n    <button @click=\"count++\">Count: {{ count }}</button>\n  </main>\n</template>\n", name))

	case "node-ts":
		_, _ = writeRel(".gitignore", "node_modules/\ndist/\n.DS_Store\n")
		_, _ = writeRel("package.json", fmt.Sprintf(`{
  "name": %q,
  "version": "0.1.0",
  "scripts": {
    "dev": "npx tsx src/index.ts",
    "build": "tsc"
  },
  "devDependencies": {
    "@types/node": "^22.9.0",
    "tsx": "^4.19.2",
    "typescript": "^5.6.3"
  }
}
`, artifactID))
		_, _ = writeRel("tsconfig.json", `{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","outDir":"dist","strict":true},"include":["src"]}`+"\n")
		entryFile, _ = writeRel("src/index.ts", fmt.Sprintf("console.log('Hello from %s (Node.js + TypeScript)!');\n", name))

	case "rust-cargo":
		_, _ = writeRel(".gitignore", "/target\n")
		_, _ = writeRel("Cargo.toml", fmt.Sprintf("[package]\nname = %q\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n", artifactID))
		entryFile, _ = writeRel("src/main.rs", fmt.Sprintf("fn main() {\n    println!(\"Hello from %s (Rust + MASTERBRAIN)!\");\n}\n", name))

	case "cpp-cmake":
		_, _ = writeRel(".gitignore", "build/\ncmake-build-*/\n")
		_, _ = writeRel("CMakeLists.txt", fmt.Sprintf("cmake_minimum_required(VERSION 3.20)\nproject(%s CXX)\nset(CMAKE_CXX_STANDARD 20)\nadd_executable(%s src/main.cpp)\n", artifactID, artifactID))
		entryFile, _ = writeRel("src/main.cpp", fmt.Sprintf("#include <iostream>\n\nint main() {\n    std::cout << \"Hello from %s (C++20 + MASTERBRAIN)!\" << std::endl;\n    return 0;\n}\n", name))

	default: // "empty"
		_, _ = writeRel(".gitignore", ".DS_Store\n*.log\n")
		entryFile, _ = writeRel("README.md", fmt.Sprintf("# %s\n\nCreated with **MASTERBRAIN IDE**.\n", name))
	}

	res := &CreateProjectResult{
		OK:           true,
		ProjectDir:   projDir,
		EntryFile:    entryFile,
		CreatedFiles: created,
		Message:      fmt.Sprintf("项目 %s 创建成功", name),
	}

	// Optional Python virtualenv creation (PyCharm experience!)
	if req.CreateVenv && strings.HasPrefix(tpl, "python-") {
		pyBin := strings.TrimSpace(req.PythonBin)
		if pyBin == "" {
			if runtime.GOOS == "windows" {
				if p, err := exec.LookPath("python"); err == nil {
					pyBin = p
				}
			}
			if pyBin == "" {
				if p, err := exec.LookPath("python3"); err == nil {
					pyBin = p
				} else if p, err := exec.LookPath("python"); err == nil {
					pyBin = p
				}
			}
		}
		if pyBin != "" {
			ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
			defer cancel()
			venvPath := filepath.Join(projDir, ".venv")
			venvCmd := exec.CommandContext(ctx, pyBin, "-m", "venv", venvPath)
			sysproc.HideWindow(venvCmd)
			if err := venvCmd.Run(); err == nil {
				res.VenvCreated = true
				if runtime.GOOS == "windows" {
					res.VenvPython = filepath.Join(venvPath, "Scripts", "python.exe")
				} else {
					res.VenvPython = filepath.Join(venvPath, "bin", "python")
				}
			}
		}
	}

	// Optional Git Init
	if req.InitGit {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "git", "init")
		sysproc.HideWindow(cmd)
		cmd.Dir = projDir
		if cmd.Run() == nil {
			res.GitInited = true
		}
	}

	return res, nil
}
