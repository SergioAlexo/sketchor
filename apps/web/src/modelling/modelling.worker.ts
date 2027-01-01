import type { ExtrudeSpec } from "@sketchor/core";
import occtimportjs from "../../vendor/occt-import-js/occt-import-js.mjs";
import wasmUrl from "../../vendor/occt-import-js/occt-import-js.wasm?url";
import { buildModel } from "../model3d/buildModel";
import { modelArrays, type Model3D, type OcctResult } from "../model3d/types";

/**
 * The modelling worker (docs/modelling-plan.md, sections 5 and 9): the same OpenCascade module that reads STEP files, kept
 * apart from the import pool so that building a part never waits behind a big file. It holds nothing between requests yet.
 */

export type BuildRequest = { id: number; specs: ExtrudeSpec[] } & ({ want: "model"; name: string; key: string } | { want: "step" });

export type BuildResponse = { id: number; ok: true; model: Model3D } | { id: number; ok: true; step: string } | { id: number; ok: false; error: string };

/** The functions of native/occt-import-js-build/modeller. None throws: a failure comes back as `error`. */
interface Modeller {
  ModelExtrude(spec: ExtrudeSpec): { id: number; error?: string };
  ModelCombine(operation: "join" | "cut" | "intersect", first: number, second: number): { id: number; error?: string };
  ModelDescribe(id: number): { valid: boolean; box: number[]; error?: string };
  ModelMesh(id: number, linear: number, angular: number): { meshes: NonNullable<OcctResult["meshes"]>; error?: string };
  ModelStep(id: number): { step: string; error?: string };
  ModelRelease(id: number): void;
}

let loading: Promise<Modeller> | null = null;

function modeller(): Promise<Modeller> {
  loading ??= occtimportjs({ locateFile: () => new URL(wasmUrl, self.location.href).href }) as Promise<Modeller>;
  return loading;
}

function checked<T extends { error?: string }>(result: T): T {
  if (result.error) throw new Error(result.error);
  return result;
}

async function build(req: BuildRequest): Promise<BuildResponse> {
  const occ = await modeller();
  const made: number[] = [];
  const keep = (r: { id: number; error?: string }): number => {
    made.push(checked(r).id);
    return r.id;
  };
  try {
    let id = keep(occ.ModelExtrude(req.specs[0]));
    for (const spec of req.specs.slice(1)) id = keep(occ.ModelCombine("join", id, keep(occ.ModelExtrude(spec))));
    if (req.want === "step") return { id: req.id, ok: true, step: checked(occ.ModelStep(id)).step };
    const about = checked(occ.ModelDescribe(id));
    if (!about.valid) throw new Error("the result is not a valid solid");
    const [x0, y0, z0, x1, y1, z1] = about.box;
    const size = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    const { meshes } = checked(occ.ModelMesh(id, Math.max(size * 0.0005, 0.001), 0.25));
    meshes.forEach((m, i) => (m.name = meshes.length > 1 ? `${req.name} ${i + 1}` : req.name));
    const root = { name: req.name, meshes: meshes.map((_, i) => i), children: [] };
    const model = buildModel({ success: true, root, meshes } as OcctResult, req.name, req.key, "part");
    return { id: req.id, ok: true, model };
  } finally {
    for (const id of made) occ.ModelRelease(id);
  }
}

self.onmessage = (ev: MessageEvent<BuildRequest>) => {
  const { id } = ev.data;
  build(ev.data).then(
    (answer) => self.postMessage(answer, { transfer: "model" in answer ? modelArrays(answer.model).map((a) => a.buffer as ArrayBuffer) : [] }),
    (err: Error) => self.postMessage({ id, ok: false, error: err?.message ?? String(err) } satisfies BuildResponse),
  );
};
