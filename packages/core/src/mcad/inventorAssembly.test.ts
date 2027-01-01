/**
 * An Inventor assembly is a list of other files with old paths. If this regresses, a drawing opens with the wrong part
 * of the same name, with parts in the wrong place, or never finishes on an assembly that contains itself.
 */
import { describe, expect, it } from "vitest";
import { findComponentFile, MAX_COMPONENTS, parseComponents, planAssembly, topAssemblies, type InventorComponent } from "./inventorAssembly";

const at = (x: number, y = 0, z = 0) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
/** A quarter turn about Z, then a move. */
const turned = (x: number) => [0, -1, 0, x, 1, 0, 0, 0, 0, 0, 1, 0];
const comp = (path: string, matrix: number[] | null = at(0), more: Partial<InventorComponent> = {}): InventorComponent => ({ path, name: "", matrix, hidden: false, ...more });

describe("findComponentFile", () => {
  it("matches by name whatever the saved folder and the case were", () => {
    expect(findComponentFile("C:\\Jobs\\Reel\\Spool.IPT", ["spool.ipt", "Other.ipt"])).toBe("spool.ipt");
  });
  it("prefers the file whose folders match the saved path", () => {
    const files = ["A/Design Accelerator/Bearing1.iam", "B/Design Accelerator/Bearing1.iam"];
    expect(findComponentFile("D:\\x\\B\\Design Accelerator\\Bearing1.iam", files)).toBe(files[1]);
  });
  it("then the one nearest to the assembly that asks", () => {
    expect(findComponentFile("Z:\\gone\\Pin.ipt", ["Left/Pin.ipt", "Right/Pin.ipt"], "Right/Sub.iam")).toBe("Right/Pin.ipt");
  });
  it("leaves earlier saves alone, unless one is meant", () => {
    expect(findComponentFile("C:\\a\\Pin.ipt", ["OldVersions/Pin.ipt"])).toBeNull();
    expect(findComponentFile("C:\\a\\OldVersions\\Pin.ipt", ["Pin.ipt", "OldVersions/Pin.ipt"])).toBe("OldVersions/Pin.ipt");
  });
  it("finds nothing for an unknown name or an empty path", () => {
    expect(findComponentFile("C:\\a\\Pin.ipt", ["MyPin.ipt"])).toBeNull();
    expect(findComponentFile("", ["Pin.ipt"])).toBeNull();
  });
});

describe("planAssembly", () => {
  const files = ["Top.iam", "sub/Sub.iam", "Pin.ipt", "sub/Plate.ipt"];
  const nothing = async () => [];

  it("multiplies the places of nested assemblies, outer one last", async () => {
    const plan = await planAssembly("Top", [comp("C:\\Sub.iam", turned(100))], files, "Top.iam", async () => [comp("C:\\Pin.ipt", at(10))]);
    const pin = plan.root.children[0].children[0];
    expect(pin.part).toBe("Pin.ipt");
    // (10, 0, 0) turned a quarter and moved by 100: (100, 10, 0).
    expect([pin.matrix[3], pin.matrix[7], pin.matrix[11]]).toEqual([100, 10, 0]);
  });

  it("reads a sub-assembly and lists a part once however often they are used", async () => {
    let reads = 0;
    const plan = await planAssembly("Top", [comp("Sub.iam"), comp("Sub.iam", at(5)), comp("Pin.ipt")], files, "Top.iam", async () => {
      reads++;
      return [comp("Pin.ipt")];
    });
    expect(reads).toBe(1);
    expect(plan.parts).toEqual(["Pin.ipt"]);
    expect(plan.root.children.map((c) => c.name)).toEqual(["Sub:1", "Sub:2", "Pin:1"]);
  });

  it("names what is missing and keeps the rest", async () => {
    const plan = await planAssembly("Top", [comp("C:\\lib\\M4.ipt"), comp("C:\\lib\\M4.ipt", at(3)), comp("Pin.ipt")], files, "Top.iam", nothing);
    expect(plan.missing).toEqual(["M4.ipt"]);
    expect(plan.root.children).toHaveLength(1);
  });

  it("counts an unreadable sub-assembly as missing", async () => {
    const plan = await planAssembly("Top", [comp("Sub.iam")], files, "Top.iam", () => Promise.reject(new Error("damaged")));
    expect(plan.missing).toEqual(["Sub.iam"]);
  });

  it("leaves out hidden components and those without a place, and says how many", async () => {
    const plan = await planAssembly("Top", [comp("Pin.ipt", at(0), { hidden: true }), comp("Pin.ipt", null)], files, "Top.iam", nothing);
    expect(plan).toMatchObject({ hidden: 1, unplaced: 1, parts: [] });
  });

  it("ends when an assembly contains itself or multiplies without end", async () => {
    const loop = await planAssembly("Top", [comp("Top.iam"), comp("Sub.iam")], files, "Top.iam", async () => [comp("Sub.iam"), comp("Top.iam"), comp("Pin.ipt")]);
    expect(loop.parts).toEqual(["Pin.ipt"]);
    const many = Array.from({ length: 12 }, (_, i) => `${i}.iam`);
    const bomb = await planAssembly("0", [comp("1.iam"), comp("1.iam")], [...many, "Pin.ipt"], "0.iam", async (file) => {
      const next = parseInt(file) + 1;
      return Array.from({ length: 6 }, () => comp(next < 12 ? `${next}.iam` : "Pin.ipt"));
    });
    expect(bomb.cut).toBe(true);
    const size = (n: { children: unknown[] }): number => 1 + (n.children as { children: unknown[] }[]).reduce((s, c) => s + size(c), 0);
    expect(size(bomb.root)).toBeLessThanOrEqual(MAX_COMPONENTS + 1);
  });
});

describe("parseComponents", () => {
  it("drops a matrix that is not twelve numbers and refuses what is not a list", () => {
    expect(parseComponents('[{"path":"a.ipt","matrix":[1,2]}]')).toEqual([{ path: "a.ipt", name: "", matrix: null, hidden: false }]);
    for (const bad of ["", "{}", "[", "null"]) expect(() => parseComponents(bad)).toThrow();
  });
});

describe("topAssemblies", () => {
  const utf16 = (text: string) => Uint8Array.from([7, 0x5c, ...[...text].flatMap((c) => [c.charCodeAt(0), c.charCodeAt(0) >> 8])]);
  it("keeps the assemblies no other one names", () => {
    const top = { name: "Reel.iam", bytes: utf16("C:\\Reel\\SPOOL.iam") };
    const sub = { name: "Spool.iam", bytes: utf16("C:\\Reel\\Pin.ipt and My Reel.iam") };
    expect(topAssemblies([sub, top])).toEqual([top]);
  });
  it("keeps all when each names another", () => {
    const a = { name: "a.iam", bytes: utf16("\\b.iam") };
    const b = { name: "b.iam", bytes: utf16("\\a.iam") };
    expect(topAssemblies([a, b])).toHaveLength(2);
  });
});
