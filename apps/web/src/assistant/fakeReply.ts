/** Test helper: a reply as the API streams it, so the real reader and client run against it. No network is involved. */
type Block = { text: string } | { tool: string; id?: string; input?: unknown; raw?: string } | { block: Record<string, unknown> };

export function streamText(blocks: Block[], stop = blocks.some((b) => "tool" in b) ? "tool_use" : "end_turn", details?: object): string {
  const events: object[] = [{ type: "message_start", message: {} }];
  blocks.forEach((b, index) => {
    if ("text" in b) {
      events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
      for (const part of b.text.match(/[\s\S]{1,7}/g) ?? []) events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: part } });
    } else if ("tool" in b) {
      events.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: b.id ?? `call_${index}`, name: b.tool, input: {} } });
      events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: b.raw ?? JSON.stringify(b.input ?? {}) } });
    } else events.push({ type: "content_block_start", index, content_block: b.block });
    events.push({ type: "content_block_stop", index });
  });
  events.push({ type: "message_delta", delta: { stop_reason: stop, ...(details ? { stop_details: details } : {}) } }, { type: "message_stop" });
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
}

export const streamReply = (...args: Parameters<typeof streamText>): Response => new Response(streamText(...args), { status: 200 });

export const errorReply = (status: number, error: object, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ type: "error", error }), { status, headers });
