# MiniCode

> 基于大语言模型的 AI 编程助手，支持自然语言驱动的代码读写、编辑、搜索和 Shell 命令执行。

## 功能特性

- **自然语言交互** — 通过对话完成文件读写、代码编辑、Shell 命令执行等软件工程任务
- **多模型支持** — 兼容 OpenAI、DeepSeek、Claude、Ollama 等 OpenAI 兼容 API
- **内置工具集** — 文件读写、内容搜索（grep/glob）、Shell 执行、网页抓取、图片分析
- **长期记忆** — 跨会话保存用户偏好和项目知识
- **插件系统** — 通过 JSON 清单扩展自定义工具（HTTP / Script 两种处理器）
- **权限控制** — auto / confirm / restricted 三种权限模式
- **日志系统** — 完整的 API 请求/响应、工具调用、对话轮次日志记录
- **项目上下文** — 自动扫描项目结构，加载 AGENT.md / CLAUDE.md 指令文件
- **Web UI** — 内置 HTTP 服务器，支持浏览器端对话（SSE 流式传输）
- **对话管理** — 历史查看、统计信息、会话保存、上下文压缩

## 安装方法

### 环境要求

- Node.js >= 18.0.0
- npm 或 pnpm

### 从源码安装

```bash
git clone <your-repo-url> minicode
cd minicode
npm install
npm run build
```

### 全局安装（可选）

```bash
npm link
# 之后可在任意目录使用 minicode 命令
```

### 验证安装

```bash
node dist/index.js --version
# 输出: minicode v0.2.0
```

## 快速开始

### 1. 配置 API Key

```bash
node dist/index.js config set apiKey sk-your-api-key-here
```

### 2. 启动对话

```bash
node dist/index.js
```

启动后即可开始对话：

```
  ┌─────────────────────────────────────────┐
  │  MiniCode v0.2.0                        │
  │  Model: gpt-4o                          │
  │  Type /help for commands                │
  └─────────────────────────────────────────┘

❯ 帮我列出当前目录下的所有文件

✦ src/
  agent/
  cli/
  ...

❯ 运行 npm test

  ⚙ shell(command=npm test)
  ✓ Test Files  10 passed
  ↳ 1 tools · 3.2s · 1,234 tokens
```

### 3. 启动 Web UI

```bash
node dist/index.js web 3000
# 浏览器访问 http://localhost:3000
```

## 配置说明

### 配置文件

配置文件位于 `~/.minicode/config.json`：

```json
{
  "apiKey": "sk-your-api-key-here",
  "baseUrl": "https://api.openai.com/v1",
  "defaultModel": "gpt-4o",
  "maxToolRounds": 20,
  "permissionMode": "confirm",
  "searchProvider": "none",
  "memoryEnabled": true,
  "pluginsEnabled": true
}
```

### 完整配置项

| 配置项 | 类型 | 说明 | 默认值 |
|--------|------|------|--------|
| `apiKey` | string | 模型 API 密钥 | （必填） |
| `baseUrl` | string | API 基础地址 | `https://api.openai.com/v1` |
| `defaultModel` | string | 默认模型名称 | `gpt-4o` |
| `maxToolRounds` | number | 最大工具调用轮数 | `20` |
| `permissionMode` | string | 权限模式：`auto` / `confirm` / `restricted` | `confirm` |
| `searchProvider` | string | 搜索提供商：`tavily` / `none` | `none` |
| `searchApiKey` | string | 搜索 API Key | - |
| `memoryEnabled` | boolean | 是否启用长期记忆 | `true` |
| `memoryPath` | string | 记忆文件路径 | `~/.minicode/memory.json` |
| `pluginsEnabled` | boolean | 是否启用插件系统 | `true` |
| `pluginsDir` | string | 插件目录路径 | `~/.minicode/plugins` |

### 环境变量

所有配置项均可通过环境变量覆盖（优先级最高）：

| 环境变量 | 对应配置项 |
|---------|-----------|
| `MINICODE_API_KEY` | `apiKey` |
| `MINICODE_BASE_URL` | `baseUrl` |
| `MINICODE_MODEL` | `defaultModel` |
| `MINICODE_SEARCH_API_KEY` | `searchApiKey` |

```bash
# 示例：临时使用 DeepSeek
MINICODE_API_KEY=sk-xxx MINICODE_BASE_URL=https://api.deepseek.com MINICODE_MODEL=deepseek-chat node dist/index.js
```

### 各平台配置示例

**OpenAI**
```bash
node dist/index.js config set apiKey sk-xxx
node dist/index.js config set baseUrl https://api.openai.com/v1
node dist/index.js config set defaultModel gpt-4o
```

