import { standardEncodingName } from "./cff";
import type { TtfContour, TtfPoint } from "./ttf";

/**
 * Type 1 fonts as PDF (`FontFile`) and PostScript files embed them: the clear-text header, the `eexec`-encrypted
 * private part (binary, hexadecimal or in PFB segments) and the Type 1 charstrings - subroutines, flex, hint
 * replacement and accented letters (`seac`) included. Curves come out as cubic control points like `cff.ts`'s.
 *
 * The bytes come from a file the user opened: reads are bounds-checked, and budgets on operations, call depth, stack
 * and points end a hostile charstring with whatever it drew. Nothing here throws.
 */

const MAX_OPS = 100_000;
const MAX_DEPTH = 10;
const MAX_POINTS = 65_535;
const MAX_GLYPHS = 65_535;

export interface Type1Parts {
  /** Encrypted charstrings by glyph name. */
  chars: ReadonlyMap<string, Uint8Array>;
  subrs: readonly (Uint8Array | undefined)[];
  /** Random bytes in front of each charstring; negative = not encrypted. */
  lenIV: number;
}

export interface Type1Font {
  names: readonly string[];
  has(name: string): boolean;
  /** Glyph units, y up. */
  contours(name: string): TtfContour[];
  advance(name: string): number;
}

export interface Type1File extends Type1Font {
  /** Glyph units -> 1-unit em. */
  matrix: [number, number, number, number, number, number];
  /** Code -> glyph name of the font's own encoding. */
  encoding: (string | undefined)[];
}

function decrypt(b: Uint8Array, key: number, skip: number): Uint8Array {
  const out = new Uint8Array(b.length);
  let r = key;
  for (let i = 0; i < b.length; i++) {
    out[i] = b[i]! ^ (r >> 8);
    r = ((b[i]! + r) * 52845 + 22719) & 0xffff;
  }
  return out.subarray(Math.min(skip, b.length));
}

const isHex = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
const isSpace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13) || c === 0;

/** Decrypts what follows `eexec` (binary or hexadecimal). */
export function decryptEexec(b: Uint8Array): Uint8Array {
  let p = 0;
  while (p < b.length && isSpace(b[p]!)) p++;
  let data = b.subarray(p);
  if (data.length >= 4 && data.subarray(0, 4).every(isHex)) {
    const out = new Uint8Array(data.length >> 1);
    let n = 0;
    let hi = -1;
    for (const c of data) {
      if (isSpace(c)) continue;
      if (!isHex(c)) break;
      const v = c <= 57 ? c - 48 : (c | 32) - 87;
      if (hi < 0) hi = v;
      else {
        out[n++] = hi * 16 + v;
        hi = -1;
      }
    }
    data = out.subarray(0, n);
  }
  return decrypt(data, 55665, 4);
}

/** The charstrings and subroutines in a decrypted private part. The names of the "read string" operator vary, so it is recognised by what surrounds it. */
export function parsePrivate(b: Uint8Array): Type1Parts {
  const chars = new Map<string, Uint8Array>();
  const subrs: Uint8Array[] = [];
  let lenIV = 4;
  let inChars = false;
  const last = ["", "", ""];
  const uint = (s: string): number => (/^\d{1,6}$/.test(s) ? Number(s) : -1);
  for (let p = 0; p < b.length && chars.size < MAX_GLYPHS; ) {
    while (p < b.length && isSpace(b[p]!)) p++;
    const from = p++;
    while (p < b.length && !isSpace(b[p]!) && !(b[p] === 47 || b[p] === 123 || b[p] === 125 || b[p] === 91 || b[p] === 93)) p++;
    const tok = String.fromCharCode(...b.subarray(from, Math.min(p, from + 200)));
    const len = uint(last[2]!);
    if (last[1] === "/lenIV" && len >= 0) lenIV = len;
    else if (last[1] === "/lenIV" && last[2] === "-1") lenIV = -1;
    if (tok === "/CharStrings") inChars = true;
    else if (len >= 0 && /^[^/\d{}[\]]/.test(tok) && tok !== "dict" && tok !== "array" && p + 1 + len <= b.length) {
      const index = uint(last[1]!);
      const bytes = b.subarray(p + 1, p + 1 + len);
      if (inChars && last[1]!.startsWith("/")) {
        if (!chars.has(last[1]!.slice(1))) chars.set(last[1]!.slice(1), bytes);
        p += 1 + len;
      } else if (!inChars && last[0] === "dup" && index >= 0 && index < 65_536) {
        subrs[index] = bytes;
        p += 1 + len;
      }
    }
    last.shift();
    last.push(tok);
  }
  return { chars, subrs, lenIV };
}

