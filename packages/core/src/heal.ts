import type { Entity, EntityId, LineEntity } from "./entities";
import { newEntityId } from "./entities";
import { surfaceOf } from "./modelling/sketchOf";
import { layerOf } from "./entities";
import type { Point } from "./geometry";
import { closestPointOnSegment, dist, distToSegment, reduceToHalfTurn } from "./geometry";
import type { SketchDocument } from "./document";
import type { Command } from "./commands";

/**
 * Finds and fixes endpoints that should meet but don't — open ends,
 * near-misses, T-junction gaps — in the drawing's line geometry. Healed
 * junctions are exactly where coincident constraints will belong once the
 * constraint solver (R2) lands.
 */

export interface HealOptions {
  /** World-unit distance below which two endpoints (or an endpoint and a segment) are considered "close". */
  linearEps: number;
  /** Degrees within which two lines are considered collinear, for the join-instead-of-merge fix. */
  angularEpsDeg: number;
  /** Consider endpoints on different layers for merging/joining. Off by default. */
  crossLayer: boolean;
}

export const DEFAULT_HEAL_OPTIONS: HealOptions = { linearEps: 0.5, angularEpsDeg: 2, crossLayer: false };

type Which = "a" | "b";

export type HealIssue =
  | {
      id: string;
      kind: "near-coincident";
      location: Point;
      endpoints: { entityId: EntityId; which: Which }[];
      /** True when the (exactly two) lines involved are also near-collinear — a join is offered alongside merge. */
      collinear: boolean;
    }
  | { id: string; kind: "dangling"; location: Point; entityId: EntityId; which: Which }
  | {
      id: string;
      kind: "t-junction";
      location: Point;
      danglingEntityId: EntityId;
      danglingWhich: Which;
      targetEntityId: EntityId;
      projected: Point;
    };

/** Every entity id this issue touches — for display and "fix selected" wiring. */
export function issueEntityIds(issue: HealIssue): EntityId[] {
  switch (issue.kind) {
    case "near-coincident":
      return [...new Set(issue.endpoints.map((e) => e.entityId))];
    case "dangling":
      return [issue.entityId];
    case "t-junction":
      return [issue.danglingEntityId, issue.targetEntityId];
  }
}

export function issueLabel(issue: HealIssue): string {
  switch (issue.kind) {
    case "near-coincident":
      return issue.collinear ? "Near-coincident (collinear)" : "Near-coincident endpoints";
    case "dangling":
      return "Dangling end";
    case "t-junction":
      return "T-junction gap";
  }
}

/* ------------------------------ scanning ------------------------------ */

interface EndpointRef {
  entityId: EntityId;
  which: Which;
  point: Point;
  layer: string;
  /** Sheet the line is on (undefined = model space); lines on different sheets never meet. */
  space: string | undefined;
}

/** A construction line without ends (xline/ray) has no endpoints to heal. */
const isSegment = (e: Entity): e is LineEntity => e.type === "line" && !e.infinite;

function lineEndpoints(doc: SketchDocument): EndpointRef[] {
  const out: EndpointRef[] = [];
  for (const e of doc.all()) {
    if (!isSegment(e)) continue;
    out.push({ entityId: e.id, which: "a", point: e.a, layer: layerOf(e), space: surfaceOf(e) });
    out.push({ entityId: e.id, which: "b", point: e.b, layer: layerOf(e), space: surfaceOf(e) });
  }
  return out;
}

