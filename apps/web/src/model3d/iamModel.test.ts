/**
 * The last step of opening an Inventor assembly. If this regresses, a part shows up in the wrong place, one damaged
 * part takes the whole assembly with it, or the user is not told that something is missing from the picture.
 */
import type { AssemblyPlan } from "@sketchor/core";
import { describe, expect, it } from "vitest";
import { IAM_MESSAGES, iamToOcct, notFoundNote } from "./iamModel";
import type { OcctMesh } from "./types";

const mesh = (): OcctMesh => ({ name: "", attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } }, index: { array: [0, 1, 2] }, brep_faces: [{ first: 0, last: 0, color: null }] }) as OcctMesh;
const at = (x: number) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0];
const plan = (more: Partial<AssemblyPlan> = {}): AssemblyPlan => ({
  root: {
    name: "Top",
    matrix: at(0),
    children: [
      { name: "Pin:1", part: "Pin.ipt", matrix: at(10), children: [] },
      { name: "Sub:1", matrix: at(0), children: [{ name: "Pin:1", part: "Pin.ipt", matrix: at(-5), children: [] }] },
      { name: "Bad:1", part: "x/Bad.ipt", matrix: at(0), children: [] },
    ],
  },
  parts: ["Pin.ipt", "x/Bad.ipt"],
  missing: [],
  hidden: 0,
  unplaced: 0,
  cut: false,
  ...more,
});

describe("iamToOcct", () => {
  it("reads a part once, places every use, and drops what has nothing to show", async () => {
    const read: string[] = [];
    const { result, notes } = await iamToOcct(plan(), async (file) => {
      read.push(file);
      return file === "Pin.ipt" ? [mesh()] : null;
    });
    expect(read).toEqual(["Pin.ipt", "x/Bad.ipt"]);
    expect(result.meshes!.map((m) => m.attributes!.position!.array[0])).toEqual([10, -5]);
    expect(result.root!.children!.map((c) => c.name)).toEqual(["Pin:1", "Sub:1"]);
    expect(notes).toEqual(["Parts that could not be read: Bad.ipt"]);
  });

  it("says what is missing or left out", async () => {
    const { notes } = await iamToOcct(plan({ missing: ["M4.ipt"], hidden: 2, unplaced: 1, cut: true }), async () => [mesh()]);
    expect(notes).toEqual([notFoundNote(["M4.ipt"]), IAM_MESSAGES.hidden, IAM_MESSAGES.unplaced, IAM_MESSAGES.cut]);
  });

  it("keeps a long list of missing files short", () => {
    expect(notFoundNote(Array.from({ length: 11 }, (_, i) => `${i}.ipt`))).toMatch(/3\.ipt \(\+7\)$/);
  });
});
