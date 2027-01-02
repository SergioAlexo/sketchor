import { profileRegions, type Entity, type PartInput, type ProfileRegion } from "@sketchor/core";
import occtimportjs from "../../vendor/occt-import-js/occt-import-js.mjs";
import wasmUrl from "../../vendor/occt-import-js/occt-import-js.wasm?url";
import { buildModel } from "../model3d/buildModel";
import { modelArrays, type Model3D, type OcctResult } from "../model3d/types";
import { checked, PartBuilder, type Engine, type FeatureState } from "./solids";

/**
 * The modelling worker (docs/modelling-plan.md, section 5): the same OpenCascade module that reads STEP files, kept apart from
 * the import pool because the solids live inside it between requests.
 */

export interface PartRequest {
  id: number;
  input: PartInput;
  rollback: string | null;
  /** What the part is called in an exported file. */
  name: string;
  /** Keys of features that stopped the engine before; they are not tried again. */
  broken: string[];
  /** `model`: triangles to show, left out when the part is still the one with the key `have`. */
  want: { what: "model"; have: string | null } | { what: "step" };
}

export type PartResponse =
  /** A feature is about to be built: should the engine stop now, this is the one to blame. */
  | { id: number; starting: string }
  | { id: number; overtaken: true }
  | { id: number; states: FeatureState[]; key: string | null; model?: Model3D; step?: string }
  /** The engine threw: this worker is of no more use. */
  | { id: number; crashed: string };

let loading: Promise<{ engine: Engine; builder: PartBuilder }> | null = null;

function start(): Promise<{ engine: Engine; builder: PartBuilder }> {
  loading ??= (occtimportjs({ locateFile: () => new URL(wasmUrl, self.location.href).href }) as Promise<Engine>).then((engine) => ({ engine, builder: new PartBuilder(engine) }));
  return loading;
}

/** The newest request for triangles; an older one gives up before its next feature. */
let newest = 0;

/** Finding the regions of a big sketch takes longer than a small edit to the list may: the last answer is kept. */
let lastRegions: { of: string; regions: ProfileRegion[] | null } | null = null;
function regionsOf(entities: Entity[]): ProfileRegion[] | null {
  const of = JSON.stringify(entities);
  if (lastRegions?.of !== of) lastRegions = { of, regions: profileRegions(entities) };
  return lastRegions.regions;
}

async function answer(req: PartRequest): Promise<PartResponse> {
  const { id, want } = req;
  const { engine, builder } = await start();
  const overtaken = async (): Promise<boolean> => {
    // Lets the messages that have come in meanwhile be read.
    await new Promise((done) => setTimeout(done, 0));
    return want.what === "model" && newest !== id;
  };
  if (await overtaken()) return { id, overtaken: true };
  const starting = (key: string): void => self.postMessage({ id, starting: key } satisfies PartResponse);
  const part = await builder.build(req.input, req.rollback, { starting, broken: req.broken, overtaken, regionsOf });
  if (!part) return { id, overtaken: true };
  const { states, solid } = part;
  if (!solid) return { id, states, key: null };
  if (want.what === "step") return { id, states, key: solid.key, step: checked(engine.ModelStep(solid.id)).step };
  if (want.have === solid.key) return { id, states, key: solid.key };
  if (await overtaken()) return { id, overtaken: true };

  const [x0, y0, z0, x1, y1, z1] = solid.box;
  const size = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  starting(solid.key);
  const { meshes } = checked(engine.ModelMesh(solid.id, Math.max(size * 0.0005, 0.001), 0.25));
  meshes.forEach((m, i) => (m.name = meshes.length > 1 ? `${req.name} ${i + 1}` : req.name));
  const root = { name: req.name, meshes: meshes.map((_, i) => i), children: [] };
  return { id, states, key: solid.key, model: buildModel({ success: true, root, meshes } as OcctResult, req.name, `part:${solid.key}`, "part") };
}

let queue: Promise<void> = Promise.resolve();

self.onmessage = (ev: MessageEvent<PartRequest>) => {
  const req = ev.data;
  if (req.want.what === "model") newest = req.id;
  queue = queue.then(() =>
    answer(req).then(
      (r) => self.postMessage(r, { transfer: "model" in r && r.model ? modelArrays(r.model).map((a) => a.buffer as ArrayBuffer) : [] }),
      (err: Error) => self.postMessage({ id: req.id, crashed: err?.message ?? String(err) } satisfies PartResponse),
    ),
  );
};
