/**
 * The client handles the user's own API key and their money. If this regresses, a key ends up in an error message, a
 * request is repeated after part of the answer arrived, or "check your key" is shown for a server that is just busy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASSISTANT_TOOLS, type WireMessage } from "@sketchor/core";
import { API_URL, AssistantError, MODELS, sendMessage, type MessageRequest, type Transport } from "./api";
import { forgetApiKey, setApiKey } from "./apiKey";
import { errorReply, streamReply, streamText } from "./fakeReply";

const KEY = "test-key-not-real-0000";
const user: WireMessage = { role: "user", content: [{ type: "text", text: "hi" }] };
const request = (over: Partial<MessageRequest> = {}): MessageRequest => ({ model: MODELS[0], system: "s", tools: ASSISTANT_TOOLS, messages: [user], signal: new AbortController().signal, ...over });

function transport(...replies: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const waits: number[] = [];
  const t: Transport = {
    fetch: async (url, init) => {
      calls.push({ url, init });
      const r = replies.shift();
      if (!r) throw new Error("unexpected request");
      if (r instanceof Error) throw r;
      return r;
    },
    sleep: async (ms) => void waits.push(ms),
  };
  return { t, calls, waits, header: (i: number, name: string) => new Headers(calls[i].init.headers).get(name) };
}

const failure = async (p: Promise<unknown>): Promise<AssistantError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(AssistantError);
  return e as AssistantError;
};

beforeEach(() => void setApiKey(KEY, false));
afterEach(forgetApiKey);

describe("a request", () => {
  it("goes to the API with the key in its header only, and streams the reply", async () => {
    const f = transport(streamReply([{ text: "Hello there" }]));
    let shown = "";
    const reply = await sendMessage(request({ onText: (x) => (shown += x) }), f.t);
    expect(shown).toBe("Hello there");
    expect(reply).toMatchObject({ stopReason: "end_turn", complete: true });
    expect(f.calls[0].url).toBe(API_URL);
    expect(f.header(0, "x-api-key")).toBe(KEY);
    expect(f.header(0, "anthropic-dangerous-direct-browser-access")).toBe("true");
    expect(f.calls[0].init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    const body = String(f.calls[0].init.body);
    expect(body).not.toContain(KEY);
    expect(JSON.parse(body)).toMatchObject({ model: "claude-opus-5-6", stream: true, fallbacks: "default" });
  });

  it("asks for a fallback model only where there is one, but keeps the header when the history needs it", async () => {
    const haiku = MODELS.find((m) => !m.fallbacks)!;
    const f = transport(streamReply([{ text: "a" }]), streamReply([{ text: "b" }]));
    await sendMessage(request({ model: haiku }), f.t);
    await sendMessage(request({ model: haiku, messages: [user, { role: "assistant", content: [{ type: "fallback" }, { type: "text", text: "x" }] }, user] }), f.t);
    expect(JSON.parse(String(f.calls[0].init.body))).not.toHaveProperty("fallbacks");
    expect(f.header(0, "anthropic-beta")).toBeNull();
    expect(f.header(1, "anthropic-beta")).toMatch(/fallback/);
  });

  it("is not made at all without a key", async () => {
    forgetApiKey();
    const f = transport();
    expect((await failure(sendMessage(request(), f.t))).kind).toBe("noKey");
    expect(f.calls).toEqual([]);
  });
});

describe("errors", () => {
  it.each([
    [401, { type: "authentication_error", message: "invalid x-api-key" }, "key"],
    [401, { type: "authentication_error", message: "CORS requests are not allowed for this Organization" }, "browserBlocked"],
    [402, { type: "billing_error", message: "" }, "billing"],
    [400, { type: "invalid_request_error", message: "Your credit balance is too low" }, "billing"],
    [403, { type: "permission_error", message: "no" }, "permission"],
    [404, { type: "not_found_error", message: "model" }, "model"],
    [413, { type: "request_too_large", message: "" }, "tooLarge"],
    [429, { type: "rate_limit_error", message: "", details: { error_code: "enforced_spend_limit_reached" } }, "spendLimit"],
    [400, { type: "invalid_request_error", message: "bad field" }, "invalid"],
  ])("%i %j is %s, at once", async (status, error, kind) => {
    const f = transport(errorReply(status, error));
    expect((await failure(sendMessage(request(), f.t))).kind).toBe(kind);
    expect(f.calls).toHaveLength(1);
  });

  it.each([
    [429, "rateLimit"],
    [500, "server"],
    [529, "overloaded"],
  ])("%i is tried three times in all, then %s", async (status, kind) => {
    const f = transport(...[0, 1, 2].map(() => errorReply(status, { type: "x", message: "" })));
    expect((await failure(sendMessage(request(), f.t))).kind).toBe(kind);
    expect(f.waits).toEqual([1000, 2000]);
  });

  it("waits as long as it is told, unless that is too long to sit through or it is told not to", async () => {
    const f = transport(errorReply(429, {}, { "retry-after": "3" }), streamReply([{ text: "ok" }]));
    await sendMessage(request(), f.t);
    expect(f.waits).toEqual([3000]);
    const long = transport(errorReply(429, {}, { "retry-after": "600" }));
    expect((await failure(sendMessage(request(), long.t))).kind).toBe("rateLimit");
    const no = transport(errorReply(529, {}, { "x-should-retry": "false" }));
    expect((await failure(sendMessage(request(), no.t))).kind).toBe("overloaded");
  });

  it("survives an answer that is not the API's", async () => {
    const f = transport(new Response("<html>proxy</html>", { status: 400 }));
    expect((await failure(sendMessage(request(), f.t))).kind).toBe("invalid");
  });

  it("is offline when nothing answers or the reply breaks off, and does not ask twice for a half-read reply", async () => {
    expect((await failure(sendMessage(request(), transport(new TypeError("Failed to fetch")).t))).kind).toBe("offline");
    const half = transport(new Response(streamText([{ text: "Hello there" }]).slice(0, 200)));
    expect((await failure(sendMessage(request(), half.t))).kind).toBe("offline");
    expect(half.calls).toHaveLength(1);
  });

  it("names an error that arrives in the middle of a reply", async () => {
    const f = transport(new Response(`data: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "x" } })}\n\n`));
    expect((await failure(sendMessage(request(), f.t))).kind).toBe("overloaded");
  });

  it("never carries the key, whatever the server or the browser says about it", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const errors = [
      await failure(sendMessage(request(), transport(errorReply(400, { type: "invalid_request_error", message: `header ${KEY} and sk-ant-api03-abc_DEF are wrong` })).t)),
      await failure(sendMessage(request(), transport(new TypeError(`invalid header value ${KEY}`)).t)),
    ];
    for (const e of errors) expect(`${e.message} ${e.detail} ${e.stack} ${JSON.stringify(e)} ${String(e.cause)}`).not.toMatch(/test-key|sk-ant/);
    expect(errors[0].detail).toMatch(/are wrong/);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

it("stops while the reply is arriving", async () => {
  const abort = new AbortController();
  const f = transport(streamReply([{ text: "a long answer" }]));
  expect((await failure(sendMessage(request({ signal: abort.signal, onText: () => abort.abort() }), f.t))).kind).toBe("stopped");
  expect((await failure(sendMessage(request({ signal: abort.signal }), transport().t))).kind).toBe("stopped");
});
