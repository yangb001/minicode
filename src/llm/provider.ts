import type {
  LLMOptions,
  LLMResponse,
  Message,
  StreamChunk,
  ToolDefinition,
} from "./types.js";

export interface LLMProvider {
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
