/**
 * The conversation as the Messages API wants it, without any networking: reading the event stream into a message,
 * preparing a finished message for the history, and shortening a long history.
 *
 * The API ties a model's thinking blocks to the exact conversation that produced them, so the history is append-only:
 * nothing here edits a past message except {@link trimHistory} and {@link withoutThinking}, which remove *all* the
 * thinking blocks when they do.
 */

export interface TextBlock {
  type: "text";
  text: string;
}
export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}
export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}
/** Any block, known or not: unknown ones are carried back untouched. */
export type ContentBlock = { type: string; [field: string]: unknown };

export interface WireMessage {
  role: "user" | "assistant";
  content: ContentBlock[];
}

export interface AssistantMessage {
  content: ContentBlock[];
  stopReason: string | null;
  /** The refusal's own explanation, when the API gives one. */
  stopExplanation: string | null;
  /** True once the stream said it was finished; false means the connection dropped. */
  complete: boolean;
}

/** An `error` event in the middle of a stream. */
export class StreamError extends Error {
  constructor(
    readonly errorType: string,
    message: string,
  ) {
    super(message);
  }
}

/** Splits a server-sent event stream into the JSON objects it carries; feed it text as it arrives. */
export class SseReader {
  private buffer = "";

  feed(chunk: string): unknown[] {
    this.buffer += chunk;
    const out: unknown[] = [];
    // An event ends at a blank line.
    for (;;) {
      const end = /\r?\n\r?\n/.exec(this.buffer);
      if (!end) return out;
      const event = this.buffer.slice(0, end.index);
      this.buffer = this.buffer.slice(end.index + end[0].length);
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data) continue;
      try {
        out.push(JSON.parse(data));
      } catch {
        throw new StreamError("invalid_event", "the reply could not be read");
      }
    }
  }
}

/** The key under which a tool input that was not valid JSON is kept, so the turn can still be sent back. */
export const INVALID_JSON = "INVALID_JSON";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Builds one assistant message from its stream events. Event and delta types it does not know are ignored. */
export class MessageReader {
  private readonly blocks: ContentBlock[] = [];
  private readonly json = new Map<number, string>();
  private stopReason: string | null = null;
  private stopExplanation: string | null = null;
  private complete = false;

  /** Takes one event and returns the text to show for it, if any. */
  push(event: unknown): string {
    if (!isObject(event)) return "";
    const index = typeof event.index === "number" ? event.index : -1;
    switch (event.type) {
      case "content_block_start":
        if (isObject(event.content_block) && typeof event.content_block.type === "string" && index === this.blocks.length) {
          this.blocks.push({ ...event.content_block } as ContentBlock);
          return typeof event.content_block.text === "string" ? event.content_block.text : "";
        }
        return "";
      case "content_block_delta": {
        const block = this.blocks[index];
        const delta = event.delta;
        if (!block || !isObject(delta)) return "";
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          block.text = `${(block.text as string | undefined) ?? ""}${delta.text}`;
          return delta.text;
        }
        if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") this.json.set(index, (this.json.get(index) ?? "") + delta.partial_json);
        if (delta.type === "thinking_delta" && typeof delta.thinking === "string") block.thinking = `${(block.thinking as string | undefined) ?? ""}${delta.thinking}`;
        if (delta.type === "signature_delta" && typeof delta.signature === "string") block.signature = delta.signature;
        return "";
      }
      case "content_block_stop": {
        const block = this.blocks[index];
        const raw = this.json.get(index);
        if (block?.type === "tool_use" && raw) block.input = parseInput(raw);
        return "";
      }
      case "message_delta":
        if (isObject(event.delta)) {
          if (typeof event.delta.stop_reason === "string") this.stopReason = event.delta.stop_reason;
          const details = event.delta.stop_details;
          if (isObject(details) && typeof details.explanation === "string") this.stopExplanation = details.explanation;
        }
        return "";
      case "message_stop":
        this.complete = true;
        return "";
      case "error": {
        const e = isObject(event.error) ? event.error : {};
        throw new StreamError(String(e.type ?? "api_error"), String(e.message ?? ""));
      }
      default:
        return "";
    }
  }

  message(): AssistantMessage {
    return { content: this.blocks, stopReason: this.stopReason, stopExplanation: this.stopExplanation, complete: this.complete };
  }
}

function parseInput(raw: string): unknown {
  try {
    const v: unknown = JSON.parse(raw);
    if (isObject(v)) return v;
  } catch {
    // Reported to the model as a tool error by whoever runs the call.
  }
  return { [INVALID_JSON]: raw };
}

/**
 * A finished reply as it goes into the history. When a fallback model took over, what the first model had started
 * (thinking, tool calls) before the last hand-over must not be sent back, and those tool calls must not be run.
 */
export function forHistory(content: readonly ContentBlock[]): ContentBlock[] {
  const last = content.map((b) => b.type).lastIndexOf("fallback");
  return content.filter((b, i) => i > last || !["tool_use", "thinking", "redacted_thinking"].includes(b.type));
}

export const toolCalls = (content: readonly ContentBlock[]): ToolUseBlock[] => content.filter((b) => b.type === "tool_use") as unknown as ToolUseBlock[];

export const replyText = (content: readonly ContentBlock[]): string =>
  content
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("");

/** Whether the history holds a hand-over marker, which the API only accepts with the fallback header. */
export const hasFallback = (messages: readonly WireMessage[]): boolean => messages.some((m) => m.content.some((b) => b.type === "fallback"));

/** The history without anything tied to the account or conversation that produced it. */
export function withoutThinking(messages: readonly WireMessage[]): WireMessage[] {
  return messages.map((m) => {
    if (m.role === "user") return m;
    const content = m.content.filter((b) => !["thinking", "redacted_thinking", "fallback"].includes(b.type));
    return { ...m, content: content.length ? content : [{ type: "text", text: "(no reply)" }] };
  });
}

/** A message the person typed, as opposed to one that carries tool results. */
const startsTurn = (m: WireMessage): boolean => m.role === "user" && !m.content.some((b) => b.type === "tool_result");

/** Longer than this (in characters of JSON) and the oldest turns go. */
export const MAX_HISTORY_CHARS = 400_000;

/**
 * Drops whole turns from the front once the history is over `limit`, down to half of it - in one large step, so it
 * happens rarely and the prompt cache is not lost on every message. Call it between turns only. A history that is
 * already short enough comes back unchanged (the same array).
 */
export function trimHistory(messages: readonly WireMessage[], limit = MAX_HISTORY_CHARS): readonly WireMessage[] {
  const sizes = messages.map((m) => JSON.stringify(m).length);
  let total = sizes.reduce((a, b) => a + b, 0);
  if (total <= limit) return messages;
  let from = 0;
  while (from < messages.length && (total > limit / 2 || !startsTurn(messages[from]))) total -= sizes[from++];
  return withoutThinking(messages.slice(from));
}
