/**
 * True when version `latest` is newer than `current`: numeric parts first,
 * then semver's prerelease rule (1.2.0-beta.1 < 1.2.0-beta.2 < 1.2.0). Build
 * metadata after `+` never counts.
 */
export function isNewer(latest: string, current: string): boolean {
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.core.length, b.core.length); i++) {
    const d = (a.core[i] ?? 0) - (b.core[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  if (!a.pre.length || !b.pre.length) return !a.pre.length && b.pre.length > 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return y === undefined;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn && +x === +y) continue;
    return xn && yn ? +x > +y : xn !== yn ? yn : x > y;
  }
  return false;
}

function parse(v: string): { core: number[]; pre: string[] } {
  const [, core = "", pre = ""] = /^v?([^+-]*)(?:-([^+]*))?/.exec(v.trim()) ?? [];
  return { core: core.split(".").map((n) => parseInt(n, 10) || 0), pre: pre ? pre.split(".") : [] };
}
