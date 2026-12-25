import {
  buildStrokeBuffers,
  dashTable,
  DASH_WORDS,
  gpuCamera,
  MAX_STYLES,
  patternArrived,
  SPECK_PX,
  STROKE_WORDS,
  StrokeMemory,
  updateStrokeBuffers,
  type DisplayList,
  type HatchEntity,
  type StrokeBuffers,
  type StrokeColors,
  type WorldRect,
} from "@sketchor/core";
import type { View } from "../view";
import { STROKE_SHADER } from "./strokes.wgsl";
import type { Gpu, GpuBuffer, GpuCanvasContext, GpuDevice, GpuPipeline } from "./webgpuTypes";

/**
 * The experimental GPU stroke layer: draws the bulk of a drawing's lines, arcs, curves and hatches into a canvas of its own,
 * which `render()` puts under everything Canvas2D still draws. Anything that goes wrong (no WebGPU, a lost device, a
 * drawing that does not suit it) makes {@link StrokeLayer.begin} return false, and the frame is drawn on the canvas as always.
 */

// GPUBufferUsage, by value: the global only exists where WebGPU does.
const COPY_DST = 8, VERTEX = 32, UNIFORM = 64, STORAGE = 128;
const CAMERA_BYTES = 48;
const EDGE_BYTES = 16;

/** The buffers of one space of a drawing and what they were made from. */
interface Made {
  list: DisplayList;
  faded: string;
  buffers: StrokeBuffers | null;
  /** Hatches the canvas draws until a worker has made their pattern. */
  waiting: HatchEntity[];
}

export class StrokeLayer {
  private readonly made = new WeakMap<object, Made>();
  private readonly memory: StrokeMemory;
  private vertices: GpuBuffer | null = null;
  private colors: GpuBuffer | null = null;
  private edges: GpuBuffer | null = null;
  private bind: unknown = null;
  private dead = false;

  private constructor(
    private readonly device: GpuDevice,
    private readonly canvas: HTMLCanvasElement,
    private readonly context: GpuCanvasContext,
    private readonly pipeline: GpuPipeline,
    private readonly camera: GpuBuffer,
    private readonly dashes: GpuBuffer,
  ) {
    this.memory = new StrokeMemory({
      resize: (instances, edges) => this.resize(instances, edges),
      instances: (at, data) => device.queue.writeBuffer(this.vertices!, at * STROKE_WORDS * 4, data),
      colors: (at, data) => device.queue.writeBuffer(this.colors!, at * 4, data),
      edges: (at, data) => device.queue.writeBuffer(this.edges!, at * EDGE_BYTES, data),
    });
  }

