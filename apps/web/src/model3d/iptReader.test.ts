/**
 * Inventor parts go through a WebAssembly module that takes any file a user picks. If this regresses, a damaged part
 * hangs or crashes the model worker instead of falling back to its picture, or a good one comes out with bytes from a
 * stale view of the module's memory. Real parts are other people's files and are not committed, so the reading itself
 * is checked by hand (native/ipt-reader/README.md).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { coreText } from "../i18n/coreText";
import { useLocale } from "../i18n";
import { IPT_MESSAGES, iptToStep } from "./iptReader";
import { isModelFile, isPreviewOnlyFile, modelFormatOf } from "./stepImport";

const vendored = fileURLToPath(new URL("../../vendor/ipt-reader/ipt-reader.wasm.gz.bin", import.meta.url));

describe("the vendored Inventor reader", () => {
  let module: WebAssembly.Module;
  beforeAll(async () => {
    module = await WebAssembly.compile(gunzipSync(readFileSync(vendored)));
  }, 60_000);

  const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  it.each([
    ["an empty file", new Uint8Array()],
    ["text", new TextEncoder().encode("ISO-10303-21; not an Inventor part")],
    ["a truncated compound file", Uint8Array.from([...ole, ...new Array(100).fill(0)])],
    ["a compound file of noise", Uint8Array.from([...ole, ...Array.from({ length: 4096 }, (_, i) => (i * 73) & 255)])],
  ])("refuses %s with an error", async (_, bytes) => {
    await expect(iptToStep(module, bytes)).rejects.toThrow();
  });
});

describe("iptToStep", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads the result after the module's memory has grown, and copies it out", async () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    let given: number[] = [];
    vi.spyOn(WebAssembly.Module, "imports").mockReturnValue([]);
    vi.spyOn(WebAssembly, "instantiate").mockResolvedValue({
      exports: {
        memory,
        alloc: () => 16,
        convert: (ptr: number, len: number) => {
          given = [...new Uint8Array(memory.buffer, ptr, len)];
          memory.grow(1); // detaches the buffer the input was written through
          new Uint8Array(memory.buffer).set([83, 84, 69, 80], 70_000);
          return 0;
        },
        out_ptr: () => 70_000,
        out_len: () => 4,
        hidden_surfaces: () => 2,
      },
    } as never);
    const { step, hiddenSurfaces } = await iptToStep({} as WebAssembly.Module, Uint8Array.from([1, 2, 3]));
    expect(given).toEqual([1, 2, 3]);
    expect(new TextDecoder().decode(step)).toBe("STEP");
    expect(step.buffer).not.toBe(memory.buffer);
    expect(hiddenSurfaces).toBe(2);
  });
});

describe("Inventor files", () => {
  afterEach(() => useLocale.setState({ locale: "en" }));

  it("opens parts as models; assemblies and drawings stay pictures", () => {
    expect(modelFormatOf("Bracket.IPT")).toBe("ipt");
    expect(isPreviewOnlyFile("Bracket.ipt")).toBe(false);
    expect(modelFormatOf("Reel.iam")).toBe("iam");
    for (const name of ["a.idw"]) {
      expect(modelFormatOf(name)).toBeNull();
      expect(isPreviewOnlyFile(name)).toBe(true);
      expect(isModelFile(name)).toBe(true);
    }
  });

  it.each(["uk", "es"] as const)("explains itself in %s", (locale) => {
    useLocale.setState({ locale });
    for (const message of Object.values(IPT_MESSAGES)) expect(coreText(message)).not.toBe(message);
  });
});
