import { useEffect, useState } from "react";
import { ACTIONS, FIXED_SHORTCUTS, bindingLabel, comboFromEvent, modifierComboFor, useKeybindings, type ActionDef } from "./keybindings";
import { t } from "./i18n";
import { coreText } from "./i18n/coreText";

/**
 * The keyboard-shortcuts reference and settings surface: every rebindable
 * action (see keybindings.ts), grouped, with its current combo and a control
 * to change or clear it. The same rebind flow is reachable faster by
 * right-clicking a toolbar button (see RebindPopover.tsx) — this panel is the
 * place to see everything at once, per-tool mouse conventions included.
 */
export function ShortcutsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const bindings = useKeybindings((s) => s.bindings);
  const setBinding = useKeybindings((s) => s.setBinding);
  const clearBinding = useKeybindings((s) => s.clearBinding);
  const resetBinding = useKeybindings((s) => s.resetBinding);
  const [capturing, setCapturing] = useState<string | null>(null);

  useEffect(() => {
    if (!open) setCapturing(null);
  }, [open]);

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturing(null);
        return;
      }
      if (capturing.startsWith("mouse.")) {
        // A mouse action's binding is a bare modifier held while clicking —
        // capture that directly rather than waiting for a following key.
        const combo = modifierComboFor(e.key);
        if (!combo) return;
        setBinding(capturing, combo);
        setCapturing(null);
        return;
      }
      if (["Control", "Meta", "Alt", "Shift"].includes(e.key)) return; // wait for a real key
      setBinding(capturing, comboFromEvent(e));
      setCapturing(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing, setBinding]);

  if (!open) return null;

  const groups = new Map<string, ActionDef[]>();
  for (const a of ACTIONS) {
    if (!groups.has(a.group)) groups.set(a.group, []);
    groups.get(a.group)!.push(a);
  }

  return (
    <div className="cmdpalette-backdrop" onMouseDown={onClose} data-testid="shortcuts-panel">
      <div className="shortcuts-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-panel-head">
          <h2>{t("shortcuts.title")}</h2>
          <button className="shortcuts-panel-close" onClick={onClose} aria-label={t("common.close")}>
            &#10005;
          </button>
        </div>
        <div className="shortcuts-panel-body">
          <div className="shortcuts-row">
            <span className="shortcuts-desc">
              {t("shortcuts.help")}
            </span>
          </div>
          {[...groups].map(([group, actions]) => (
            <div className="shortcuts-group" key={group}>
              <h3>{coreText(group)}</h3>
              {actions.map((a) => (
                <div className="shortcuts-row" key={a.id}>
                  <span className="shortcuts-keys">
                    <button
                      className="shortcuts-rebind"
                      title={t("shortcuts.change")}
                      onClick={() => setCapturing(a.id)}
                    >
                      {capturing === a.id ? (
                        <kbd className="shortcut-key">{a.id.startsWith("mouse.") ? t("shortcuts.pressModifier") : t("shortcuts.pressKey")}</kbd>
                      ) : bindings[a.id] ? (
                        <kbd className="shortcut-key">{bindingLabel(bindings[a.id])}</kbd>
                      ) : (
                        <span className="shortcuts-desc">{t("shortcuts.unbound")}</span>
                      )}
                    </button>
                    {bindings[a.id] && (
                      <button className="shortcuts-panel-close" title={t("common.clear")} onClick={() => clearBinding(a.id)}>
                        &#10005;
                      </button>
                    )}
                    <button className="shortcuts-panel-close" title={t("shortcuts.resetDefault")} onClick={() => resetBinding(a.id)}>
                      &#8635;
                    </button>
                  </span>
                  <span className="shortcuts-desc">{coreText(a.label)}</span>
                </div>
              ))}
            </div>
          ))}
          <div className="shortcuts-group">
            <h3>{t("shortcuts.fixed")}</h3>
            {FIXED_SHORTCUTS.map((s) => (
              <div className="shortcuts-row" key={s.label}>
                <span className="shortcuts-keys">
                  <kbd className="shortcut-key shortcut-key-fixed">{coreText(s.label)}</kbd>
                </span>
                <span className="shortcuts-desc">{coreText(s.description)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
