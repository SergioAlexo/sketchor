import { engineRefused, FEATURE_MESSAGES, planPart, type ExtrudeSpec, type FeaturePlan, type FeatureStatus, type PartInput } from "@sketchor/core";
import type { OcctResult } from "../model3d/types";

/**
 * Builds the part of a feature list with the modelling engine and keeps the solid after every feature, so that an edit starts
 * again at the first feature that changed and undo is usually instant (docs/modelling-plan.md, section 5). Runs in the
 * worker; apart from it so that it can be tested with the real engine.
 */

/** The functions of native/occt-import-js-build/modeller. None throws on purpose: a failure comes back as `error`. */
export interface Engine {
  ModelExtrude(spec: ExtrudeSpec): { id: number; error?: string };
  ModelCombine(operation: "join" | "cut" | "intersect", first: number, second: number): { id: number; error?: string };
  ModelDescribe(id: number): { valid: boolean; box: number[]; error?: string };
  ModelMesh(id: number, linear: number, angular: number): { meshes: NonNullable<OcctResult["meshes"]>; error?: string };
  ModelStep(id: number): { step: string; error?: string };
  ModelRelease(id: number): void;
}

/** The engine said no. Anything else thrown means its memory can no longer be trusted. */
export class EngineRefusal extends Error {}

export function checked<T extends { error?: string }>(result: T): T {
  if (result.error) throw new EngineRefusal(result.error);
  return result;
}

export interface FeatureState {
  id: string;
  status: FeatureStatus;
  error?: string;
}

export interface BuiltPart {
  states: FeatureState[];
  /** The last feature that gave a solid; null when there is no part. */
  solid: { key: string; id: number; box: number[] } | null;
}

interface Kept {
  solid?: { id: number; box: number[] };
  error?: string;
}

/** Solids kept beyond those of the part just built: what undo, the rollback bar and the other tabs come back to. */
const SPARE = 40;

export class PartBuilder {
  /** By feature key, least recently used first. */
  private kept = new Map<string, Kept>();

  constructor(private readonly engine: Engine) {}

  get count(): number {
    return [...this.kept.values()].filter((k) => k.solid).length;
  }

  /**
   * `starting` hears the key of each feature before the engine is asked to build it; `broken` holds keys that stopped the engine
   * before. Null when `overtaken` says, between two features, that a newer request is waiting.
   */
  async build(
    input: PartInput,
    rollback: string | null,
    { starting = () => undefined, broken = [], overtaken = () => Promise.resolve(false), regionsOf }: { starting?: (key: string) => void; broken?: readonly string[]; overtaken?: () => Promise<boolean>; regionsOf?: Parameters<typeof planPart>[2] } = {},
  ): Promise<BuiltPart | null> {
    const plans = planPart(input, rollback, regionsOf);
    const states: FeatureState[] = [];
    const used = new Set<string>();
    let solid: BuiltPart["solid"] = null;
    for (const plan of plans) {
      const state: FeatureState = { id: plan.id, status: plan.status, ...(plan.error ? { error: plan.error } : {}) };
      states.push(state);
      const { key, specs } = plan;
      if (!key || !specs) continue;
      let result = this.kept.get(key);
      if (!result) {
        if (await overtaken()) return null;
        if (broken.includes(key)) result = { error: FEATURE_MESSAGES.engineStopped };
        else {
          starting(key);
          result = this.make({ ...plan, specs }, solid?.id ?? null);
        }
      }
      // Back in at the end: the most recently used.
      this.kept.delete(key);
      this.kept.set(key, result);
      used.add(key);
      if (result.solid) solid = { key, ...result.solid };
      else {
        state.status = "failed";
        state.error = result.error;
      }
    }
    this.forget(used);
    return { states, solid };
  }

  private make(plan: FeaturePlan & { specs: ExtrudeSpec[] }, before: number | null): Kept {
    const made: number[] = [];
    const keep = (r: { id: number; error?: string }): number => {
      made.push(checked(r).id);
      return r.id;
    };
    try {
      let id = before;
      for (const spec of plan.specs) {
        const body = keep(this.engine.ModelExtrude(spec));
        id = id === null ? body : keep(this.engine.ModelCombine("join", id, body));
      }
      if (id === null) throw new EngineRefusal("nothing to build");
      const about = checked(this.engine.ModelDescribe(id));
      if (!about.valid) throw new EngineRefusal("the result is not a valid solid");
      made.splice(made.indexOf(id), 1);
      return { solid: { id, box: about.box } };
    } catch (err) {
      if (!(err instanceof EngineRefusal)) throw err;
      return engineRefused(err.message);
    } finally {
      for (const id of made) this.engine.ModelRelease(id);
    }
  }

  private forget(used: ReadonlySet<string>): void {
    let spare = [...this.kept.keys()].filter((k) => !used.has(k));
    spare = spare.slice(0, Math.max(0, spare.length - SPARE));
    for (const key of spare) {
      const { solid } = this.kept.get(key)!;
      if (solid) this.engine.ModelRelease(solid.id);
      this.kept.delete(key);
    }
  }
}
