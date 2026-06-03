# MiniCode API 文档

> 本文档描述 MiniCode 的核心接口，适用于二次开发和插件开发。

---

## 目录

- [Session 类](#session-类)
- [EventEmitter 类](#eventemitter-类)
- [Tool 接口](#tool-接口)
- [MemoryStore 接口](#memorystore-接口)
- [SearchProvider 接口](#searchprovider-接口)
- [LLMProvider 接口](#llmprovider-接口)
- [类型定义](#类型定义)

---

## Session 类

`Session` 是 UI 层（CLI、Web、VS Code）与 Agent 交互的统一入口。它封装了 Agent 的完整生命周期，提供消息发送、事件订阅、对话管理等能力。

**源码位置**: `src/core/session.ts`

### 构造函数

```typescript
constructor(
  config: SessionConfig,
  events?: SessionEvents,
  cwd?: string
)
```

**参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `config` | `SessionConfig` | 是 | 会话配置 |
| `events` | `SessionEvents` | 否 | 事件回调 |
| `cwd` | `string` | 否 | 工作目录，默认 `process.cwd()` |

### SessionConfig

```typescript
interface SessionConfig {
  provider: LLMProvider;        // LLM 提供商实例
  toolRegistry: ToolRegistry;   // 工具注册中心
  systemPrompt: string;         // 系统提示词
  maxToolRounds?: number;       // 最大工具调用轮数（默认 20）
  compressThreshold?: number;   // 历史压缩阈值（默认 200 条消息）
}
```

### SessionEvents

```typescript
interface SessionEvents {
  onText?: (text: string) => void;
  onToolCallStart?: (toolCall: ToolCall) => void;
  onToolResult?: (name: string, result: string, isError: boolean) => void;
  onConfirm?: (message: string) => Promise<boolean>;
}
```

| 回调 | 说明 |
|------|------|
| `onText` | 流式文本增量回调 |
| `onToolCallStart` | 工具调用开始时触发 |
| `onToolResult` | 工具执行完成时触发 |
| `onConfirm` | 需要用户确认时触发（返回 `true` 允许，`false` 拒绝） |

### 方法

#### send(input: string): Promise\<string\>

发送用户消息并获取 AI 响应。

```typescript
const response = await session.send("帮我读取 package.json 的内容");
console.log(response);
```

**参数**: `input` — 用户输入的自然语言文本
**返回**: AI 的文本响应
**异常**: 网络错误、API 错败等会抛出异常

#### getEventStream(): AsyncIterable\<AgentEvent\>

获取事件流，支持 `for await...of` 遍历。

```typescript
const stream = session.getEventStream();
for await (const event of stream) {
  switch (event.type) {
    case "text_delta":
      process.stdout.write(event.text);
      break;
    case "tool_call_start":
      console.log(`调用工具: ${event.toolCall.name}`);
      break;
  }
}
```

#### getEventEmitter(): EventEmitter\<AgentEvent\>

获取事件发射器，用于自定义订阅。

```typescript
const emitter = session.getEventEmitter();
const unsubscribe = emitter.on((event) => {
  console.log(event);
});
// 取消订阅
unsubscribe();
```

#### getHistory(): Message[]

获取对话历史。

```typescript
const history = session.getHistory();
console.log(`共 ${history.length} 条消息`);
```

#### getStats(): AgentStats

获取对话统计信息。

```typescript
const stats = session.getStats();
console.log(`轮次: ${stats.turnCount}, Token: ${stats.totalTokens}`);
```

#### clearHistory(): void

清空对话历史。

#### getAgent(): Agent

获取内部 Agent 实例，供需要直接操作 Agent 的场景使用。

---

## EventEmitter 类

泛型事件发射器，用于组件间的事件通信。

**源码位置**: `src/core/events.ts`

### 类型参数

`EventEmitter<T>` — `T` 为事件类型

### 方法

#### on(handler: (event: T) => void): () => void

订阅事件，返回取消订阅函数。

```typescript
const emitter = new EventEmitter<AgentEvent>();
const unsubscribe = emitter.on((event) => {
  console.log(event.type);
});
// 取消订阅
unsubscribe();
```

#### emit(event: T): void

发射事件，通知所有订阅者。

```typescript
emitter.emit({ type: "text_delta", text: "Hello" });
```

#### get size(): number

获取当前订阅者数量。

#### clear(): void

清除所有订阅。

### AgentEvent 类型

```typescript
type AgentEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; toolCall: ToolCall }
  | { type: "tool_result"; name: string; result: string; isError: boolean }
  | { type: "turn_start"; turnCount: number }
  | { type: "turn_end"; stats: AgentStats }
  | { type: "error"; message: string }
  | { type: "done" };
```

| 事件类型 | 说明 | 附加字段 |
|---------|------|---------|
| `text_delta` | 流式文本增量 | `text` |
| `tool_call_start` | 工具调用开始 | `toolCall` |
| `tool_result` | 工具执行结果 | `name`, `result`, `isError` |
| `turn_start` | 对话轮次开始 | `turnCount` |
| `turn_end` | 对话轮次结束 | `stats` |
| `error` | 错误 | `message` |
| `done` | 完成 | - |

### createAsyncIterable

将 EventEmitter 包装为 AsyncIterable。

```typescript
function createAsyncIterable<T>(
  emitter: EventEmitter<T>,
  predicate?: (event: T) => boolean
): AsyncIterable<T>
```

**参数**:
- `emitter` — 事件发射器
- `predicate` — 可选的过滤函数

**返回**: 可用 `for await...of` 遍历的异步可迭代对象

---

## Tool 接口

工具是 Agent 执行具体操作的能力单元。

**源码位置**: `src/tools/registry.ts`

### Tool 接口定义

```typescript
interface Tool {
  definition: ToolDefinition;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
  requiresConfirmation?: boolean;
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `definition` | `ToolDefinition` | 工具定义（名称、描述、参数 schema） |
| `execute` | 函数 | 执行逻辑，返回结果字符串 |
| `requiresConfirmation` | `boolean` | 是否需要用户确认（默认 `false`） |

### ToolDefinition

```typescript
interface ToolDefinition {
  name: string;                          // 工具名称（唯一标识）
  description: string;                   // 工具描述（供 LLM 理解）
  parameters: Record<string, unknown>;   // JSON Schema 格式的参数定义
}
```

### ToolContext

```typescript
interface ToolContext {
  cwd: string;                                  // 当前工作目录
  confirm: (message: string) => Promise<boolean>; // 确认回调
  permissionMode?: PermissionMode;              // 权限模式
  maxResultLength?: number;                     // 结果最大长度
}
```

**PermissionMode**:
- `"auto"` — 所有工具自动执行，不弹出确认
- `"confirm"` — 需要确认的工具弹出确认（默认）
- `"restricted"` — 只允许只读工具

### ToolResult

```typescript
interface ToolResult {
  toolCallId: string;
  name: string;
  content: string;
  isError?: boolean;
}
```

### ToolRegistry 类

工具注册中心，管理所有工具的注册、查找和执行。

```typescript
class ToolRegistry {
  register(tool: Tool): void;
  get(name: string): Tool | undefined;
  getDefinitions(): ToolDefinition[];
  execute(name: string, argsJson: string, ctx: ToolContext): Promise<ToolResult>;
}
```

#### register(tool: Tool): void

注册一个工具。

```typescript
const registry = new ToolRegistry();
registry.register({
  definition: {
    name: "my_tool",
    description: "自定义工具",
    parameters: { type: "object", properties: {} },
  },
  async execute(args, ctx) {
    return "执行结果";
  },
});
```

#### execute(name, argsJson, ctx): Promise\<ToolResult\>

执行指定工具。内部处理权限检查、确认逻辑和结果截断。

### 创建自定义工具示例

```typescript
import type { Tool } from "./tools/registry.js";

function createMyTool(): Tool {
  return {
    definition: {
      name: "count_lines",
      description: "Count the number of lines in a file",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "File path",
          },
        },
        required: ["path"],
      },
    },
    requiresConfirmation: false,
    async execute(args, ctx) {
      const path = args.path as string;
      // 工具逻辑...
      return `File has N lines`;
    },
  };
}
```

---

## MemoryStore 接口

长期记忆存储抽象，用于跨会话保存和检索信息。

**源码位置**: `src/memory/store.ts`

### 接口定义

```typescript
interface MemoryStore {
  get(key: string): Promise<MemoryEntry | null>;
  set(key: string, value: string, category: MemoryCategory, tags?: string[]): Promise<void>;
  delete(key: string): Promise<void>;
  list(category?: MemoryCategory): Promise<MemoryEntry[]>;
  search(query: string): Promise<MemoryEntry[]>;
  clear(): Promise<void>;
}
```

### MemoryEntry

```typescript
interface MemoryEntry {
  id: string;            // 唯一标识（UUID）
  category: MemoryCategory;
  key: string;           // 记忆键名
  value: string;         // 记忆内容
  createdAt: string;     // 创建时间（ISO 8601）
  updatedAt: string;     // 更新时间（ISO 8601）
  tags: string[];        // 标签列表
}
```

### MemoryCategory

```typescript
type MemoryCategory = "preference" | "project" | "summary";
```

| 类别 | 说明 | 示例 |
|------|------|------|
| `preference` | 用户偏好 | "使用中文回复"、"偏好 tab 缩进" |
| `project` | 项目知识 | "使用 Express 框架"、"数据库是 PostgreSQL" |
| `summary` | 对话摘要 | "上次讨论了登录功能的实现" |

### 方法说明

#### get(key): Promise\<MemoryEntry | null\>

根据键名获取记忆条目。

#### set(key, value, category, tags?): Promise\<void\>

保存或更新记忆条目。如果键名已存在则更新，否则创建新条目。

```typescript
await store.set("user-lang", "TypeScript", "preference", ["coding"]);
```

#### delete(key): Promise\<void\>

删除指定记忆条目。

#### list(category?): Promise\<MemoryEntry[]\>

列出所有记忆条目，可按类别过滤。

```typescript
const all = await store.list();
const prefs = await store.list("preference");
```

#### search(query): Promise\<MemoryEntry[]\>

搜索记忆条目，匹配键名、内容和标签。

```typescript
const results = await store.search("TypeScript");
```

#### clear(): Promise\<void\>

清空所有记忆。

### FileMemoryStore 实现

内置的基于 JSON 文件的记忆存储实现。

**源码位置**: `src/memory/file-store.ts`

```typescript
import { FileMemoryStore } from "./memory/file-store.js";

const store = new FileMemoryStore("~/.minicode/memory.json");
await store.set("key", "value", "preference");
```

---

## SearchProvider 接口

网页搜索后端抽象。

**源码位置**: `src/tools/web-search.ts`

### 接口定义

```typescript
interface SearchProvider {
  name: string;
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
}
```

### SearchResult

```typescript
interface SearchResult {
  title: string;    // 搜索结果标题
  url: string;      // 结果 URL
  snippet: string;  // 摘要文本
}
```

### SearchOptions

```typescript
interface SearchOptions {
  maxResults?: number;  // 最大结果数（默认 5）
  language?: string;    // 语言偏好
}
```

### TavilySearchProvider

内置的 Tavily 搜索提供商实现。

```typescript
import { TavilySearchProvider } from "./tools/web-search.js";

const provider = new TavilySearchProvider("tvly-xxx");
const results = await provider.search("TypeScript best practices", {
  maxResults: 5,
});
```

### 创建自定义搜索提供商

```typescript
import type { SearchProvider, SearchResult, SearchOptions } from "./tools/web-search.js";

class MySearchProvider implements SearchProvider {
  readonly name = "my-search";

  async search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
    // 实现搜索逻辑
    return [
      { title: "Result 1", url: "https://example.com", snippet: "..." },
    ];
  }
}
```

---

## LLMProvider 接口

LLM 提供商抽象，用于对接不同的大语言模型服务。

**源码位置**: `src/llm/provider.ts`

### 接口定义

```typescript
interface LLMProvider {
  readonly name: string;

  chat(
    messages: Message[],
    tools?: ToolDefinition[],
    options?: LLMOptions
  ): Promise<LLMResponse>;

  stream(
    messages: Message[],
    tools?: ToolDefinition[],
    options?: LLMOptions
  ): AsyncIterable<StreamChunk>;

  listModels?(): Promise<string[]>;
}
```

### 方法

#### chat(messages, tools?, options?): Promise\<LLMResponse\>

非流式对话请求。

```typescript
const response = await provider.chat(
  [{ role: "user", content: "Hello" }],
  undefined,
  { model: "gpt-4o" }
);
console.log(response.content);
```

#### stream(messages, tools?, options?): AsyncIterable\<StreamChunk\>

流式对话请求。

```typescript
for await (const chunk of provider.stream(messages, tools)) {
  if (chunk.type === "text_delta") {
    process.stdout.write(chunk.text);
  }
}
```

### LLMOptions

```typescript
interface LLMOptions {
  model?: string;        // 模型名称
  temperature?: number;  // 温度参数
  maxTokens?: number;    // 最大 token 数
  systemPrompt?: string; // 系统提示词
}
```

### LLMResponse

```typescript
interface LLMResponse {
  content: string;                    // 文本内容
  toolCalls: ToolCall[];              // 工具调用列表
  finishReason: "stop" | "tool_calls" | "length" | null;
  usage?: UsageInfo;                  // token 用量
}
```

### StreamChunk

```typescript
type StreamChunk =
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; toolCall: ToolCall }
  | { type: "tool_call_delta"; toolCallId: string; argumentsDelta: string }
  | { type: "done"; response: LLMResponse };
```

---

## 类型定义

### Message

```typescript
interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
}
```

### ToolCall

```typescript
interface ToolCall {
  id: string;          // 调用 ID
  name: string;        // 工具名称
  arguments: string;   // JSON 格式的参数
}
```

### ContentPart

```typescript
interface ContentPart {
  type: "text" | "image_url";
  text?: string;
  image_url?: { url: string; detail?: "low" | "high" | "auto" };
}
```

### AgentStats

```typescript
interface AgentStats {
  turnCount: number;              // 对话轮次
  toolCallCount: number;          // 工具调用次数
  totalPromptTokens: number;      // 输入 token 总数
  totalCompletionTokens: number;  // 输出 token 总数
  totalTokens: number;            // token 总数
  totalDurationMs: number;        // 总耗时（毫秒）
}
```

### UsageInfo

```typescript
interface UsageInfo {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}
```
