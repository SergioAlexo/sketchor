import { useEffect, useRef, useState } from "react";
import type { Proposal, RecordChange } from "@sketchor/core";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { MODELS } from "./api";
import { forgetApiKey, looksLikeKey, setApiKey, useKeyStatus } from "./apiKey";
import { PROPOSAL_STYLE, useAssistantUi } from "./assistantUi";
import { accept, ask, clearConversation, reject, setDraft, stop, useConversation, type Entry } from "./conversations";

const MODEL_KEY = "sketchor.assistant.model.v1";

function storedModel(): string {
  try {
    return localStorage.getItem(MODEL_KEY) ?? "";
  } catch {
    return "";
  }
}

/** The chat with Claude about the drawing in the active tab. What it suggests is drawn dashed until it is accepted. */
export function AssistantPanel({ onClose }: { onClose: () => void }) {
  const tab = useApp((s) => s.activeSessionId);
  const { entries, draft, running } = useConversation(tab);
  const proposal = useAssistantUi((s) => s.proposals[tab]);
  const keyState = useKeyStatus((s) => s.state);
  const [modelId, setModelId] = useState(storedModel);
  const model = MODELS.find((m) => m.id === modelId) ?? MODELS[0];
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Braces matter: newer browsers return a promise here, which React would take for a clean-up function.
    end.current?.scrollIntoView({ block: "nearest" });
  }, [entries, running, proposal]);

  const pickModel = (id: string) => {
    setModelId(id);
    try {
      localStorage.setItem(MODEL_KEY, id);
    } catch {
      // Only a preference: it lasts until the page is reloaded.
    }
  };
  const canSend = keyState !== "none" && !running && draft.trim() !== "";
  const send = () => {
    if (canSend) void ask(tab, draft, model);
  };

  return (
    <aside className="assistant" data-testid="assistant-panel">
      <div className="codepanel-header">
        <span>{t("assistant.title")}</span>
        <div className="codepanel-actions">
          <button className="btn ghost" onClick={() => clearConversation(tab)} disabled={entries.length === 0 && !proposal && !running} data-testid="assistant-new">
            {t("assistant.new")}
          </button>
          <button className="btn ghost" onClick={onClose} title={t("common.close")} aria-label={t("common.close")}>
            ×
          </button>
        </div>
      </div>

      <div className="assistant-log" aria-live="polite" data-testid="assistant-log">
        {entries.length === 0 && !running && <p className="assistant-hint">{t("assistant.intro")}</p>}
        {entries.map((e, i) => (
          <EntryView key={i} entry={e} />
        ))}
        {running && (
          <>
            {running.text && <div className="assistant-msg">{running.text}</div>}
            <div className="assistant-note" data-testid="assistant-busy">
              {running.drawing ? t("assistant.drawing") : t("assistant.thinking")}
            </div>
          </>
        )}
        {proposal && <ProposalCard proposal={proposal} busy={!!running} onAccept={() => accept(tab)} onReject={() => reject(tab)} />}
        <div ref={end} />
      </div>

      {keyState === "none" ? (
        <KeyForm />
      ) : (
        <form
          className="assistant-composer"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea
            value={draft}
            rows={3}
            placeholder={t("assistant.placeholder")}
            aria-label={t("assistant.placeholder")}
            data-testid="assistant-input"
            onChange={(e) => setDraft(tab, e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              send();
            }}
          />
          <div className="assistant-row">
            <select value={model.id} onChange={(e) => pickModel(e.target.value)} aria-label={t("assistant.model")} title={t("assistant.model")} data-testid="assistant-model">
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            {running ? (
              <button type="button" className="btn" onClick={() => stop(tab)} data-testid="assistant-stop">
                {t("assistant.stop")}
              </button>
            ) : (
              <button type="submit" className="btn primary" disabled={!canSend} data-testid="assistant-send">
                {t("assistant.send")}
              </button>
            )}
          </div>
          <div className="assistant-row assistant-small">
            <span>{keyState === "device" ? t("assistant.keyDevice") : t("assistant.keySession")}</span>
            <button type="button" className="btn ghost" onClick={forgetApiKey} data-testid="assistant-forget">
              {t("assistant.forget")}
            </button>
          </div>
        </form>
      )}
      <p className="assistant-privacy">{t("assistant.privacy")}</p>
    </aside>
  );
}

