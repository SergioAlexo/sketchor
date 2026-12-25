import type { StrokeBlock, StrokeBuffers } from "./strokeBuffers";
import { STROKE_WORDS, type StrokeGeometry } from "./strokeWriter";
import type { WorldRect } from "./cull";

/**
 * Where the blocks of {@link StrokeBuffers} are in the GPU's buffers, and what has to be sent after an edit: the new
 * blocks, into room left by old ones. Draw calls name their instances, so blocks may lie anywhere. No WebGPU here;
 * the buffers are behind {@link StrokeSink}.
 */
export interface StrokeSink {
  /** New, empty buffers with room for this many instances (and as many colours) and edge records; throws when that is too much. */
  resize(instances: number, edges: number): void;
  instances(at: number, data: Uint32Array<ArrayBuffer>): void;
  colors(at: number, data: Uint32Array<ArrayBuffer>): void;
  edges(at: number, data: Int32Array<ArrayBuffer>): void;
}

/** RGBA8 per instance, 0 for what the canvas draws itself this frame. */
export interface StrokeColors {
  /** Changes when the colours of a block may have, besides the block itself. */
  key: (block: StrokeBlock) => string;
  fill: (out: Uint32Array, block: StrokeBlock) => void;
}

/** First-fit allocation of ranges. */
export class RangeHeap {
  private free: { at: number; size: number }[];
  constructor(readonly size: number) {
    this.free = size > 0 ? [{ at: 0, size }] : [];
  }
  /** Where `size` fits, or -1. */
  take(size: number): number {
    if (size === 0) return 0;
    const k = this.free.findIndex((r) => r.size >= size);
    if (k < 0) return -1;
    const r = this.free[k];
    const at = r.at;
    r.at += size;
    r.size -= size;
    if (r.size === 0) this.free.splice(k, 1);
    return at;
  }
  give(at: number, size: number): void {
    if (size === 0) return;
    let k = this.free.findIndex((r) => r.at > at);
    if (k < 0) k = this.free.length;
    this.free.splice(k, 0, { at, size });
    const next = this.free[k + 1];
    if (next && at + size === next.at) {
      this.free[k].size += next.size;
      this.free.splice(k + 1, 1);
    }
    const prev = this.free[k - 1];
    if (prev && prev.at + prev.size === at) {
      prev.size += this.free[k].size;
      this.free.splice(k, 1);
    }
  }
}

interface Place {
  at: number;
  edgeAt: number;
  look: object | null;
  key: string;
}

/** Room for growth when the buffers are made anew. */
const roomFor = (n: number, spare: number): number => Math.ceil(n * 1.25) + spare;

export class StrokeMemory {
  private readonly places = new Map<StrokeGeometry, Place>();
  private instances = new RangeHeap(0);
  private edges = new RangeHeap(0);

  constructor(private readonly sink: StrokeSink) {}

  /** Brings the buffers up to `b` in these colours. */
  sync(b: StrokeBuffers, colors: StrokeColors): void {
    const live = new Set(b.blocks.map((x) => x.geo));
    for (const [geo, p] of this.places) {
      if (live.has(geo)) continue;
      this.places.delete(geo);
      this.instances.give(p.at, geo.count);
      this.edges.give(p.edgeAt, geo.edges.length / 4);
    }
    const tooBig = this.instances.size > 4 * roomFor(b.count, 4096) || this.edges.size > 4 * roomFor(b.edgeCount, 4096);
    if (tooBig || !this.placeAll(b)) {
      this.places.clear();
      const n = roomFor(b.count, 16384), m = roomFor(b.edgeCount, 1024);
      this.instances = new RangeHeap(0);
      this.edges = new RangeHeap(0);
      this.sink.resize(n, m);
      this.instances = new RangeHeap(n);
      this.edges = new RangeHeap(m);
      this.placeAll(b);
    }
    for (const x of b.blocks) {
      const p = this.places.get(x.geo)!;
      const key = colors.key(x);
      if ((p.look === x.look && p.key === key) || x.geo.count === 0) continue;
      const out = new Uint32Array(x.geo.count);
      colors.fill(out, x);
      this.sink.colors(p.at, out);
      p.look = x.look;
      p.key = key;
    }
  }

  private placeAll(b: StrokeBuffers): boolean {
    for (const { geo } of b.blocks) {
      if (this.places.has(geo)) continue;
      const at = this.instances.take(geo.count);
      if (at < 0) return false;
      const edgeAt = this.edges.take(geo.edges.length / 4);
      if (edgeAt < 0) {
        this.instances.give(at, geo.count);
        return false;
      }
      this.places.set(geo, { at, edgeAt, look: null, key: "" });
      if (geo.count > 0) this.sink.instances(at, placed(geo, edgeAt));
      if (geo.edges.length > 0) this.sink.edges(edgeAt, geo.edges);
    }
    return true;
  }

  /** The runs of instances to draw for one stage: what of it is in the rectangle and shows at this zoom, neighbours merged. */
  runs(b: StrokeBuffers, stage: number, r: WorldRect, scale: number): { first: number; count: number }[] {
    const out: { first: number; count: number }[] = [];
    for (const { geo } of b.blocks) {
      const at = this.places.get(geo)!.at;
      for (const c of geo.chunks) {
        if (c.stage !== stage || scale < c.minScale || c.maxX < r.minX || c.minX > r.maxX || c.maxY < r.minY || c.minY > r.maxY) continue;
        const last = out[out.length - 1];
        if (last && last.first + last.count === at + c.first) last.count += c.count;
        else out.push({ first: at + c.first, count: c.count });
      }
    }
    return out;
  }
}

/** The instances with their areas pointing at where the block's edge records went. */
function placed(geo: StrokeGeometry, edgeAt: number): Uint32Array<ArrayBuffer> {
  if (edgeAt === 0 || geo.areas.length === 0) return geo.data;
  const data = geo.data.slice();
  const f = new Float32Array(data.buffer);
  for (const k of geo.areas) f[k * STROKE_WORDS + 6] += edgeAt;
  return data;
}
