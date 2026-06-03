# 贡献指南

感谢你对 MiniCode 项目的关注！本文档将帮助你了解如何参与贡献。

---

## 目录

- [开发环境搭建](#开发环境搭建)
- [代码规范](#代码规范)
- [提交规范](#提交规范)
- [PR 流程](#pr-流程)
- [测试要求](#测试要求)

---

## 开发环境搭建

### 环境要求

- Node.js >= 18.0.0
- npm 或 pnpm
- Git

### 搭建步骤

```bash
# 1. Fork 并克隆项目
git clone https://github.com/your-username/minicode.git
cd minicode

# 2. 安装依赖
npm install

# 3. 构建项目
npm run build

# 4. 配置 API Key（用于测试）
node dist/index.js config set apiKey sk-your-api-key

# 5. 验证安装
node dist/index.js --version
```

### 开发命令

```bash
# 开发模式（文件变更自动重新构建）
npm run dev

# 构建
npm run build

# 类型检查
npm run lint

# 运行测试
npm test

# 运行测试（监听模式）
npm test -- --watch
```

### 项目结构

```
src/
├── agent/           # Agent 循环与上下文管理
├── cli/             # 命令行界面
├── core/            # 核心抽象层（Session、Events、Bootstrap）
├── llm/             # LLM 提供商抽象与实现
├── memory/          # 长期记忆系统
├── plugins/         # 插件系统
├── server/          # Web UI 服务器
├── tools/           # 内置工具
├── utils/           # 工具函数（配置、日志）
└── __tests__/       # 单元测试
```

---

## 代码规范

### TypeScript 规范

- 使用 TypeScript strict 模式
- 所有公共 API 必须有类型注解
- 避免使用 `any`，优先使用 `unknown` 并进行类型守卫
- 使用 `interface` 定义对象类型，`type` 定义联合类型和工具类型

### 命名规范

| 类型 | 规范 | 示例 |
|------|------|------|
| 文件名 | kebab-case | `tool-factory.ts`、`file-store.ts` |
| 类名 | PascalCase | `Session`、`EventEmitter`、`ToolRegistry` |
| 接口名 | PascalCase（无 `I` 前缀） | `Tool`、`MemoryStore`、`LLMProvider` |
| 函数名 | camelCase | `createToolRegistry`、`loadConfig` |
| 常量 | UPPER_SNAKE_CASE | `MAX_FILE_READ_SIZE`、`DEFAULT_TIMEOUT` |
| 变量/参数 | camelCase | `toolContext`、`memoryStore` |

### 代码风格

- 使用 2 空格缩进
- 使用单引号或双引号（项目中两种都有使用，保持一致即可）
- 每个文件末尾保留空行
- 函数和类必须有 JSDoc 注释说明用途
- 复杂逻辑需要行内注释

### 错误处理

- 使用 `try/catch` 捕获异步错误
- 错误信息必须包含足够的上下文
- 工具执行错误返回 `Error: ...` 格式的字符串，不抛出异常
- 使用 `logger.error` 记录错误，不使用 `console.error`

```typescript
// 好的做法
try {
  const content = await readFile(filePath, "utf-8");
  return content;
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  return `Error reading file: ${message}`;
}

// 不好的做法
try {
  const content = await readFile(filePath, "utf-8");
  return content;
} catch (err) {
  throw err; // 不处理直接抛出
}
```

### 导入规范

- 使用 `import type` 导入仅用于类型注解的导入
- 相对路径使用 `.js` 后缀（ESM 兼容）
- 按照 Node.js 内置模块 → 第三方模块 → 本地模块的顺序排列

```typescript
import { readFile } from "node:fs/promises";       // Node.js 内置
import { resolve } from "node:path";                // Node.js 内置
import type { Tool } from "./registry.js";           // 本地类型
import { safePath } from "./filesystem.js";          // 本地模块
```

---

## 提交规范

### Commit Message 格式

使用 [Conventional Commits](https://www.conventionalcommits.org/) 规范：

```
<type>(<scope>): <description>

[optional body]

[optional footer]
```

### Type 类型

| Type | 说明 | 示例 |
|------|------|------|
| `feat` | 新功能 | `feat(tools): add image analysis tool` |
| `fix` | Bug 修复 | `fix(agent): fix infinite loop detection` |
| `docs` | 文档更新 | `docs: update README installation guide` |
| `style` | 代码格式（不影响功能） | `style: fix indentation in session.ts` |
| `refactor` | 重构（不新增功能也不修复 bug） | `refactor(core): extract event system` |
| `test` | 测试相关 | `test(memory): add FileMemoryStore tests` |
| `chore` | 构建/工具/配置变更 | `chore: update tsconfig.json` |
| `perf` | 性能优化 | `perf(agent): parallelize tool execution` |

### Scope 范围

可选的 scope 用于说明影响范围：

- `agent` — Agent 循环
- `cli` — 命令行界面
- `core` — 核心抽象层
- `llm` — LLM 提供商
- `memory` — 记忆系统
- `plugins` — 插件系统
- `tools` — 工具
- `server` — Web 服务器
- `config` — 配置
- `logger` — 日志

### 示例

```bash
# 新功能
git commit -m "feat(plugins): add HTTP handler authentication support"

# Bug 修复
git commit -m "fix(search): handle binary files in grep tool"

# 文档
git commit -m "docs(api): add MemoryStore interface documentation"

# 重构
git commit -m "refactor(core): decouple Session from Agent implementation"

# 带详细说明的提交
git commit -m "feat(tools): add image analysis tool

- Support jpg, png, gif, webp, bmp formats
- Convert images to base64 for multimodal LLM calls
- Add both local file and URL fetching capabilities

Closes #42"
```

---

## PR 流程

### 1. 创建分支

```bash
# 从 main 分支创建特性分支
git checkout main
git pull origin main
git checkout -b feat/your-feature-name
```

分支命名规范：
- `feat/功能名称` — 新功能
- `fix/问题描述` — Bug 修复
- `docs/文档名称` — 文档更新
- `refactor/重构内容` — 重构

### 2. 开发与提交

```bash
# 开发过程中频繁提交
git add .
git commit -m "feat(tools): implement basic structure"

# 继续开发
git add .
git commit -m "feat(tools): add error handling"

# 确保类型检查通过
npm run lint

# 确保测试通过
npm test
```

### 3. 推送并创建 PR

```bash
# 推送到远程
git push origin feat/your-feature-name
```

在 GitHub 上创建 Pull Request，填写以下内容：

**PR 标题**: 使用与 commit message 相同的格式

**PR 描述模板**:

```markdown
## 变更说明

简要描述本次变更的内容和目的。

## 变更类型

- [ ] 新功能 (feat)
- [ ] Bug 修复 (fix)
- [ ] 文档更新 (docs)
- [ ] 重构 (refactor)
- [ ] 其他: ___

## 测试

- [ ] 已添加单元测试
- [ ] 已手动测试
- [ ] 所有现有测试通过

## 检查清单

- [ ] 代码符合项目规范
- [ ] 已更新相关文档
- [ ] commit message 符合规范
- [ ] 无 TypeScript 类型错误
```

### 4. 代码审查

- 至少需要一位团队成员审查通过
- 审查者会检查：
  - 代码是否符合设计文档
  - 是否有潜在的 bug
  - 是否有安全问题
  - 测试是否充分
  - 文档是否同步更新

### 5. 合并

- 使用 "Squash and Merge" 合并到 main 分支
- 合并后删除特性分支

---

## 测试要求

### 测试框架

项目使用 [Vitest](https://vitest.dev/) 作为测试框架。

### 测试文件位置

测试文件放在 `src/__tests__/` 目录下，命名为 `*.test.ts`。

### 编写测试

```typescript
import { describe, it, expect } from "vitest";

describe("MyModule", () => {
  describe("myFunction", () => {
    it("should handle normal input", () => {
      const result = myFunction("input");
      expect(result).toBe("expected");
    });

    it("should handle empty input", () => {
      const result = myFunction("");
      expect(result).toBe("default");
    });

    it("should throw on invalid input", () => {
      expect(() => myFunction(null)).toThrow("Invalid input");
    });
  });
});
```

### 测试覆盖要求

| 模块 | 覆盖要求 |
|------|---------|
| 核心接口（Session、Agent） | 必须有测试 |
| 工具（Tool） | 每个工具至少 3 个测试用例 |
| 记忆系统 | 覆盖 CRUD 和搜索 |
| 配置系统 | 覆盖加载、验证、环境变量 |
| 错误处理 | 覆盖异常路径 |

### 测试维度

每个测试应考虑以下维度：

1. **正常路径** — 符合预期的输入和使用方式
2. **边界条件** — 空输入、超大输入、特殊字符
3. **异常情况** — 无效输入、网络错误、文件不存在
4. **权限控制** — 不同权限模式下的行为

### 运行测试

```bash
# 运行所有测试
npm test

# 运行特定测试文件
npm test -- src/__tests__/memory.test.ts

# 运行匹配名称的测试
npm test -- -t "MemoryStore"

# 生成覆盖率报告
npm test -- --coverage
```

### 测试最佳实践

- 测试应该是独立的，不依赖外部状态
- 使用 `describe` 组织相关测试
- 测试名称应该描述预期行为
- 避免测试实现细节，测试行为
- Mock 外部依赖（网络请求、文件系统）
- 每个测试只验证一个行为

---

## 问题反馈

### 提交 Issue

使用 Issue 模板提交 bug 报告或功能请求。

**Bug 报告应包含**:
- 环境信息（Node.js 版本、操作系统）
- 复现步骤
- 预期行为
- 实际行为
- 错误日志（如有）

**功能请求应包含**:
- 使用场景描述
- 预期行为
- 替代方案（如有）

### 安全问题

如果发现安全漏洞，请不要公开提交 Issue，而是通过私有渠道联系维护者。

---

## 行为准则

- 尊重所有参与者
- 接受建设性批评
- 专注于对社区最有利的事情
- 对他人表示同理心