function EntryView({ entry }: { entry: Entry }) {
  switch (entry.role) {
    case "user":
      return <div className="assistant-msg mine">{entry.text}</div>;
    case "assistant":
      return <div className="assistant-msg">{entry.text}</div>;
    case "note":
      return <div className="assistant-note">{t(`assistant.note.${entry.note}`)}</div>;
    case "error":
      return (
        <div className="assistant-error" role="alert" data-testid="assistant-error">
          {t(`assistant.error.${entry.kind}`)}
          {entry.detail && <div className="assistant-small">{entry.detail}</div>}
        </div>
      );
  }
}

/** The kinds of change that have a name of their own; anything else is "other". */
const RECORD_KINDS = ["constraints", "groups", "layers", "blocks", "params", "settings", "layouts"] as const;
type RecordKind = (typeof RECORD_KINDS)[number] | "other";

function recordLines(records: readonly RecordChange[]): string[] {
  const byKind = new Map<RecordKind, string[]>();
  for (const r of records) {
    const kind = RECORD_KINDS.find((k) => k === r.where) ?? "other";
    byKind.set(kind, [...(byKind.get(kind) ?? []), r.name]);
  }
  return [...byKind].map(([kind, names]) => {
    const label = t(`assistant.where.${kind}`);
    // A constraint or group is known by an id nobody has seen; the rest have names people gave them.
    const what = kind === "constraints" || kind === "groups" ? String(names.length) : names.slice(0, 5).join(", ") + (names.length > 5 ? ` +${names.length - 5}` : "");
    return `${label}: ${what}`;
  });
}

function ProposalCard({ proposal, busy, onAccept, onReject }: { proposal: Proposal; busy: boolean; onAccept: () => void; onReject: () => void }) {
  const { added, changed, removed, records } = proposal.diff;
  const parts = [
    { kind: "added", text: t("assistant.added", { count: added.length }), n: added.length },
    { kind: "changed", text: t("assistant.changed", { count: changed.length }), n: changed.length },
    { kind: "removed", text: t("assistant.removed", { count: removed.length }), n: removed.length },
  ] as const;
  return (
    <div className="assistant-proposal" data-testid="assistant-proposal">
      <strong>{t("assistant.proposal")}</strong>
      {parts
        .filter((p) => p.n > 0)
        .map((p) => (
          <div key={p.kind} className="assistant-legend">
            <svg width="28" height="6" aria-hidden="true">
              <line x1="0" y1="3" x2="28" y2="3" stroke={PROPOSAL_STYLE[p.kind].color} strokeWidth="2" strokeDasharray={PROPOSAL_STYLE[p.kind].dash.join(" ")} />
            </svg>
            {p.text}
          </div>
        ))}
      {recordLines(records).map((line) => (
        <div key={line}>{line}</div>
      ))}
      <div className="assistant-row">
        <button className="btn primary" onClick={onAccept} disabled={busy} data-testid="assistant-accept">
          {t("assistant.accept")}
        </button>
        <button className="btn" onClick={onReject} disabled={busy} data-testid="assistant-reject">
          {t("assistant.reject")}
        </button>
      </div>
    </div>
  );
}

function KeyForm() {
  const [text, setText] = useState("");
  const [remember, setRemember] = useState(false);
  return (
    <form
      className="assistant-composer"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (setApiKey(text, remember)) setText("");
      }}
    >
      <label>
        {t("assistant.keyLabel")}
        <input type="password" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} data-testid="assistant-key" />
      </label>
      <p className="assistant-small">{t("assistant.keyHelp")}</p>
      <label className="assistant-check">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} data-testid="assistant-remember" />
        {t("assistant.remember")}
      </label>
      {remember && <p className="assistant-small">{t("assistant.rememberNote")}</p>}
      <button type="submit" className="btn primary" disabled={!looksLikeKey(text)} data-testid="assistant-key-save">
        {t("assistant.keySave")}
      </button>
    </form>
  );
}
