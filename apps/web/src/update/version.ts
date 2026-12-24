/** Compares dotted numeric versions. Returns true when `latest` > `current`. */
export function isNewer(latest: string, current: string): boolean {
  const norm = (v: string) => v.replace(/^v/, "").split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  const a = norm(latest);
  const b = norm(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}
