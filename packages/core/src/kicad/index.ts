import { arcFrom3Points } from "../arcs";
import { newEntityId, type Entity } from "../entities";
import { dist, type Point } from "../geometry";
import { joinEntitiesExact } from "../joinExplode";
import { straightSlot } from "../shapes";

/**
 * IO-02: the board outline of a KiCad `.kicad_pcb`, for enclosure panels and
 * jigs. `Edge.Cuts` graphics (board level and inside footprints) become exact
 * lines, arcs, circles and curves, joined where their ends meet within
 * 0.01 mm; drilled holes become circles and slotted
 * holes closed slot outlines on a `DRILLS` layer. KiCad's Y points
 * down and is flipped. Never throws: a failure comes back as `error`.
 */

export interface KicadImportResult {
  entities: Entity[];
  warnings: string[];
  error?: string;
}

export const OUTLINE_LAYER = "Edge.Cuts";
export const DRILL_LAYER = "DRILLS";

const MAX_CHARS = 100_000_000;
const MAX_NODES = 5_000_000;
const MAX_DEPTH = 100;
const MAX_ENTITIES = 100_000;
const MAX_COORD = 1e6;
const JOIN_MM = 0.01;

type Node = string | Node[];

/** KiCad's s-expressions: lists, bare atoms and quoted strings. */
function parse(text: string): Node[] | null {
  const root: Node[] = [];
  const stack: Node[][] = [root];
  let count = 0;
  let read = 0;
  const token = /\s*(?:(\()|(\))|"((?:[^"\\]|\\.)*)"|([^\s()"]+))/y;
  let m: RegExpExecArray | null;
  while ((m = token.exec(text))) {
    if (++count > MAX_NODES) return null;
    read = token.lastIndex;
    const top = stack[stack.length - 1];
    if (m[1]) {
      if (stack.length > MAX_DEPTH) return null;
      const list: Node[] = [];
      top.push(list);
      stack.push(list);
    } else if (m[2]) {
      if (stack.length === 1) return null;
      stack.pop();
    } else top.push(m[3] ?? m[4]);
  }
  // Anything but white space left over (an unterminated string) or an unclosed list means the file is cut off.
  return stack.length === 1 && !text.slice(read).trim() ? root : null;
}

const isList = (n: Node | undefined): n is Node[] => Array.isArray(n);
const child = (n: Node[], name: string): Node[] | undefined => n.find((c): c is Node[] => isList(c) && c[0] === name);
const number = (v: Node | undefined): number => {
  const x = typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(x) && Math.abs(x) < MAX_COORD ? x : NaN;
};
const xy = (n: Node[] | undefined): Point | null => {
  if (!n) return null;
  const p = { x: number(n[1]), y: number(n[2]) };
  return Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
};

/** A footprint's placement: rotate (degrees, counterclockwise on screen) then move, in KiCad's Y-down frame. */
type Place = (p: Point) => Point;

/** KiCad frame → drawing frame. `+ 0` so a zero stays positive. */
const up = (p: Point): Point => ({ x: p.x, y: -p.y + 0 });