/** PFB files wrap the font in segments (0x80, kind, length); PDF and PFA do not. */
function unwrapPfb(b: Uint8Array): Uint8Array {
  if (b[0] !== 0x80) return b;
  const parts: Uint8Array[] = [];
  for (let p = 0; p + 6 <= b.length && b[p] === 0x80 && b[p + 1] !== 3; ) {
    const n = (b[p + 2]! | (b[p + 3]! << 8) | (b[p + 4]! << 16) | (b[p + 5]! << 24)) >>> 0;
    parts.push(b.subarray(p + 6, p + 6 + n));
    p += 6 + n;
  }
  const out = new Uint8Array(parts.reduce((n, q) => n + q.length, 0));
  parts.reduce((o, q) => (out.set(q, o), o + q.length), 0);
  return out;
}

/** Reads a whole Type 1 font program; null when it holds no glyphs. */
export function parseType1(bytes: Uint8Array): Type1File | null {
  const b = unwrapPfb(bytes);
  let at = -1;
  for (let i = b.indexOf(101); i >= 0 && at < 0; i = b.indexOf(101, i + 1)) if (b[i + 1] === 101 && b[i + 2] === 120 && b[i + 3] === 101 && b[i + 4] === 99 && (b[i + 5] ?? 33) <= 32) at = i + 5;
  if (at < 0) return null;
  let head = "";
  for (let i = 0; i < Math.min(at, 200_000); i += 8192) head += String.fromCharCode(...b.subarray(i, Math.min(at, i + 8192)));
  // One end-of-line after `eexec` (binary data may itself start with what looks like white space).
  const start = b[at] === 13 && b[at + 1] === 10 ? at + 2 : at + 1;
  const parts = parsePrivate(decryptEexec(b.subarray(start)));
  if (!parts.chars.size) return null;
  const m = /\/FontMatrix\s*[[{]([^\]}]*)[\]}]/.exec(head)?.[1]?.trim().split(/\s+/).map(Number);
  const encoding: (string | undefined)[] = [];
  if (/\/Encoding\s+StandardEncoding\b/.test(head)) for (let c = 0; c < 256; c++) encoding[c] = standardEncodingName(c) || undefined;
  else for (const [, c, name] of head.matchAll(/\bdup\s+(\d{1,3})\s*\/([^\s/]+)\s+put\b/g)) if (Number(c) < 256) encoding[Number(c)] = name;
  return { ...type1Font(parts), encoding, matrix: m && m.length === 6 && m.every(Number.isFinite) && Math.abs(m[0]! * m[3]! - m[1]! * m[2]!) > 1e-12 ? (m as Type1File["matrix"]) : [0.001, 0, 0, 0.001, 0, 0] };
}

export function type1Font(parts: Type1Parts): Type1Font {
  const plain = (b: Uint8Array): Uint8Array => (parts.lenIV < 0 ? b : decrypt(b, 4330, parts.lenIV));
  const memo = new Map<string, Glyph>();
  const glyph = (name: string): Glyph => {
    let g = memo.get(name);
    if (!g) {
      g = new Glyph(parts, plain);
      g.draw(name);
      memo.set(name, g);
    }
    return g;
  };
  return {
    names: [...parts.chars.keys()],
    has: (n) => parts.chars.has(n),
    contours: (n) => glyph(n).out,
    advance: (n) => glyph(n).width,
  };
}

/** One glyph's charstring run. */
class Glyph {
  readonly out: TtfContour[] = [];
  width = 0;
  private cur: TtfPoint[] = [];
  private x = 0;
  private y = 0;
  private sbx = 0;
  private st: number[] = [];
  private ps: number[] = [];
  private flex: [number, number][] | null = null;
  private ops = 0;
  private points = 0;
  private done = false;
  private nested = false;
  private dx = 0;
  private dy = 0;

  constructor(private parts: Type1Parts, private plain: (b: Uint8Array) => Uint8Array) {}

  draw(name: string): void {
    const code = this.parts.chars.get(name);
    if (code) this.run(this.plain(code), 0);
    this.close();
  }

