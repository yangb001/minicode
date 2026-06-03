import type { Message } from "../llm/types.js";

const DEFAULT_COMPRESS_THRESHOLD = 200; // ~100 turns of conversation
const DEFAULT_RECENT_COUNT = 20; // Keep last ~10 turns

/**
 * 估算文本的 Token 数量（简单启发式）
 * 粗略估算：1 token ≈ 4 字符（英文）或 2 字符（中文）
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

/**
 * 计算消息历史的总 Token 数
 */
function estimateMessagesTokens(messages: Message[]): number {
  let total = 0;
  for (const msg of messages) {
    const content = typeof msg.content === "string"
      ? msg.content
      : msg.content.filter(p => p.type === "text").map(p => p.text).join("");
    total += estimateTokens(content);
  }
  return total;
}

/**
 * Compress conversation history when message count exceeds the threshold.
 * Keeps system prompt and the most recent messages intact,
 * summarises early messages into a single context message.
 *
 * @param maxTokens - Token 数量阈值，超过时触发压缩（可选）
 */
export function compressHistory(
  messages: Message[],
  threshold: number = DEFAULT_COMPRESS_THRESHOLD,
  recentCount: number = DEFAULT_RECENT_COUNT,
  maxTokens?: number
): Message[] {
  // 如果设置了 Token 阈值，优先使用
  if (maxTokens) {
    const currentTokens = estimateMessagesTokens(messages);
    if (currentTokens <= maxTokens) {
      return messages;
    }
  }

  if (messages.length <= threshold) {
    return messages;
  }

  // Separate system messages from the rest
  const systemMessages: Message[] = [];
  const nonSystemMessages: Message[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      systemMessages.push(msg);
    } else {
      nonSystemMessages.push(msg);
    }
  }

  // Not enough non-system messages to compress
  if (nonSystemMessages.length <= recentCount) {
    return messages;
  }

  const earlyMessages = nonSystemMessages.slice(
    0,
    nonSystemMessages.length - recentCount
  );
  const recentMessages = nonSystemMessages.slice(
    nonSystemMessages.length - recentCount
  );

  // Build a summary of the early conversation.
  // Skip tool messages — their structured output should not be summarised
  // into prose as that loses important information.
  const summaryParts: string[] = [];
  let userCount = 0;
  let assistantCount = 0;

  for (const msg of earlyMessages) {
    if (msg.role === "tool") continue;

    const content =
      typeof msg.content === "string"
        ? msg.content
        : msg.content
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("");

    if (msg.role === "user") {
      userCount++;
      const preview =
        content.length > 120 ? content.slice(0, 120) + "..." : content;
      summaryParts.push(`User: ${preview}`);
    } else if (msg.role === "assistant") {
      assistantCount++;
      const preview =
        content.length > 120 ? content.slice(0, 120) + "..." : content;
      summaryParts.push(`Assistant: ${preview}`);
    }
  }

  const summary =
    `[Conversation summary: ${userCount} user messages, ` +
    `${assistantCount} assistant messages]\n\n` +
    summaryParts.join("\n");

  const summaryMessage: Message = {
    role: "user",
    content: `[Previous conversation context]\n${summary}`,
  };

  return [...systemMessages, summaryMessage, ...recentMessages];
}
