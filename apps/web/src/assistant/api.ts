import { MessageReader, SseReader, StreamError, hasFallback, type AssistantMessage, type ToolDefinition, type WireMessage } from "@sketchor/core";
import { readApiKey } from "./apiKey";

/**
 * The one place that talks to the Claude API: a streamed `POST /v1/messages` with the user's own key. Plain `fetch`
 * keeps the SDK out of the bundle. Every failure comes out as an {@link AssistantError} whose text never contains the key.
 */
export const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2026-10-21";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const MAX_TOKENS = 64_000;
const RETRIES = 2;
/** Waiting longer than this for a rate limit is the user's decision, not ours. */
const MAX_WAIT_MS = 20_000;

export interface AssistantModel {
  id: string;
  name: string;
  effort: "medium" | "high";
  /** Whether the API can hand a declined request to another model by itself. */
  fallbacks: boolean;
}

export const MODELS: readonly AssistantModel[] = [
  { id: "claude-opus-5-6", name: "Claude Opus 5.6", effort: "medium", fallbacks: true },
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", effort: "medium", fallbacks: true },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", effort: "medium", fallbacks: false },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", effort: "high", fallbacks: true },
];

export type ErrorKind =
  | "noKey"
  | "key"
  | "browserBlocked"
  | "billing"
  | "permission"
  | "model"
  | "rateLimit"
  | "spendLimit"
  | "overloaded"
  | "server"
  | "offline"
  | "tooLarge"
  | "invalid"
  | "refusal"
  | "cutOff"
  | "stopped"
  | "unexpected";

export class AssistantError extends Error {
  constructor(
    readonly kind: ErrorKind,
    /** The API's own words, where they help; never the key. */
    readonly detail = "",
  ) {
    super(`assistant: ${kind}`);
    this.name = "AssistantError";
  }
}

export interface MessageRequest {
  model: AssistantModel;
  system: string;
  tools: readonly ToolDefinition[];
  messages: readonly WireMessage[];
  /** Makes the model answer without calling another tool. */
  noTools?: boolean;
  signal: AbortSignal;
  onText?: (text: string) => void;
}

export interface Transport {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

const browserTransport: Transport = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done);
    }),
};

export function requestBody(r: MessageRequest): Record<string, unknown> {
  return {
    model: r.model.id,
    max_tokens: MAX_TOKENS,
    stream: true,
    output_config: { effort: r.model.effort },
    cache_control: { type: "ephemeral" },
    system: r.system,
    tools: r.tools.map((t) => ({ ...t, eager_input_streaming: true })),
    ...(r.noTools ? { tool_choice: { type: "none" } } : {}),
    ...(r.model.fallbacks ? { fallbacks: "default" } : {}),
    messages: r.messages,
  };
}

/** Text from outside, safe to show: without the key, and short. */
function clean(text: unknown, key: string): string {
  if (typeof text !== "string") return "";
  return text.split(key).join("…").replace(/sk-ant-[\w-]+/g, "…").slice(0, 300);
}

interface Failure {
  error: AssistantError;
  retryAfterMs: number | null;
  retry: boolean;
}

async function readFailure(response: Response, key: string): Promise<Failure> {
  let body: { error?: { type?: unknown; message?: unknown; details?: { error_code?: unknown } | null } } = {};
  try {
    body = JSON.parse(await response.text()) as typeof body;
  } catch {
    // Not the API's own answer (a proxy's page, say): the status has to do.
  }
  const detail = clean(body?.error?.message, key);
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  const retryAfterMs = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
  const said = response.headers.get("x-should-retry");
  const fail = (kind: ErrorKind, retry = false, words = ""): Failure => ({ error: new AssistantError(kind, words), retryAfterMs, retry: said === "false" ? false : retry });
  switch (response.status) {
    case 401:
      return /^CORS requests are not allowed/i.test(detail) ? fail("browserBlocked") : fail("key");
    case 402:
      return fail("billing");
    case 403:
      return fail("permission", false, detail);
    case 404:
      return fail("model", false, detail);
    case 413:
      return fail("tooLarge");
    case 429:
      return body?.error?.details?.error_code === "enforced_spend_limit_reached" ? fail("spendLimit") : fail("rateLimit", true);
    case 529:
      return fail("overloaded", true);
    default:
      if (response.status >= 500) return fail("server", true);
      return /credit balance/i.test(detail) ? fail("billing") : fail("invalid", false, detail);
  }
}

const STREAM_KINDS: Record<string, ErrorKind> = { overloaded_error: "overloaded", rate_limit_error: "rateLimit", api_error: "server", timeout_error: "server", authentication_error: "key", billing_error: "billing" };

/** Sends one request and reads the whole reply. Retries a busy or failing server, but only while nothing has arrived. */
export async function sendMessage(request: MessageRequest, transport: Transport = browserTransport): Promise<AssistantMessage> {
  const key = readApiKey();
  if (!key) throw new AssistantError("noKey");
  const { signal } = request;
  const stopped = () => {
    if (signal.aborted) throw new AssistantError("stopped");
  };
  const init: RequestInit = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": API_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
      // A hand-over marker in the history needs the header even with a model that has no fallbacks of its own.
      ...(request.model.fallbacks || hasFallback(request.messages) ? { "anthropic-beta": FALLBACK_BETA } : {}),
    },
    body: JSON.stringify(requestBody(request)),
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  };
  for (let attempt = 0; ; attempt++) {
    stopped();
    let response: Response;
    try {
      response = await transport.fetch(API_URL, init);
    } catch {
      stopped();
      throw new AssistantError("offline");
    }
    if (response.ok) return readReply(response, request, key, stopped);
    const failure = await readFailure(response, key);
    stopped();
    const wait = failure.retryAfterMs ?? 1000 * 2 ** attempt;
    if (!failure.retry || attempt >= RETRIES || wait > MAX_WAIT_MS) throw failure.error;
    await transport.sleep(wait, signal);
  }
}

async function readReply(response: Response, request: MessageRequest, key: string, stopped: () => void): Promise<AssistantMessage> {
  const reader = response.body?.getReader();
  if (!reader) throw new AssistantError("offline");
  const decoder = new TextDecoder();
  const sse = new SseReader();
  const message = new MessageReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      stopped();
      for (const event of sse.feed(done ? decoder.decode() : decoder.decode(value, { stream: true }))) {
        const text = message.push(event);
        if (text) request.onText?.(text);
      }
      if (done) break;
    }
  } catch (e) {
    void reader.cancel().catch(() => undefined);
    if (e instanceof AssistantError) throw e;
    stopped();
    if (e instanceof StreamError) throw new AssistantError(STREAM_KINDS[e.errorType] ?? "unexpected", clean(e.message, key));
    throw new AssistantError("offline");
  }
  const reply = message.message();
  if (!reply.complete) throw new AssistantError("offline");
  return { ...reply, stopExplanation: reply.stopExplanation && clean(reply.stopExplanation, key) };
}
