# MiniCode 项目指南

## 项目概述

MiniCode 是一个 AI 编程助手 Agent，使用 TypeScript 编写，Node.js 18+ 运行时，零运行时依赖。

## 技术栈

- TypeScript (strict mode, ES2022, ESM)
- 构建工具：tsup
- 测试框架：Vitest
- 入口：`src/cli/index.ts` → 构建输出 `dist/index.js`

## 常用命令

```bash
npm run build          # 构建项目
npx vitest run         # 运行测试
npx vitest run --watch # 监听模式
npm run dev            # 开发模式（监听 + 自动重启）
```

## 项目结构

```
src/
├── agent/        # Agent 循环、上下文管理、Prompt 构建
├── cli/          # CLI 入口、斜杠命令
├── core/         # Session、EventEmitter、Bootstrap、工具工厂
├── llm/          # LLM 抽象层 + OpenAI 实现
├── memory/       # 长期记忆系统
├── plugins/      # 插件系统
├── server/       # Web UI 服务器
├── tools/        # 内置工具（文件、shell、搜索、web、图片）
├── utils/        # 配置、日志
└── __tests__/    # 测试文件
```

## 编码规范

- TypeScript strict 模式，禁止 any 滥用
- ESM 模块系统，使用 `node:` 前缀导入内置模块
- 函数命名 camelCase，类命名 PascalCase，常量 UPPER_SNAKE_CASE
- 错误处理：使用自定义 Error 类，不吞异常
- 注释：中文注释，复杂逻辑必须有注释
- 提交规范：Conventional Commits（feat/fix/refactor/docs/test）

## CLI 界面

### 符号系统

- `❯` — 用户输入提示符
- `✦` — AI 回复前缀（cyan）
- `⚙` — 工具调用（yellow）
- `✓` — 成功结果（green）
- `✗` — 错误结果（red）
- `↳` — 轮次统计（dim）

### 详细模式

- `/detail` — 切换 API 请求/响应详情
- `/detail sse` — 切换 SSE 流原始数据

## 工具调用防护（5 层纵深防御）

| 层 | 机制 | 位置 |
|----|------|------|
| 1 | System Prompt 引导 + 日期注入 | `prompt-builder.ts` |
| 2 | parseArgs 无效 JSON 抛错 | `registry.ts` |
| 3 | 必填参数验证 | `registry.ts` |
| 4 | 参数类型验证 | `registry.ts` |
| 5 | 循环检测（2 轮签名 + 3 轮错误） | `loop.ts` |

## 探索者团队 (Agent Team)

配置在 `.claude/agents/` 目录下：

| Agent | 角色 | 职责 |
|-------|------|------|
| `designer.md` | 设计师 | 需求分析、架构设计、接口定义 |
| `developer-a.md` | 开发者A | 核心功能实现 |
| `developer-b.md` | 开发者B | 辅助功能实现 |
| `tester.md` | 测试员 | 代码审查、测试验证 |
| `tester-b.md` | 测试员B | 对抗性测试、边界攻击 |
| `explorers.md` | 团队编排 | 4 阶段协作流程 |

### 工作流程

```
Step 1: 设计师 → 设计文档
Step 2: 开发者A/B 并行实现 → 互相 review
Step 3: 测试员A/B 交叉验证
Step 4: 设计师验收
```

### 使用方式

```
> 使用探索者团队实现：[任务]
> 让设计师分析：[需求]
> 让测试员测试：[目标]
```
