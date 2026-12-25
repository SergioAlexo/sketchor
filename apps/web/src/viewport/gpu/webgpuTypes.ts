/** The few WebGPU calls the stroke layer makes; TypeScript's DOM library does not have them yet. */
export interface GpuBuffer {
  destroy(): void;
}
export interface GpuPass {
  setPipeline(p: unknown): void;
  setBindGroup(i: number, g: unknown): void;
  setVertexBuffer(slot: number, b: GpuBuffer): void;
  draw(vertices: number, instances: number, firstVertex: number, firstInstance: number): void;
  end(): void;
}
export interface GpuPipeline {
  getBindGroupLayout(i: number): unknown;
}
export interface GpuDevice {
  readonly limits: { maxBufferSize: number; maxStorageBufferBindingSize: number; maxTextureDimension2D: number };
  readonly lost: Promise<{ reason: string; message: string }>;
  readonly queue: { writeBuffer(b: GpuBuffer, offset: number, data: BufferSource): void; submit(c: unknown[]): void };
  createBuffer(d: { size: number; usage: number }): GpuBuffer;
  createShaderModule(d: { code: string }): unknown;
  createRenderPipelineAsync(d: unknown): Promise<GpuPipeline>;
  createBindGroup(d: unknown): unknown;
  createCommandEncoder(): { beginRenderPass(d: unknown): GpuPass; finish(): unknown };
  addEventListener(type: "uncapturederror", fn: (e: { error: { message: string } }) => void): void;
  destroy(): void;
}
export interface GpuCanvasContext {
  configure(d: { device: GpuDevice; format: string; alphaMode: "premultiplied" }): void;
  unconfigure(): void;
  getCurrentTexture(): { createView(): unknown };
}
export interface Gpu {
  requestAdapter(o?: { powerPreference?: "high-performance" | "low-power" }): Promise<{ requestDevice(o?: unknown): Promise<GpuDevice> } | null>;
  getPreferredCanvasFormat(): string;
}