**DeepSeek**
```bash
node dist/index.js config set apiKey sk-xxx
node dist/index.js config set baseUrl https://api.deepseek.com
node dist/index.js config set defaultModel deepseek-chat
```

**本地 Ollama**
```bash
node dist/index.js config set apiKey ollama
node dist/index.js config set baseUrl http://localhost:11434/v1
node dist/index.js config set defaultModel qwen2.5-coder
```

### 配置优先级

1. 环境变量（`MINICODE_*`）— 最高优先级
2. `~/.minicode/config.json` 用户级配置
3. 项目级 `AGENT.md` 指令文件
4. 代码内默认值 — 最低优先级

## 命令列表

### 命令行参数

| 参数 | 说明 |
|------|------|
| `--help`, `-h` | 显示帮助信息 |
| `--version`, `-v` | 显示版本号 |
| `--verbose` | 详细模式（DEBUG 日志级别） |
| `config set <key> <value>` | 设置配置项 |
| `config get <key>` | 获取配置项 |
| `config list` | 列出所有配置 |
| `config path` | 显示配置文件路径 |
| `web [port]` | 启动 Web UI 服务器（默认端口 3000） |

### Slash 命令

在对话模式中输入以 `/` 开头的命令：

| 命令 | 说明 |
|------|------|
| `/help` | 显示帮助信息 |
| `/detail` | 切换详细模式（显示 API 请求/响应信息） |
| `/detail sse` | 切换 SSE 流详情模式（显示原始 SSE 数据） |
| `/clear` | 清空对话历史 |
| `/model [name]` | 查看或切换模型 |
| `/config list\|get\|set\|path` | 配置管理 |
| `/stats` | 显示对话统计（轮次、token 用量、耗时） |
| `/history` | 显示对话历史（按轮次分组） |
| `/save [file]` | 保存对话到 JSON 文件 |
| `/logs dir\|list\|tail\|clear` | 日志管理 |
| `/doctor` | 系统诊断 |
| `/test [cmd]` | 运行项目测试 |
| `/commit` | 生成 commit message 并提交 |
| `/review` | 审查未提交的代码变更 |
| `/explain [file]` | 解释代码 |
| `/memory list\|clear` | 管理长期记忆 |
| `/quit` | 退出程序 |

### 内置工具

| 工具 | 权限 | 说明 |
|------|------|------|
| `read_file` | 自动 | 读取文件内容（最大 1MB） |
| `write_file` | 需确认 | 创建或覆盖文件 |
| `edit_file` | 需确认 | 精确替换文件中的文本 |
| `list_files` | 自动 | 列出目录结构（树形格式） |
| `shell` | 需确认 | 执行 Shell 命令 |
| `grep` | 自动 | 搜索文件内容（支持正则） |
| `glob` | 自动 | 按模式匹配文件路径 |
| `search_web` | 自动 | 网页搜索（需配置 searchProvider） |
| `fetch_webpage` | 自动 | 抓取网页文本内容 |
| `read_image` | 自动 | 读取本地图片转 base64 |
| `fetch_image` | 自动 | 从 URL 获取图片转 base64 |
| `remember` | 自动 | 保存信息到长期记忆 |
| `recall` | 自动 | 从长期记忆检索信息 |

## 插件开发

MiniCode 支持通过 JSON 清单文件扩展自定义工具。插件文件放在 `~/.minicode/plugins/` 目录下。

### 插件清单格式

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "自定义插件示例",
  "tools": [
    {
      "name": "my_tool",
      "description": "工具描述",
      "parameters": {
        "type": "object",
        "properties": {
          "input": { "type": "string", "description": "输入参数" }
        },
        "required": ["input"]
      },
      "handler": {
        "type": "script",
        "command": "node /path/to/script.js"
      }
    }
  ]
}
```

### Handler 类型

**HTTP Handler** — 转发请求发送到 HTTP 端点：

```json
{
  "type": "http",
  "url": "https://api.example.com/tool",
  "method": "POST",
  "headers": { "Authorization": "$MY_API_KEY" }
}
```

**Script Handler** — 执行本地脚本：
```json
{
  "type": "script",
  "command": "python3 /path/to/script.py",
  "timeout": 30000
}
```

详细文档见 [插件开发指南](doc/插件开发指南.md)。

## CLI 界面说明

### 界面符号

| 符号 | 含义 | 颜色 |
|------|------|------|
| `❯` | 用户输入提示符 | 默认 |
| `✦` | AI 回复前缀 | 青色 |
| `⚙` | 工具调用开始 | 黄色 |
| `✓` | 工具执行成功 | 绿色 |
| `✗` | 工具执行失败 | 红色 |
| `↳` | 轮次统计行 | 灰色 |

### 详细模式

使用 `/detail` 命令切换详细模式，显示 API 请求/响应的详细信息：

```
❯ /detail
Detail mode: ON

