import { buildStrokeBuffers, dashTable, DASH_WORDS, gpuCamera, MAX_STYLES, SPECK_PX, STROKE_WORDS, visibleRuns, type DisplayList, type StrokeBuffers, type WorldRect } from "@sketchor/core";
import type { View } from "../view";
import { STROKE_SHADER } from "./strokes.wgsl";
import type { Gpu, GpuBuffer, GpuCanvasContext, GpuDevice } from "./webgpuTypes";

/**
 * The experimental GPU stroke layer: draws the bulk of a drawing's lines, arcs and curves into a canvas of its own,
 * which `render()` puts under everything Canvas2D still draws. Anything that goes wrong (no WebGPU, a lost device, a
 * drawing that does not suit it) makes {@link StrokeLayer.begin} return false, and the frame is drawn on the canvas as always.
 */

// GPUBufferUsage, by value: the global only exists where WebGPU does.
const COPY_DST = 8, VERTEX = 32, UNIFORM = 64, STORAGE = 128;
const CAMERA_BYTES = 48;

/** Per instance: RGBA8 colours, 0 for what the canvas draws itself this frame. `key` changes when they do. */
export interface StrokeColors {
  key: string;
  fill: (out: Uint32Array, buffers: StrokeBuffers) => void;
}

export class StrokeLayer {
  private readonly built = new WeakMap<DisplayList, StrokeBuffers | null>();
  private loaded: StrokeBuffers | null = null;
  private vertices: GpuBuffer | null = null;
  private colors: GpuBuffer | null = null;
  private colorKey = "";
  private dead = false;

  private constructor(
    private readonly device: GpuDevice,
    private readonly canvas: HTMLCanvasElement,
    private readonly context: GpuCanvasContext,
    private readonly pipeline: unknown,
    private readonly camera: GpuBuffer,
    private readonly dashes: GpuBuffer,
    private readonly bind: unknown,
  ) {}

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
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: camera } },
        { binding: 1, resource: { buffer: dashes } },
      ],
    });
    const layer = new StrokeLayer(device, canvas, context, pipeline, camera, dashes, bind);
    const lose = (why: string) => {
      if (layer.dead) return;
      layer.dead = true;
      onLost(why);
    };
    void device.lost.then((info) => lose(info.message || info.reason));
    device.addEventListener("uncapturederror", (e) => lose(e.error.message));
    return layer;
  }

  /** The buffers for `list`, built once per list (so once per change of the document); null when the canvas should draw it. */
  buffersFor(list: DisplayList, view: View): StrokeBuffers | null {
    if (this.dead) return null;
    let b = this.built.get(list);
    if (b === undefined) {
      b = buildStrokeBuffers(list);
      if (b && b.data.byteLength > this.device.limits.maxBufferSize) b = null;
      this.built.set(list, b);
    }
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
      this.load(b, colors);
      const c = gpuCamera(b, view, width, height, ratio);
      const camera = new ArrayBuffer(CAMERA_BYTES);
      new Float32Array(camera).set([w, h, c.px, c.py]);
      new Int32Array(camera).set([c.cx, c.cy], 4);
      new Float32Array(camera).set([c.perUnit, c.perWorld, (lineWidth * ratio) / 2, ratio, SPECK_PX * ratio, 0], 6);
      device.queue.writeBuffer(this.camera, 0, camera);
      device.queue.writeBuffer(this.dashes, 0, dashTable(b.styles, view.scale, ratio));
      return true;
    } catch {
      return false;
    }
  }

  /** The strokes of one stage on a transparent canvas, to be copied before the next stage and within this task. Null = there are none in `rect`. */
  stage(b: StrokeBuffers, index: number, rect: WorldRect): HTMLCanvasElement | null {
    const { device } = this;
    const runs = visibleRuns(b.stages[index].chunks, rect);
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

  private load(b: StrokeBuffers, colors: StrokeColors): void {
    const { device } = this;
    if (this.loaded !== b) {
      this.vertices?.destroy();
      this.colors?.destroy();
      this.vertices = device.createBuffer({ size: b.data.byteLength, usage: VERTEX | COPY_DST });
      this.colors = device.createBuffer({ size: b.count * 4, usage: VERTEX | COPY_DST });
      device.queue.writeBuffer(this.vertices, 0, b.data);
      this.loaded = b;
      this.colorKey = "";
    }
    if (this.colorKey !== colors.key) {
      const out = new Uint32Array(b.count);
      colors.fill(out, b);
      device.queue.writeBuffer(this.colors!, 0, out);
      this.colorKey = colors.key;
    }
  }

  destroy(): void {
    this.dead = true;
    this.context.unconfigure();
    this.device.destroy();
  }
}
