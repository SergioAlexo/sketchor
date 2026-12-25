import {
  ASSISTANT_PROMPT,
  ASSISTANT_TOOLS,
  INVALID_JSON,
  forHistory,
  replyText,
  toolCalls,
  trimHistory,
  type AssistantMessage,
  type AssistantWorkspace,
  type ContentBlock,
  type WireMessage,
} from "@sketchor/core";
import { AssistantError, sendMessage, type AssistantModel, type MessageRequest } from "./api";

/** How many times one question may go back to the model with tool results; the last request asks it to wrap up. */
export const MAX_ROUNDS = 16;

export interface TurnInput {
  history: readonly WireMessage[];
  text: string;
  /** What Sketchor has to tell the model besides the person's words (see `contextNote`). */
  note: string | null;
  workspace: AssistantWorkspace;
  model: AssistantModel;
  signal: AbortSignal;
  /** The reply so far, for showing while it arrives. */
  onText?: (text: string) => void;
  onTool?: (name: string) => void;
  send?: (request: MessageRequest) => Promise<AssistantMessage>;
}

/**
 * One question to its answer: request, run the tools it asks for on the workspace, repeat. Returns the history to go
 * on from. It either finishes or throws an {@link AssistantError}, and then the caller's history is still the one from
 * before the question - a half-finished turn is never kept, because the API would refuse it later.
 */
export async function runTurn(input: TurnInput): Promise<{ history: WireMessage[]; text: string }> {
  const { workspace, signal, send = sendMessage } = input;
  const question: ContentBlock[] = [...(input.note ? [{ type: "text", text: input.note }] : []), { type: "text", text: input.text }];
  const messages: WireMessage[] = [...trimHistory(input.history), { role: "user", content: question }];
  let said = "";
  for (let round = 0; ; round++) {
    let current = "";
    const joined = () => (said && current ? `${said}\n\n${current}` : said + current);
    const last = round === MAX_ROUNDS;
    const reply = await send({
      model: input.model,
      system: ASSISTANT_PROMPT,
      tools: ASSISTANT_TOOLS,
      messages,
      noTools: last,
      signal,
      onText: (t) => {
        current += t;
        input.onText?.(joined());
      },
    });
    if (signal.aborted) throw new AssistantError("stopped");
    const content = forHistory(reply.content);
    const calls = toolCalls(content);
    if (reply.stopReason === "tool_use" && calls.length && !last) {
      messages.push({ role: "assistant", content });
      const results = calls.map((call) => {
        input.onTool?.(call.name);
        const broken = typeof call.input === "object" && call.input !== null && INVALID_JSON in call.input;
        const out = broken ? { text: "The tool input was not valid JSON. Send the call again.", isError: true } : workspace.run(call.name, call.input);
        return { type: "tool_result", tool_use_id: call.id, content: out.text, ...(out.isError ? { is_error: true } : {}) };
      });
      messages.push({ role: "user", content: results });
      current = replyText(content);
      said = joined();
      continue;
    }
    switch (reply.stopReason) {
      case "end_turn":
      case "stop_sequence":
        break;
      case "refusal":
        throw new AssistantError("refusal", reply.stopExplanation ?? "");
      case "max_tokens":
        throw new AssistantError("cutOff");
      case "model_context_window_exceeded":
        throw new AssistantError("tooLarge");
      default:
        throw new AssistantError("unexpected");
    }
    if (content.length) messages.push({ role: "assistant", content });
    else throw new AssistantError("unexpected");
    current = replyText(content);
    return { history: messages, text: joined() };
  }
}
