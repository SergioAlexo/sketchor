import type { PlaneFrame } from "./planes";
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

/** Extrude as the modelling engine takes it (`ModelExtrude`). */
export interface ExtrudeSpec {
  /** Origin, x direction and normal of the sketch plane. */
  frame: number[];
  /** The feature's id: the first part of every face name. */
  name: string;
  from: number;
  to: number;
  regions: ProfileCurve[][][];
}

/** The regions of one sketch that a feature uses, as its script hands them around. */
export interface SketchPiece {
  frame: PlaneFrame;
  /** See `separateNeighbours`. */
  groups: ProfileCurve[][][][];
}

export const sketchPiece = (regions: readonly ProfileRegion[], frame: PlaneFrame): SketchPiece => ({ frame: [...frame], groups: separateNeighbours(regions).map((group) => group.map((r) => r.loops)) });

/** What to extrude between two heights over the sketch; the bodies of all specs joined are the piece. */
export function extrudeSpecs(piece: SketchPiece, from: number, to: number, feature = "f1"): ExtrudeSpec[] {
  return piece.groups.map((regions) => ({ frame: piece.frame, name: feature, from: Math.min(from, to), to: Math.max(from, to), regions }));
}

/** Thinner than this the engine cannot tell the two ends apart. */
export const MIN_DEPTH = 1e-4;
export const MAX_DEPTH = 1e6;

export const EXTRUDE_MESSAGES = {
  depth: "The depth must be a number other than zero.",
  regions: "Choose at least one closed region.",
  target: "Click on the part to say where it ends.",
} as const;
