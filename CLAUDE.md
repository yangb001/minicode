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

## 探索者团队 (Agent Team)

本项目配置了 4 人 Agent 协作团队，定义在 `.claude/agents/` 目录下：

| Agent 文件 | 角色 | 职责 |
|-----------|------|------|
| `designer.md` | 设计师 | 需求分析、架构设计、接口定义 |
| `developer-a.md` | 开发者A | 核心功能实现 |
| `developer-b.md` | 开发者B | 辅助功能实现 |
| `tester.md` | 测试员 | 代码审查、测试验证 |
| `explorers.md` | 团队编排 | 定义 4 阶段工作流程 |

### 使用团队

```
# 完整流程
> 使用探索者团队实现：[任务]

# 单独调用
> 让设计师分析：[需求]
> 让开发者A实现：[功能]
> 让测试员测试：[目标]
```

### 工作流程

需求阶段(设计师) → 开发阶段(开发者A/B) → 测试阶段(测试员) → 反馈阶段(设计师验收)
