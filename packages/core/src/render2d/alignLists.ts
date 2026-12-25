/** How far ahead to look for where two lists meet again before indexing them both. */
const LOOK_AHEAD = 12;

/**
 * For each item of `next`, where that very object is in `prev`, or -1. The answers only ever increase: an object that
 * changed places counts as new. One list is the other after an edit, so this is a comparison per item, plus a little
 * searching around each change; only a big change in the middle costs two index maps.
 */
export function alignLists<T extends object>(prev: readonly T[], next: readonly T[]): Int32Array {
  const from = new Int32Array(next.length).fill(-1);
  let p = 0, k = 0;
  let inPrev: Map<T, number> | null = null;
  let inNext: Map<T, number> | null = null;
  while (p < next.length && k < prev.length) {
    if (next[p] === prev[k]) {
      from[p++] = k++;
      continue;
    }
    const met = meet(prev, next, p, k);
    if (met) {
      p += met[0];
      k += met[1];
      continue;
    }
    inPrev ??= new Map(prev.map((e, i) => [e, i]));
    inNext ??= new Map(next.map((e, i) => [e, i]));
    const ahead = (inPrev.get(next[p]) ?? -1) - k;
    const behind = (inNext.get(prev[k]) ?? -1) - p;
    if (ahead < 0) p++;
    if (behind < 0) k++;
    // Both are still to come, so one of them moved: give up on the one that is further off.
    if (ahead >= 0 && behind >= 0) {
      if (ahead > behind) p++;
      else k++;
    }
  }
  return from;
}

/** The fewest items to skip in `next` and `prev` to stand on the same object again. */
function meet<T>(prev: readonly T[], next: readonly T[], p: number, k: number): [number, number] | null {
  for (let total = 1; total <= LOOK_AHEAD; total++) {
    for (let a = 0; a <= total; a++) {
      const e = next[p + a];
      if (e !== undefined && e === prev[k + total - a]) return [a, total - a];
    }
  }
  return null;
}