❯ 今天几号

  ┌─ API Request ─────────────────────
  │ Messages: 6 | Tools: 12
  └────────────────────────────────────
  ┌─ API Response ────────────────────
  │ Tokens: 1,234 prompt + 56 completion = 1,290 total
  │ Duration: 2.3s
  │ Finish: stop
  └────────────────────────────────────
✦ 今天是2026年6月8日。
```

使用 `/detail sse` 可进一步查看 SSE 流的原始数据。

## 探索者团队 (Agent Team)

项目内置了 4 人 AI 协作团队，定义在 `.claude/agents/` 目录下：

| Agent | 角色 | 职责 |
|-------|------|------|
| `designer` | 设计师 | 需求分析、架构设计、接口定义 |
| `developer-a` | 开发者A | 核心功能实现 |
| `developer-b` | 开发者B | 辅助功能实现 |
| `tester` | 测试员 | 代码审查、测试验证 |
| `tester-b` | 测试员B | 对抗性测试、边界攻击 |
| `explorers` | 团队编排 | 定义协作流程 |

### 使用方式

```
# 完整团队流程
> 使用探索者团队实现：[任务]

# 单独调用
> 让设计师分析：[需求]
> 让测试员测试：[目标]
```

### 工作流程

```
需求阶段(设计师) → 开发阶段(开发者A/B) → 测试阶段(测试员A/B) → 反馈阶段(设计师验收)
```

## 文档

- [使用手册](doc/使用手册.md) — 完整的使用说明
- [API 文档](doc/API.md) — 核心接口文档
- [架构文档](doc/架构文档.md) — 系统架构说明
- [插件开发指南](doc/插件开发指南.md) — 插件开发详细指南
- [贡献指南](CONTRIBUTING.md) — 如何参与贡献

## 开发

```bash
# 开发模式（自动重新构建）
npm run dev

# 构建
npm run build

# 类型检查
npm run lint

# 运行测试
npm test
```

## 目录结构

```
minicode/
├── src/
│   ├── agent/           # Agent 循环与上下文管理
│   │   ├── loop.ts      # 核心 Agent 循环（工具调用编排）
│   │   ├── context.ts   # 对话历史压缩
│   │   └── prompt-builder.ts  # 系统提示词构建
│   ├── cli/             # 命令行界面
│   │   ├── index.ts     # CLI 入口与 REPL
│   │   └── commands.ts  # Slash 命令注册
│   ├── core/            # 核心抽象层
│   │   ├── session.ts   # Session 类（UI 层统一入口）
│   │   ├── events.ts    # EventEmitter 与事件类型
│   │   ├── bootstrap.ts # 应用引导启动
│   │   └── tool-factory.ts  # 工具注册中心工厂
│   ├── llm/             # LLM 提供商抽象
│   │   ├── provider.ts  # LLMProvider 接口
│   │   ├── types.ts     # 消息/工具/响应类型定义
│   │   └── openai.ts    # OpenAI 兼容 API 实现
│   ├── memory/          # 长期记忆系统
│   │   ├── store.ts     # MemoryStore 接口
│   │   ├── file-store.ts # 基于 JSON 文件的实现
│   │   └── tools.ts     # remember/recall 工具
│   ├── plugins/         # 插件系统
│   │   ├── types.ts     # 插件清单与处理器类型
│   │   ├── loader.ts    # 插件加载与验证
│   │   ├── handlers.ts  # HTTP/Script 处理器执行
│   │   └── tools.ts     # 插件工具适配器
│   ├── server/          # Web UI 服务器
│   │   └── index.ts     # HTTP 服务器（SSE 流式传输）
│   ├── tools/           # 内置工具
│   │   ├── registry.ts  # ToolRegistry 与权限控制
│   │   ├── filesystem.ts # 文件读写工具
│   │   ├── shell.ts     # Shell 命令工具
│   │   ├── search.ts    # grep/glob 搜索工具
│   │   ├── web-search.ts # 网页搜索工具
│   │   ├── web-fetch.ts # 网页抓取工具
│   │   └── image.ts     # 图片读取工具
│   ├── utils/           # 工具函数
│   │   ├── config.ts    # 配置加载与管理
│   │   └── logger.ts    # 日志系统
│   └── __tests__/       # 单元测试
├── doc/                 # 项目文档
├── teams/               # 团队协作配置
├── package.json
├── tsconfig.json
└── tsup.config.ts
```

## 许可证

[MIT](LICENSE)
