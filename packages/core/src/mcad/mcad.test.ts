/**
 * SolidWorks and Inventor files are binary and undocumented: a regression here
 * shows the user an empty model or a blank thumbnail, and hostile or truncated
 * input must never throw or hang. Fixtures are built inline.
 */
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readDisplayList } from "./displayList";
import { mcadPreview, solidworksFaces } from "./index";

const u32 = (...v: number[]) => Buffer.from(new Uint32Array(v).buffer);
const f32 = (...v: number[]) => Buffer.from(new Float32Array(v).buffer);
const array = (size: number, kind: number, data: Buffer) => Buffer.concat([u32(size, kind, 2, data.length / size), data]);

/** One square face, 10 mm a side, as a single four-vertex strip. */
const faceTable = Buffer.concat([
  array(4, 8, u32(4)),
  array(12, 100, f32(0, 0, 0, 0.01, 0, 0, 0, 0.01, 0, 0.01, 0.01, 0)),
  array(12, 100, f32(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1)),
  array(4, 8, u32(6)),
  array(4, 8, Buffer.alloc(0)),
  array(1, 8, Buffer.alloc(0)),
]);

/** A SolidWorks 2015+ block: ZIP-like local header, nibble-swapped name, raw DEFLATE. */
function block(name: string, data: Buffer): Buffer {
  const packed = deflateRawSync(data);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x11223344, 0);
  head.set([0x14, 0, 6, 0, 8, 0], 4);
  head.writeUInt32LE(packed.length, 18);
  head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(name.length, 26);
  const swapped = Buffer.from([...Buffer.from(name)].map((c) => ((c << 4) | (c >> 4)) & 0xff));
  return Buffer.concat([head, swapped, packed]);
}

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const part = (...blocks: Buffer[]) => new Uint8Array(Buffer.concat([Buffer.alloc(8), ...blocks]));

describe("SolidWorks display tessellation", () => {
  it("reads a face table in millimetres, wound to match its normals", () => {
    const [face] = readDisplayList(new Uint8Array(Buffer.concat([Buffer.alloc(7, 4), faceTable, Buffer.alloc(3)])));
    expect(face.indices).toHaveLength(6);
    expect(Math.max(...face.positions)).toBeCloseTo(10, 4);
    for (let t = 0; t < face.indices.length; t += 3) {
      const [a, b, c] = face.indices.slice(t, t + 3).map((i) => face.positions.slice(i * 3, i * 3 + 2));
      expect((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).toBeGreaterThan(0);
    }
  });

  it("finds the tables and the preview inside the block container", () => {
    const file = part(block("Contents/DisplayLists", faceTable), block("PreviewPNG", png));
    expect(solidworksFaces(file)).toHaveLength(1);
    expect(mcadPreview(file)).toMatchObject({ mime: "image/png", width: 1, height: 1 });
  });

  it("returns nothing, without throwing, for truncated and junk input", () => {
    const file = part(block("Contents/DisplayLists", faceTable), block("PreviewPNG", png));
    const cfb = new Uint8Array(2048);
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    for (const bytes of [new Uint8Array(), file.subarray(0, 40), cfb, new Uint8Array(4096).fill(0x14), new Uint8Array(4096).fill(0xff)]) {
      expect(solidworksFaces(bytes)).toEqual([]);
      expect(mcadPreview(bytes)).toBeNull();
    }
    for (let n = 0; n < faceTable.length; n += 7) expect(readDisplayList(new Uint8Array(faceTable.subarray(0, n)))).toEqual([]);
  });
});