  private close(): void {
    const c = this.cur;
    this.cur = [];
    if (c.length > 1) {
      const [a, z] = [c[0]!, c[c.length - 1]!];
      if (z.on && z.x === a.x && z.y === a.y) c.pop();
    }
    if (c.length >= 2 && c.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) this.out.push(c);
  }
  private push(x: number, y: number, on: boolean): void {
    if (++this.points > MAX_POINTS) this.done = true;
    else this.cur.push(on ? { x, y, on } : { x, y, on, cubic: true });
  }
  private move(dx: number, dy: number): void {
    this.x += dx;
    this.y += dy;
    if (this.flex) return; // the moves inside a flex only place its points
    this.close();
    this.push(this.x, this.y, true);
  }
  private start(): void {
    if (this.cur.length === 0) this.push(this.x, this.y, true);
  }
  private line(dx: number, dy: number): void {
    this.start();
    this.x += dx;
    this.y += dy;
    this.push(this.x, this.y, true);
  }
  private curve(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void {
    this.start();
    const [x1, y1] = [this.x + ax, this.y + ay];
    const [x2, y2] = [x1 + bx, y1 + by];
    this.x = x2 + cx;
    this.y = y2 + cy;
    this.push(x1, y1, false);
    this.push(x2, y2, false);
    this.push(this.x, this.y, true);
  }

  private bearing(sbx: number, sby: number, w: number): void {
    if (!this.nested) {
      this.width = w;
      this.sbx = sbx;
    }
    this.x = sbx + this.dx;
    this.y = sby + this.dy;
  }

  private run(b: Uint8Array, depth: number): void {
    let p = 0;
    while (p < b.length && !this.done) {
      if (++this.ops > MAX_OPS) {
        this.done = true;
        return;
      }
      const c = b[p++]!;
      if (c >= 32) {
        let v: number;
        if (c <= 246) v = c - 139;
        else if (c <= 250) v = (c - 247) * 256 + (b[p++] ?? 0) + 108;
        else if (c <= 254) v = -(c - 251) * 256 - (b[p++] ?? 0) - 108;
        else {
          v = ((b[p] ?? 0) << 24) | ((b[p + 1] ?? 0) << 16) | ((b[p + 2] ?? 0) << 8) | (b[p + 3] ?? 0);
          p += 4;
        }
        if (this.st.length > 256) this.done = true;
        this.st.push(v);
        continue;
      }
      const s = this.st;
      const at = (i: number) => s[i] ?? 0;
      switch (c) {
        case 10: {
          const sub = this.parts.subrs[s.pop() ?? -1];
          if (!sub || depth >= MAX_DEPTH) this.done = true;
          else this.run(this.plain(sub), depth + 1);
          continue; // the stack goes on
        }
        case 11:
          return;
        case 12:
          if (this.escape(b[p++] ?? 255)) continue;
          break;
        case 4: this.move(0, at(0)); break;
        case 5: this.line(at(0), at(1)); break;
        case 6: this.line(at(0), 0); break;
        case 7: this.line(0, at(0)); break;
        case 8: this.curve(at(0), at(1), at(2), at(3), at(4), at(5)); break;
        case 9: this.close(); break;
        case 13: this.bearing(at(0), 0, at(1)); break;
        case 14: this.done = true; return;
        case 21: this.move(at(0), at(1)); break;
        case 22: this.move(at(0), 0); break;
        case 30: this.curve(0, at(0), at(1), at(2), at(3), 0); break;
        case 31: this.curve(at(0), 0, at(1), at(2), 0, at(3)); break;
      }
      this.st = [];
    }
  }

  /** Two-byte operators; true when the operand stack must be kept. */
  private escape(op: number): boolean {
    const s = this.st;
    switch (op) {
      case 6: {
        const [asb = 0, adx = 0, ady = 0, base = 0, accent = 0] = s;
        const origin = this.sbx;
        if (this.nested) break;
        this.nested = true;
        for (const [code, dx, dy] of [[base, 0, 0], [accent, origin - asb + adx, ady]] as const) {
          this.st = [];
          this.ps = [];
          this.done = false;
          [this.dx, this.dy] = [dx, dy];
          this.draw(standardEncodingName(code));
          if (this.ops > MAX_OPS || this.points > MAX_POINTS) break;
        }
        this.done = true;
        break;
      }
      case 7:
        this.bearing(s[0] ?? 0, s[1] ?? 0, s[2] ?? 0);
        break;
      case 12: {
        const d = s.pop() ?? 1;
        s.push(d ? (s.pop() ?? 0) / d : 0);
        return true;
      }
      case 16: {
        const which = s.pop() ?? -1;
        const n = Math.max(0, Math.min(s.length, s.pop() ?? 0));
        const args = s.splice(s.length - n, n);
        if (which === 1) this.flex = [];
        else if (which === 2 && this.flex) this.flex.push([this.x, this.y]);
        else if (which === 0 && this.flex) {
          const f = this.flex;
          this.flex = null;
          if (f.length >= 7) {
            for (const i of [1, 4]) {
              this.push(f[i]![0], f[i]![1], false);
              this.push(f[i + 1]![0], f[i + 1]![1], false);
              this.push(f[i + 2]![0], f[i + 2]![1], true);
            }
          }
          this.ps = [this.y, this.x];
          return true;
        }
        this.ps = args.reverse();
        return true;
      }
      case 17:
        s.push(this.ps.pop() ?? 0);
        return true;
    }
    return false; // hints, setcurrentpoint (the pen is already there)
  }
}