function cellKey(p: Point, cell: number): string {
  return `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
}

/** Spatial hash of endpoints by grid cell (cell size = tolerance), for O(1) neighbor lookup instead of O(n^2). */
function buildHash(points: EndpointRef[], cell: number): Map<string, EndpointRef[]> {
  const map = new Map<string, EndpointRef[]>();
  for (const p of points) {
    const k = cellKey(p.point, cell);
    const bucket = map.get(k);
    if (bucket) bucket.push(p);
    else map.set(k, [p]);
  }
  return map;
}

function neighborCandidates(hash: Map<string, EndpointRef[]>, p: Point, cell: number): EndpointRef[] {
  const cx = Math.floor(p.x / cell);
  const cy = Math.floor(p.y / cell);
  const out: EndpointRef[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const bucket = hash.get(`${cx + dx},${cy + dy}`);
      if (bucket) out.push(...bucket);
    }
  }
  return out;
}

/** Minimal union-find over endpoint keys, used to cluster near-coincident endpoints. */
class UnionFind {
  private parent = new Map<string, string>();

  key(e: EndpointRef): string {
    return `${e.entityId}.${e.which}`;
  }

  private root(k: string): string {
    let cur = this.parent.get(k) ?? k;
    while (cur !== (this.parent.get(cur) ?? cur)) cur = this.parent.get(cur)!;
    this.parent.set(k, cur);
    return cur;
  }

  union(a: EndpointRef, b: EndpointRef): void {
    const ka = this.key(a);
    const kb = this.key(b);
    if (!this.parent.has(ka)) this.parent.set(ka, ka);
    if (!this.parent.has(kb)) this.parent.set(kb, kb);
    const ra = this.root(ka);
    const rb = this.root(kb);
    if (ra !== rb) this.parent.set(ra, rb);
  }

  has(k: string): boolean {
    return this.parent.has(k);
  }

  find(k: string): string {
    return this.root(k);
  }
}

function lineAngle(e: LineEntity): number {
  return Math.atan2(e.b.y - e.a.y, e.b.x - e.a.x);
}

function nearCollinear(a: number, b: number, epsDeg: number): boolean {
  return Math.abs(reduceToHalfTurn(a - b)) <= (epsDeg * Math.PI) / 180;
}

function centroid(points: Point[]): Point {
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / points.length, y: sy / points.length };
}

/**
 * Scans every line endpoint for issues: near-coincident clusters (via a
 * spatial hash + union-find), dangling ends, and T-junction gaps against
 * other segments' interiors.
 */
export function scanForIssues(doc: SketchDocument, opts: HealOptions): HealIssue[] {
  const eps = Math.max(opts.linearEps, 1e-9);
  const endpoints = lineEndpoints(doc);
  const hash = buildHash(endpoints, eps);
  const uf = new UnionFind();

  // Endpoints exactly shared with another line's endpoint are already joined — not issues.
  const exactGroups = new Map<string, EndpointRef[]>();
  for (const p of endpoints) {
    const k = `${p.point.x.toFixed(6)},${p.point.y.toFixed(6)}`;
    const bucket = exactGroups.get(k);
    if (bucket) bucket.push(p);
    else exactGroups.set(k, [p]);
  }
  const hasExactPartner = (p: EndpointRef): boolean => {
    const k = `${p.point.x.toFixed(6)},${p.point.y.toFixed(6)}`;
    return exactGroups.get(k)!.some((q) => q.entityId !== p.entityId && q.space === p.space);
  };

  for (const p of endpoints) {
    const joined = hasExactPartner(p);
    for (const q of neighborCandidates(hash, p.point, eps)) {
      if (q.entityId === p.entityId) continue; // a line's own two ends aren't a "joint"
      if (q.space !== p.space) continue;
      if (!opts.crossLayer && q.layer !== p.layer) continue;
      // Two corners that are each already joined are detail smaller than the tolerance (a finely
      // stepped curve), not a gap: merging them would crumple it.
      if (joined && hasExactPartner(q)) continue;
      const d = dist(p.point, q.point);
      if (d <= 1e-9 || d > eps) continue; // exactly coincident (fine) or too far
      uf.union(p, q);
    }
  }

  const clusters = new Map<string, EndpointRef[]>();
  for (const p of endpoints) {
    const k = uf.key(p);
    if (!uf.has(k)) continue;
    const root = uf.find(k);
    const bucket = clusters.get(root);
    if (bucket) bucket.push(p);
    else clusters.set(root, [p]);
  }

  const issues: HealIssue[] = [];
  const clustered = new Set<string>();
  for (const [root, group] of clusters) {
    for (const p of group) clustered.add(uf.key(p));
    const entityIds = [...new Set(group.map((g) => g.entityId))];
    let collinear = false;
    if (entityIds.length === 2) {
      const [e1, e2] = entityIds.map((id) => doc.get(id));
      if (e1?.type === "line" && e2?.type === "line") {
        collinear = nearCollinear(lineAngle(e1), lineAngle(e2), opts.angularEpsDeg);
      }
    }
    issues.push({
      id: `nc:${root}`,
      kind: "near-coincident",
      location: centroid(group.map((g) => g.point)),
      endpoints: group.map((g) => ({ entityId: g.entityId, which: g.which })),
      collinear,
    });
  }

  for (const p of endpoints) {
    const key = uf.key(p);
    if (clustered.has(key)) continue;
    if (hasExactPartner(p)) continue;

    let junction: { target: Entity; projected: Point } | null = null;
    for (const other of doc.all()) {
      if (!isSegment(other) || other.id === p.entityId || surfaceOf(other) !== p.space) continue;
      if (!opts.crossLayer && layerOf(other) !== p.layer) continue;
      const cp = closestPointOnSegment(p.point, other.a, other.b);
      // Close to one of the segment's own ends -> that's an endpoint case, not an interior T-junction.
      if (dist(cp, other.a) <= eps || dist(cp, other.b) <= eps) continue;
      if (distToSegment(p.point, other.a, other.b) <= eps) {
        junction = { target: other, projected: cp };
        break;
      }
    }

    if (junction) {
      issues.push({
        id: `tj:${key}`,
        kind: "t-junction",
        location: p.point,
        danglingEntityId: p.entityId,
        danglingWhich: p.which,
        targetEntityId: junction.target.id,
        projected: junction.projected,
      });
    } else {
      issues.push({ id: `dn:${key}`, kind: "dangling", location: p.point, entityId: p.entityId, which: p.which });
    }
  }

  return issues;
}

/* ------------------------------- fixing -------------------------------- */

/** What the fixes read: the document, or the document as the fixes before this one leave it. */
type LineSource = { get(id: EntityId): Entity | undefined };
type EndRef = { entityId: EntityId; which: Which };

function fixMerge(src: LineSource, endpoints: EndRef[], at: Point): Command[] {
  const commands: Command[] = [];
  for (const id of new Set(endpoints.map((e) => e.entityId))) {
    const entity = src.get(id);
    if (!entity || entity.type !== "line") continue;
    const updated: LineEntity = { ...entity };
    for (const ep of endpoints) if (ep.entityId === id) updated[ep.which] = at;
    // Also a sliver with both ends in the cluster: it has nowhere left to go.
    if (dist(updated.a, updated.b) < 1e-9) commands.push({ type: "delete-entities", ids: [id] });
    else commands.push({ type: "update-entity", entity: updated });
  }
  return commands;
}

const farEnd = (which: Which): Which => (which === "a" ? "b" : "a");

/** Two collinear, near-touching lines as a single line spanning their far ends; null when they don't continue each other. */
function joinedLine(src: LineSource, endpoints: EndRef[]): { line: LineEntity; from: [EndRef, EndRef] } | null {
  if (endpoints.length !== 2 || endpoints[0].entityId === endpoints[1].entityId) return null;
  const [p, q] = endpoints;
  const e1 = src.get(p.entityId);
  const e2 = src.get(q.entityId);
  if (e1?.type !== "line" || e2?.type !== "line") return null;
  const far1 = e1[farEnd(p.which)];
  const far2 = e2[farEnd(q.which)];
  // Lines lying on top of each other leave the joint the same way: joining their far ends would erase both.
  const near1 = e1[p.which];
  const near2 = e2[q.which];
  if ((far1.x - near1.x) * (far2.x - near2.x) + (far1.y - near1.y) * (far2.y - near2.y) >= 0) return null;
  return {
    line: { ...e1, id: newEntityId(), a: far1, b: far2 },
    from: [
      { entityId: p.entityId, which: farEnd(p.which) },
      { entityId: q.entityId, which: farEnd(q.which) },
    ],
  };
}

/** Commands to fix one issue. Dangling ends with nothing nearby have no automatic fix (empty array). */
export function fixIssue(doc: SketchDocument, issue: HealIssue, joinCollinear: boolean): Command[] {
  return fixAllIssues(doc, [issue], joinCollinear);
}

/**
 * Commands to fix every issue, meant to be wrapped in one `batch` command for a single-step undo.
 * One line can be in several issues (both its ends, or two ends landing on it), so each fix works
 * on what the earlier ones left, and follows a line that was joined or split to its replacement.
 */
export function fixAllIssues(doc: SketchDocument, issues: HealIssue[], joinCollinear: boolean): Command[] {
  const commands: Command[] = [];
  const changed = new Map<EntityId, Entity | undefined>();
  const src: LineSource = { get: (id) => (changed.has(id) ? changed.get(id) : doc.get(id)) };
  /** `id.which` of a replaced line -> the same end on its replacement. */
  const movedEnds = new Map<string, EndRef>();
  const pieces = new Map<EntityId, EntityId[]>();

  const emit = (list: Command[]) => {
    for (const c of list) {
      commands.push(c);
      if (c.type === "delete-entities") for (const id of c.ids) changed.set(id, undefined);
      else if (c.type === "update-entity" || c.type === "add-entity") changed.set(c.entity.id, c.entity);
    }
  };
  const key = (e: EndRef) => `${e.entityId}.${e.which}`;
  const currentEnd = (e: EndRef): EndRef => {
    let cur = e;
    for (let next = movedEnds.get(key(cur)); next; next = movedEnds.get(key(cur))) cur = next;
    return cur;
  };
  const currentLines = (id: EntityId): LineEntity[] => {
    const parts = pieces.get(id);
    if (parts) return parts.flatMap(currentLines);
    const e = src.get(id);
    return e?.type === "line" ? [e] : [];
  };

  for (const issue of issues) {
    if (issue.kind === "near-coincident") {
      const endpoints = issue.endpoints.map(currentEnd);
      const joined = issue.collinear && joinCollinear ? joinedLine(src, endpoints) : null;
      if (!joined) {
        emit(fixMerge(src, endpoints, issue.location));
        continue;
      }
      const ids = joined.from.map((e) => e.entityId);
      emit([
        { type: "delete-entities", ids },
        { type: "add-entity", entity: joined.line },
      ]);
      movedEnds.set(key(joined.from[0]), { entityId: joined.line.id, which: "a" });
      movedEnds.set(key(joined.from[1]), { entityId: joined.line.id, which: "b" });
      for (const id of ids) pieces.set(id, [joined.line.id]);
    } else if (issue.kind === "t-junction") {
      const end = currentEnd({ entityId: issue.danglingEntityId, which: issue.danglingWhich });
      const dangling = src.get(end.entityId);
      const at = issue.projected;
      const target = currentLines(issue.targetEntityId)
        .filter((l) => l.id !== end.entityId)
        .sort((l, m) => distToSegment(at, l.a, l.b) - distToSegment(at, m.a, m.b))[0];
      if (dangling?.type !== "line" || !target) continue;
      emit(fixMerge(src, [end], at));
      // Another end already split the line right here: meeting it is enough.
      if (dist(at, target.a) < 1e-9 || dist(at, target.b) < 1e-9) continue;
      const { name, ...style } = target;
      const first: LineEntity = { ...style, ...(name === undefined ? {} : { name }), id: newEntityId(), b: at };
      const second: LineEntity = { ...style, id: newEntityId(), a: at };
      emit([
        { type: "delete-entities", ids: [target.id] },
        { type: "add-entity", entity: first },
        { type: "add-entity", entity: second },
      ]);
      movedEnds.set(`${target.id}.a`, { entityId: first.id, which: "a" });
      movedEnds.set(`${target.id}.b`, { entityId: second.id, which: "b" });
      pieces.set(target.id, [first.id, second.id]);
    }
  }
  return commands;
}