export function importKicad(bytes: Uint8Array): KicadImportResult {
  const out: KicadImportResult = { entities: [], warnings: [] };
  const fail = (error: string): KicadImportResult => ({ entities: [], warnings: [error], error });
  if (bytes.length > MAX_CHARS) return fail("The board file is too large to read");
  const tree = parse(new TextDecoder().decode(bytes));
  const board = tree?.find((n): n is Node[] => isList(n) && n[0] === "kicad_pcb");
  if (!board) return fail("Not a KiCad board file (no complete (kicad_pcb ...) in it)");

  const outline: Entity[] = [];
  const drills: Entity[] = [];
  let unread = 0;
  const base = () => ({ id: newEntityId(), layer: OUTLINE_LAYER });
  const line = (a: Point, b: Point) => {
    if (dist(a, b) > 1e-9) outline.push({ ...base(), type: "line", a, b });
  };

  const graphic = (n: Node[], place: Place): void => {
    const layer = child(n, "layer")?.[1];
    if (layer !== OUTLINE_LAYER || outline.length >= MAX_ENTITIES) return;
    const at = (name: string): Point | null => {
      const p = xy(child(n, name));
      return p ? up(place(p)) : null;
    };
    const points = (): Point[] =>
      (child(n, "pts") ?? []).flatMap((c) => {
        const p = isList(c) && c[0] === "xy" ? xy(c) : null;
        return p ? [up(place(p))] : [];
      });
    switch (String(n[0]).slice(3)) {
      case "line": {
        const a = at("start");
        const b = at("end");
        if (a && b) return line(a, b);
        break;
      }
      case "rect": {
        const s = xy(child(n, "start"));
        const e = xy(child(n, "end"));
        if (!s || !e) break;
        const c = [s, { x: e.x, y: s.y }, e, { x: s.x, y: e.y }].map((p) => up(place(p)));
        c.forEach((p, i) => line(p, c[(i + 1) % 4]));
        return;
      }
      case "circle": {
        const center = at("center");
        const end = at("end");
        if (center && end && dist(center, end) > 1e-9) {
          outline.push({ ...base(), type: "circle", center, radius: dist(center, end) });
          return;
        }
        break;
      }
      case "arc": {
        let start = at("start");
        let mid = at("mid");
        let end = at("end");
        const angle = number(child(n, "angle")?.[1]);
        if (!mid && start && end && Number.isFinite(angle)) {
          // KiCad 5: `start` is the centre, `end` the first point, `angle` the sweep clockwise on screen.
          const center = start;
          const from = end;
          const turn = (deg: number): Point => {
            const t = (-deg * Math.PI) / 180;
            const dx = from.x - center.x;
            const dy = from.y - center.y;
            return { x: center.x + dx * Math.cos(t) - dy * Math.sin(t), y: center.y + dx * Math.sin(t) + dy * Math.cos(t) };
          };
          start = from;
          mid = turn(angle / 2);
          end = turn(angle);
        }
        const arc = start && mid && end ? arcFrom3Points(start, mid, end) : null;
        if (arc) {
          outline.push({ ...base(), type: "arc", ...arc });
          return;
        }
        break;
      }
      case "poly": {
        const p = points();
        if (p.length < 2) break;
        p.forEach((q, i) => line(q, p[(i + 1) % p.length]));
        return;
      }
      case "curve": {
        const p = points();
        if (p.length !== 4) break;
        outline.push({ ...base(), type: "spline", degree: 3, controlPoints: p, knots: [0, 0, 0, 0, 1, 1, 1, 1], closed: false });
        return;
      }
      default:
        return; // text and dimensions on the outline layer are not outline
    }
    unread++;
  };

  const hole = (at: Point, diameter: number) => {
    if (diameter > 0 && drills.length < MAX_ENTITIES) drills.push({ id: newEntityId(), layer: DRILL_LAYER, type: "circle", center: up(at), radius: diameter / 2 });
  };

  /** An oval drill `w` x `h` turned `degrees` counterclockwise; a height left out means a round hole. */
  const slot = (at: Point, w: number, h: number, degrees: number): boolean => {
    if (!(w > 0)) return false;
    const height = h > 0 ? h : w;
    const width = Math.min(w, height);
    const half = (Math.max(w, height) - width) / 2;
    if (half < 1e-9) {
      hole(at, width);
      return true;
    }
    const a = ((degrees + (height > w ? 90 : 0)) * Math.PI) / 180;
    const c = up(at);
    const d = { x: Math.cos(a) * half, y: Math.sin(a) * half };
    const shape = straightSlot({ x: c.x - d.x, y: c.y - d.y }, { x: c.x + d.x, y: c.y + d.y }, width);
    if (!shape || drills.length >= MAX_ENTITIES) return false;
    drills.push({ id: newEntityId(), layer: DRILL_LAYER, type: "polyline", ...shape, closed: true });
    return true;
  };

  for (const n of board) {
    if (!isList(n) || typeof n[0] !== "string") continue;
    if (n[0].startsWith("gr_")) graphic(n, (p) => p);
    else if (n[0] === "via") {
      const at = xy(child(n, "at"));
      if (at) hole(at, number(child(n, "drill")?.[1]));
    } else if (n[0] === "footprint" || n[0] === "module") {
      const at = child(n, "at");
      const origin = xy(at) ?? { x: 0, y: 0 };
      const angle = ((number(at?.[3]) || 0) * Math.PI) / 180;
      const place: Place = (p) => ({ x: origin.x + p.x * Math.cos(angle) + p.y * Math.sin(angle), y: origin.y - p.x * Math.sin(angle) + p.y * Math.cos(angle) });
      for (const g of n) {
        if (!isList(g) || typeof g[0] !== "string") continue;
        if (g[0].startsWith("fp_")) graphic(g, place);
        else if (g[0] === "pad") {
          const drill = child(g, "drill");
          const pos = xy(child(g, "at"));
          if (!drill || !pos) continue;
          // A pad's angle is its total orientation: KiCad already counts the footprint's turn in it.
          if (drill[1] !== "oval") hole(place(pos), number(drill[1]));
          else if (!slot(place(pos), number(drill[2]), number(drill[3]), number(child(g, "at")?.[3]) || 0)) unread++;
        }
      }
    }
  }

  // Join the outline where ends meet; shapes that stay alone are kept as they are.
  const joined = joinEntitiesExact(outline, JOIN_MM);
  const used = new Set(joined.flatMap((j) => j.replaced));
  out.entities = [...outline.filter((e) => !used.has(e.id)), ...joined.map((j) => ({ ...j.entity, id: newEntityId(), layer: OUTLINE_LAYER })), ...drills];
  if (unread) out.warnings.push(`${unread} shapes or slotted holes could not be read`);
  if (outline.length === 0) out.warnings.push("The board has no outline on Edge.Cuts");
  return out;
}
