import { annotationViewOf, CommandBus, displayListOf, transformed } from "@sketchor/core";
import { render, type RenderUiState } from "../src/viewport/renderer";
import type { View } from "../src/viewport/view";
import { dots, hatched, mixed, type Scene } from "./scenes";

const q = new URLSearchParams(location.search);
const W = 1920;
const H = 1080;
const FRAMES = Number(q.get("frames") ?? 40);

const idleUi = (): RenderUiState => ({
  selection: new Set(), preview: [], snap: null, trackingRay: null, trackRays: [], acquiredPoints: [], relativeZero: null, constraintGlyphs: [], moveOffset: null,
  measurement: null, pinnedMeasurements: [], hiddenLayers: new Set(), lockedLayers: new Set(), referenceEdgeId: null, hoverId: null, transformPreview: null, healMarkers: [],
  duplicateMarkers: [], crossingMarkers: [], pluginMarkers: [], groupHandle: null, gripPreview: [], profileEnds: null, boxSelect: null, freeSelect: null, closedRegions: [],
  fmtLength: String, fmtArea: String,
});

const canvas = document.getElementById("c") as HTMLCanvasElement;
canvas.width = W;
canvas.height = H;
const ctx = canvas.getContext("2d")!;
const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
const probe = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
/** Resolves once everything drawn so far is really on the canvas. Reads a copy: reading the canvas itself would change how it is drawn. */
const finished = async (): Promise<void> => {
  await frame();
  probe.drawImage(canvas, 0, 0, 1, 1);
  probe.getImageData(0, 0, 1, 1);
};
const median = (a: number[]) => a.slice().sort((x, y) => x - y)[a.length >> 1];

const scenes: Record<string, (n: number) => Scene> = {
  mixed: (n) => mixed(n, 1),
  runs: (n) => mixed(n, 500),
  dashed: (n) => mixed(n, 500, 1),
  dots: (n) => dots(n),
  hatched: (n) => hatched(n),
};

function viewOf(scene: Scene, factor: number, i: number): View {
  const scale = Math.min(W / scene.width, H / scene.height) * 0.95 * factor;
  return { scale, ox: W / 2 - (scene.width / 2) * scale + i * 3, oy: H / 2 + (scene.height / 2) * scale + i * 2 };
}

const zooms: Record<string, number> = { fit: 1, mid: 5, close: 25 };
const rows: unknown[] = [];

/** ?edit=move|recolor|append|delete: change the drawing before every frame, the way a user's edit does. */
const edits: Record<string, (s: Scene, i: number) => void> = {
  move: ({ doc }, i) => {
    const e = doc.get(`e${(i * 7919) % doc.all().length}`);
    if (e) doc._put(transformed(e, { x: 0, y: 0 }, 5, 3, 0, 1));
  },
  recolor: ({ doc }, i) => {
    const e = doc.get(`e${(i * 7919) % doc.all().length}`);
    if (e) doc._put({ ...e, color: i % 2 ? "#ff0000" : "#00ff00" });
  },
  append: ({ doc, width, height }, i) => doc._put({ id: `new${i}`, type: "line", a: { x: i * 5, y: 0 }, b: { x: width - i * 5, y: height } }),
  delete: ({ doc }, i) => doc._remove(`e${i * 13}`),
};
const edit = edits[q.get("edit") ?? ""];

let gpuState: () => string = () => "";

