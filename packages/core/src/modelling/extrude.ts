import type { ProfileCurve, ProfileRegion } from "./profile";

/**
 * Regions that share a curve would become solids that only touch, so they are extruded apart and then joined. Each group returned
 * holds regions that do not touch one another, and one join per further group makes a single body of them all: two
 * halves need one join, and so do fifty pairs of halves.
 */
export function separateNeighbours(regions: readonly ProfileRegion[]): ProfileRegion[][] {
  const groups: { regions: ProfileRegion[]; curves: Set<string> }[] = [];
  for (const region of regions) {
    const names = region.loops.flat().map((c) => c.name);
    let group = groups.find((g) => !names.some((n) => g.curves.has(n)));
    if (!group) groups.push((group = { regions: [], curves: new Set() }));
    group.regions.push(region);
    names.forEach((n) => group.curves.add(n));
  }
  return groups.map((g) => g.regions);
}

/** Extrude as the modelling engine takes it (`ModelExtrude`). Pure, so the rules about direction and depth are testable without it. */
export interface ExtrudeSpec {
  /** Origin, x direction and normal of the sketch plane. */
  frame: number[];
  /** The feature's id: the first part of every face name. */
  name: string;
  from: number;
  to: number;
  regions: ProfileCurve[][][];
}

/** The XY plane, where every sketch lies until MD-04. */
export const XY_FRAME: readonly number[] = [0, 0, 0, 1, 0, 0, 0, 0, 1];

export interface ExtrudeInput {
  /** mm; a negative depth goes the other way. */
  depth: number;
  symmetric?: boolean;
  flip?: boolean;
}

/** Thinner than this the engine cannot tell the two ends apart. */
export const MIN_DEPTH = 1e-4;
export const MAX_DEPTH = 1e6;

export const EXTRUDE_MESSAGES = {
  depth: "The depth must be a number other than zero.",
  regions: "Choose at least one closed region.",
} as const;

/** What to extrude; the bodies of all specs joined are the part. */
export function extrudeSpec(regions: readonly ProfileRegion[], input: ExtrudeInput, feature = "f1"): { specs: ExtrudeSpec[] } | { error: string } {
  const depth = Math.abs(input.depth);
  if (!Number.isFinite(depth) || depth < MIN_DEPTH || depth > MAX_DEPTH) return { error: EXTRUDE_MESSAGES.depth };
  if (regions.length === 0) return { error: EXTRUDE_MESSAGES.regions };
  const down = input.depth < 0 !== (input.flip ?? false);
  const [from, to] = input.symmetric ? [-depth / 2, depth / 2] : down ? [-depth, 0] : [0, depth];
  return { specs: separateNeighbours(regions).map((group) => ({ frame: [...XY_FRAME], name: feature, from, to, regions: group.map((r) => r.loops) })) };
}
