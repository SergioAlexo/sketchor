/**
 * Autodesk Inventor parts (.ipt) and assemblies (.iam): a WebAssembly module (cadmpeg, Apache-2.0; built by native/ipt-reader) turns the file
 * into STEP text, which OpenCascade then reads like any other STEP file. The module is 7 MB to fetch and 37 MB
 * unpacked, so `occt.worker.ts` imports its address only when a part is opened.
 *
 * Every file gets a fresh instance: the module aborts on a file it cannot cope with, which leaves an instance unusable,
 * and wasm memory never shrinks.
 */

import { parseComponents, type InventorComponent } from "@sketchor/core";

/** What the user is told; each has its translation (`core.*` messages). */
export const IPT_MESSAGES = {
  notLoaded: "the Inventor reader could not be loaded; check the connection and open the file again",
  unreadable: "Sketchor cannot read the geometry in this Inventor part; export it as STEP from Inventor",
  hiddenSurfaces: "This part also holds construction surfaces, which are not shown.",
};

export interface IptStep {
  step: Uint8Array;
  /** Construction surfaces left out because the part has solids. */
  hiddenSurfaces: number;
}

interface IptExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  convert(ptr: number, len: number): number;
  assembly(ptr: number, len: number): number;
  out_ptr(): number;
  out_len(): number;
  hidden_surfaces(): number;
}

/** Fetches and compiles the gzipped module. The file is named `.bin` so that no server unpacks it on the way. */
export async function loadIptReader(url: string): Promise<WebAssembly.Module> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const wasm = res.body.pipeThrough(new DecompressionStream("gzip"));
  return WebAssembly.compileStreaming(new Response(wasm, { headers: { "Content-Type": "application/wasm" } }));
}

/** Converts one part. Throws with the reader's own words when the file has no geometry it can read. */
export async function iptToStep(module: WebAssembly.Module, bytes: Uint8Array): Promise<IptStep> {
  const { out, x } = await run(module, bytes, "convert");
  return { step: out, hiddenSurfaces: x.hidden_surfaces() };
}

/** What an assembly is made of. Throws when the file cannot be read. */
export async function iamComponents(module: WebAssembly.Module, bytes: Uint8Array): Promise<InventorComponent[]> {
  return parseComponents(new TextDecoder().decode((await run(module, bytes, "assembly")).out));
}

async function run(module: WebAssembly.Module, bytes: Uint8Array, call: "convert" | "assembly"): Promise<{ out: Uint8Array; x: IptExports }> {
  // The only imports come from a random-number dependency that is never called.
  const imports: WebAssembly.Imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    (imports[from] ??= {})[name] = () => {
      throw new Error(`the Inventor reader called ${name}`);
    };
  }
  const x = (await WebAssembly.instantiate(module, imports)).exports as unknown as IptExports;
  const ptr = x.alloc(bytes.length);
  new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
  const failed = x[call](ptr, bytes.length) !== 0;
  // Read `memory.buffer` again: it is replaced whenever the memory grows.
  const out = new Uint8Array(x.memory.buffer, x.out_ptr(), x.out_len()).slice();
  if (failed) throw new Error(new TextDecoder().decode(out));
  return { out, x };
}