async function run(): Promise<void> {
  const list = (k: string, d: string) => (q.get(k) ?? d).split(",");
  for (const kind of list("kinds", "mixed,runs")) {
    for (const n of list("n", "10000,50000,200000").map(Number)) {
      const scene = scenes[kind](n);
      new CommandBus(scene.doc); // makes the document the active one for linetypes and blocks
      for (const zoom of list("zoom", "fit,mid,close")) {
        const js: number[] = [];
        const gaps: number[] = [];
        let last = 0;
        let start = 0;
        for (let i = 0; i < FRAMES + 10; i++) {
          const now = await frame();
          if (edit) edit(scene, i);
          const t0 = performance.now();
          render(ctx, W, H, viewOf(scene, zooms[zoom] * (1 + (i % 7) * 0.01), i), scene.doc, idleUi());
          if (i === 9) {
            await finished();
            start = performance.now();
          }
          if (i >= 10) {
            js.push(performance.now() - t0);
            gaps.push(now - last);
          }
          last = now;
        }
        await finished();
        const row = { kind, zoom, n, js: median(js), frame: (performance.now() - start) / FRAMES, worst: Math.max(...gaps), gpu: gpuState() };
        rows.push(row);
        const tr = (document.getElementById("t") as HTMLTableElement).insertRow();
        for (const v of [kind, zoom, n.toLocaleString("en-US"), row.js.toFixed(1), row.frame.toFixed(1), row.worst.toFixed(1)]) tr.insertCell().textContent = v;
      }
    }
  }
  (window as unknown as { __bench: unknown }).__bench = { rows };
}
/** ?look=<zoom factor>: one still frame of a drawing with a bit of everything, to compare two versions or the two paths by eye or by pixel. */
async function look(factor: number): Promise<void> {
  const n = Number(q.get("n") ?? 3000);
  const o = Number(q.get("offset") ?? 0);
  const scene = q.get("kinds") === "hatched" ? hatched(n, o) : mixed(n, Number(q.get("run") ?? 1), 0.2, o, true);
  new CommandBus(scene.doc);
  const v = viewOf({ ...scene, width: scene.width + 2 * o, height: scene.height + 2 * o }, 1, 0);
  const scale = Math.min(W / scene.width, H / scene.height) * 0.95 * factor;
  Object.assign(v, { scale, ox: W / 2 - (o + scene.width / 2) * scale, oy: H / 2 + (o + scene.height / 2) * scale });
  const pick = (k: number) => new Set(scene.doc.all().filter((_, i) => i % k === 0).map((e) => e.id));
  const ui = { ...idleUi(), selection: q.get("plain") ? new Set<string>() : pick(97), lockedLayers: new Set(["locked"]) };
  const draw = async (): Promise<Uint8ClampedArray> => {
    for (let i = 0; i < 5; i++) {
      await frame();
      render(ctx, W, H, v, scene.doc, ui);
    }
    const copy = new OffscreenCanvas(W, H).getContext("2d", { willReadFrequently: true })!;
    copy.drawImage(canvas, 0, 0);
    return copy.getImageData(0, 0, W, H).data;
  };
  const { useGpuDrawing } = await import("../src/viewport/gpu/gpuDrawing");
  const { layer } = useGpuDrawing.getState();
  let diff: object | null = null;
  // With &edit= the frame shown is the last of a row of edits, each drawn.
  for (let i = 0; edit && i < 25; i++) {
    edit(scene, i);
    render(ctx, W, H, v, scene.doc, ui);
  }
  if (layer) {
    // The same frame both ways: the average difference, and how many pixels a person could see it in.
    useGpuDrawing.setState({ layer: null });
    const a = await draw();
    useGpuDrawing.setState({ layer });
    const b = await draw();
    const over = [32, 64, 128].map(() => 0);
    let sum = 0, worst = 0, at = 0;
    for (let k = 0; k < a.length; k += 4) {
      const d = Math.max(Math.abs(a[k] - b[k]), Math.abs(a[k + 1] - b[k + 1]), Math.abs(a[k + 2] - b[k + 2]));
      sum += d;
      if (d > worst) [worst, at] = [d, k / 4];
      [32, 64, 128].forEach((t, i) => d > t && over[i]++);
    }
    const buffers = layer.buffersFor(displayListOf(scene.doc, null, annotationViewOf(scene.doc.settings, { layout: null })), v, ui.lockedLayers);
    diff = { mean: sum / (W * H), over32: over[0], over64: over[1], over128: over[2], worst, at: [at % W, Math.floor(at / W)], onGpu: buffers?.onGpu.reduce((m, x) => m + x, 0) ?? null, stages: buffers?.stages.map((x) => x.canvas.length) };
  } else await draw();
  await frame();
  (window as unknown as { __bench: unknown }).__bench = { look: factor, failed: useGpuDrawing.getState().failed, diff };
}

/** ?gpu=1: wait for the GPU layer (the table says so when there is none). */
async function gpuReady(): Promise<void> {
  if (!q.get("gpu")) return;
  const { useGpuDrawing } = await import("../src/viewport/gpu/gpuDrawing");
  gpuState = () => useGpuDrawing.getState().failed ?? "gpu";
  useGpuDrawing.getState().setEnabled(true);
  while (!useGpuDrawing.getState().layer && !useGpuDrawing.getState().failed) await frame();
  if (useGpuDrawing.getState().failed) throw new Error(`no GPU layer: ${useGpuDrawing.getState().failed}`);
}

void gpuReady().then(() => (q.get("look") ? look(Number(q.get("look"))) : run())).catch((e) => ((window as unknown as { __bench: unknown }).__bench = { error: String(e?.stack ?? e) }));
