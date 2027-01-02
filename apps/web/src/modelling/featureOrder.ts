/** The feature list as one row of tokens: the features' ids with the rollback bar among them. Dragging either is the same move. */

export const BAR = "|";

export function withBar(ids: readonly string[], rollback: string | null): string[] {
  const at = rollback === null ? -1 : ids.indexOf(rollback);
  return at < 0 ? [...ids, BAR] : [...ids.slice(0, at), BAR, ...ids.slice(at)];
}

/** `token` put in front of `before` (null = at the end). */
export function moved(tokens: readonly string[], token: string, before: string | null): string[] {
  if (token === before || !tokens.includes(token)) return [...tokens];
  const rest = tokens.filter((t) => t !== token);
  const at = before === null ? -1 : rest.indexOf(before);
  return at < 0 ? [...rest, token] : [...rest.slice(0, at), token, ...rest.slice(at)];
}

/** Back to what is stored: the order of the features, and the first one not to build. */
export function split(tokens: readonly string[]): { ids: string[]; rollback: string | null } {
  return { ids: tokens.filter((t) => t !== BAR), rollback: tokens[tokens.indexOf(BAR) + 1] ?? null };
}
