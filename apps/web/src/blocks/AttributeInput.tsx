/**
 * One attribute value (B-05): a line, or a small box for a multiline attribute, where Enter starts a new line and
 * Ctrl+Enter confirms.
 */
export function AttributeInput({ multiline, value, placeholder, testId, onChange, onEnter, onEscape }: { multiline: boolean; value: string; placeholder: string; testId: string; onChange: (value: string) => void; onEnter?: () => void; onEscape?: () => void }) {
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (!multiline || e.ctrlKey || e.metaKey)) onEnter?.();
    if (e.key === "Escape") onEscape?.();
  };
  const shared = { value, placeholder, "data-testid": testId, style: { width: "55%" }, onKeyDown: keys };
  return multiline ? (
    <textarea rows={3} {...shared} onChange={(e) => onChange(e.target.value)} />
  ) : (
    <input type="text" {...shared} onChange={(e) => onChange(e.target.value)} />
  );
}