  /** Rejects when WebGPU is missing or refuses. `onLost` is called once if the device goes away later. */
  static async create(onLost: (why: string) => void): Promise<StrokeLayer> {
    const gpu = (navigator as unknown as { gpu?: Gpu }).gpu;
    if (!gpu) throw new Error("WebGPU is not available");
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("no WebGPU adapter");
    const device = await adapter.requestDevice();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgpu") as unknown as GpuCanvasContext | null;
    if (!context) throw new Error("no WebGPU canvas");
    const format = gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "premultiplied" });
    const module = device.createShaderModule({ code: STROKE_SHADER });
    const over = { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" };
    const pipeline = await device.createRenderPipelineAsync({
      layout: "auto",
      vertex: {
        module,
        entryPoint: "vs",
        buffers: [
          {
            arrayStride: STROKE_WORDS * 4,
            stepMode: "instance",
            attributes: [
              { shaderLocation: 0, offset: 0, format: "sint32x2" },
              { shaderLocation: 1, offset: 8, format: "uint32x2" },
              { shaderLocation: 2, offset: 16, format: "float32x2" },
              { shaderLocation: 3, offset: 24, format: "float32" },
              { shaderLocation: 4, offset: 28, format: "uint32" },
              { shaderLocation: 5, offset: 32, format: "float32" },
            ],
          },
          { arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 6, offset: 0, format: "unorm8x4" }] },
        ],
      },
      fragment: { module, entryPoint: "fs", targets: [{ format, blend: { color: over, alpha: over } }] },
      primitive: { topology: "triangle-strip" },
    });
    const camera = device.createBuffer({ size: CAMERA_BYTES, usage: UNIFORM | COPY_DST });
    const dashes = device.createBuffer({ size: MAX_STYLES * DASH_WORDS * 4, usage: STORAGE | COPY_DST });
    const layer = new StrokeLayer(device, canvas, context, pipeline, camera, dashes);
    const lose = (why: string) => {
      if (layer.dead) return;
      layer.dead = true;
      onLost(why);
    };
    void device.lost.then((info) => lose(info.message || info.reason));
    device.addEventListener("uncapturederror", (e) => lose(e.error.message));
    return layer;
  }

  /** The buffers for `list`, brought up to date once per change of the document; null when the canvas should draw it. `faded` = see-through layers. */
  buffersFor(list: DisplayList, view: View, faded: ReadonlySet<string>): StrokeBuffers | null {
    if (this.dead) return null;
    const key = [...faded].join("\u0001");
    const last = this.made.get(list.lineage);
    let now = last;
    if (!last || last.list !== list || last.faded !== key || patternArrived(last.waiting)) {
      const waiting: HatchEntity[] = [];
      const buffers = last?.buffers ? updateStrokeBuffers(last.buffers, list, { faded, waiting }) : buildStrokeBuffers(list, { faded, waiting });
      this.made.set(list.lineage, (now = { list, faded: key, buffers, waiting }));
    }
    const b = now!.buffers;
    return b && view.scale <= b.maxScale ? b : null;
  }

  /** Sets up a frame of `width` x `height` CSS pixels; false = draw it on the canvas. Then {@link stage} per stage of `b`. */
  begin(b: StrokeBuffers, colors: StrokeColors, view: View, width: number, height: number, ratio: number, lineWidth: number): boolean {
    const { device, canvas } = this;
    const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
    if (this.dead || Math.max(w, h) > device.limits.maxTextureDimension2D) return false;
    try {
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      this.memory.sync(b, colors);
      const c = gpuCamera(b, view, width, height, ratio);
      const camera = new ArrayBuffer(CAMERA_BYTES);
      new Float32Array(camera).set([w, h, c.px, c.py]);
      new Int32Array(camera).set([c.cx, c.cy], 4);
      new Float32Array(camera).set([c.perUnit, c.perWorld, (lineWidth * ratio) / 2, ratio, SPECK_PX * ratio, view.scale], 6);
      device.queue.writeBuffer(this.camera, 0, camera);
      device.queue.writeBuffer(this.dashes, 0, dashTable(b.styles, view.scale, ratio));
      return true;
    } catch {
      return false;
    }
  }

  /** The strokes of one stage on a transparent canvas, to be copied before the next stage and within this task. Null = there are none in `rect`. */
  stage(b: StrokeBuffers, index: number, rect: WorldRect, scale: number): HTMLCanvasElement | null {
    const { device } = this;
    const runs = this.memory.runs(b, index, rect, scale);
    if (runs.length === 0) return null;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
    pass.setVertexBuffer(0, this.vertices!);
    pass.setVertexBuffer(1, this.colors!);
    for (const run of runs) pass.draw(4, run.count, 0, run.first);
    pass.end();
    device.queue.submit([encoder.finish()]);
    return this.canvas;
  }

  private resize(instances: number, edges: number): void {
    const { device } = this;
    const { maxBufferSize, maxStorageBufferBindingSize } = device.limits;
    if (instances * STROKE_WORDS * 4 > maxBufferSize || edges * EDGE_BYTES > Math.min(maxBufferSize, maxStorageBufferBindingSize)) throw new Error("the drawing is too big for this GPU");
    for (const old of [this.vertices, this.colors, this.edges]) old?.destroy();
    this.vertices = device.createBuffer({ size: instances * STROKE_WORDS * 4, usage: VERTEX | COPY_DST });
    this.colors = device.createBuffer({ size: instances * 4, usage: VERTEX | COPY_DST });
    this.edges = device.createBuffer({ size: edges * EDGE_BYTES, usage: STORAGE | COPY_DST });
    this.bind = device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [this.camera, this.dashes, this.edges].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  }

  destroy(): void {
    this.dead = true;
    this.context.unconfigure();
    this.device.destroy();
  }
}
