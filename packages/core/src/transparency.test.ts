// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { evaluateInsert } from "./blocks/evaluate";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf2018 } from "./dxfw";
import { drawEntitiesToPdf } from "./entitiesPdf";
import type { Entity, InsertEntity, LineEntity, PolylineEntity } from "./entities";
import { entitiesToEps } from "./eps/export";
import { splitAt } from "./intersect";
import { PdfBuilder } from "./pdf";
import { explodePolyline } from "./joinExplode";
import { drawEntities } from "./render2d/scene";
import { diffToCommands, parseCode, toCode } from "./sketchtext";
import { entitiesToSvgDocument, parseSvgText } from "./svg";
import { BYBLOCK_TRANSPARENCY } from "./transparency";

/**
 * A see-through object that turns solid hides what lies under it: a watermark or a coloured overlay covers the drawing,
 * and nothing says why. So the value has to survive every file format, every edit that rebuilds the entity, and block placement.
 */
const line = (over: Partial<LineEntity> = {}): LineEntity => ({ id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, ...over });
const square = (over: Partial<PolylineEntity> = {}): PolylineEntity => ({ id: "p", type: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], closed: true, ...over });
const pdfOf = (es: Entity[]) => {
  const pdf = new PdfBuilder({ width: 200, height: 200 });
  drawEntitiesToPdf(pdf, es, { x: 0, y: 0, width: 200, height: 200 });
  return latin1(pdf.bytes());
};
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join("");

describe("transparency in DXF", () => {
  it("round-trips through group 440 for every kind, to the percent", () => {
    const all: Entity[] = [
      line({ transparency: 0.5 }),
      { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5, transparency: 0.9 },
      { id: "t", type: "text", at: { x: 0, y: 0 }, text: "A", height: 3, rotation: 0, transparency: 0.25 },
      square({ transparency: 0.01 }),
      { id: "o", type: "circle", center: { x: 50, y: 0 }, radius: 5 },
    ];
    const text = entitiesToDxf2018(all);
    expect(text).toContain(`440\n${0x02000000 | 128}\n`);
    const back = new Map(parseDxf(text).entities.map((e) => [e.id, e.transparency]));
    expect([...back.entries()].sort()).toEqual([["c", 0.9], ["l", 0.5], ["o", undefined], ["p", 0.01], ["t", 0.25]]);
  });

  it("BYLAYER, BYBLOCK outside a block, opaque and nonsense read as opaque", () => {
    const text = entitiesToDxf2018([line({ transparency: 0.5 })]);
    for (const v of ["0", "16777216", String(0x020000ff), "-5", "x"]) expect(parseDxf(text.replace(`440\n${0x02000000 | 128}\n`, `440\n${v}\n`)).entities[0]).not.toHaveProperty("transparency");
  });

  it("BYBLOCK in a definition takes the insert's, and comes back as BYBLOCK", () => {
    const def = { name: "B", basePoint: { x: 0, y: 0 }, entities: [line({ id: "in", transparency: BYBLOCK_TRANSPARENCY }), line({ id: "own", transparency: 0.2 }), line({ id: "solid" })], attributeDefs: [], explodable: true, scaleUniformly: false };
    const ins: InsertEntity = { id: "i", type: "insert", block: "B", insert: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: {}, transparency: 0.6 };
    const r = parseDxf(entitiesToDxf2018([ins], { blocks: [def] }));
    const back = r.blocks!.find((b) => b.name === "B")!;
    expect(back.entities.map((e) => e.transparency)).toEqual([BYBLOCK_TRANSPARENCY, 0.2, undefined]);
    const host = { getRecord: () => back, tablesRevision: 0 } as unknown as Parameters<typeof evaluateInsert>[0];
    expect(evaluateInsert(host, r.entities[0] as InsertEntity).map((e) => e.transparency)).toEqual([0.6, 0.2, undefined]);
  });

  it("an old POLYLINE record keeps its colour, linetype and lineweight too", () => {
    const text = "0\nSECTION\n2\nENTITIES\n0\nPOLYLINE\n8\nA\n62\n1\n6\nDASHED\n370\n50\n66\n1\n70\n1\n0\nVERTEX\n8\nA\n10\n0\n20\n0\n0\nVERTEX\n8\nA\n10\n5\n20\n0\n0\nVERTEX\n8\nA\n10\n5\n20\n5\n0\nSEQEND\n0\nLINE\n8\nA\n10\n0\n20\n0\n11\n1\n21\n1\n0\nENDSEC\n0\nEOF\n";
    const [a, b] = [...parseDxf(text).entities].sort((x, y) => x.type.localeCompare(y.type));
    expect(b).toMatchObject({ type: "polyline", color: "#ff0000", linetype: "DASHED", lineweight: 0.5 });
    expect(a).not.toHaveProperty("color");
  });
});

describe("transparency in SVG, PDF and EPS", () => {
  it("SVG round-trips it, on filled shapes and in blocks as well", () => {
    const svg = entitiesToSvgDocument([line({ transparency: 0.5 }), square({ fill: "#ff0000", color: "#00ff00", transparency: 0.25 })]);
    expect(svg).toContain('<line opacity="0.5" ');
    const back = parseSvgText(svg).entities;
    expect(back.map((e) => e.transparency).sort()).toEqual([0.25, 0.5]);
    expect(entitiesToSvgDocument([line({ transparency: 0.5 })], { mode: "laser" })).not.toContain("opacity");
  });

  it("SVG import multiplies group, element and stroke opacity; an invisible element is hidden", () => {
    const r = parseSvgText(`<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><g opacity="0.5">
      <line x1="0" y1="0" x2="9" y2="0" stroke="red" opacity="50%"/><line x1="0" y1="5" x2="9" y2="5" stroke="red" stroke-opacity=".8"/></g>
      <rect width="5" height="5" fill="blue" stroke="none" fill-opacity="0.4"/><line x1="0" y1="8" x2="9" y2="8" stroke="red" opacity="0"/><line x1="0" y1="9" x2="9" y2="9" stroke="red" opacity="junk"/></svg>`);
    expect(r.entities.map((e) => e.transparency)).toEqual([0.75, 0.6, 0.6, undefined]);
    expect(r.warnings.some((w) => w.includes("hidden") || w.includes("invisible"))).toBe(true);
  });

  it("!important beats a more specific rule and the style attribute", () => {
    const color = (css: string, style = "") => parseSvgText(`<svg xmlns="http://www.w3.org/2000/svg"><style>${css}</style><line id="x" class="a" x1="0" y1="0" x2="9" y2="0" style="${style}"/></svg>`).entities[0].color;
    expect(color(".a{stroke:red !important} #x{stroke:blue}")).toBe("red");
    expect(color(".a{stroke:red!important}", "stroke:blue")).toBe("red");
    expect(color(".a{stroke:red!important}", "stroke:blue !important")).toBe("blue");
    expect(color(".a{stroke:red !important} #x{stroke:blue !important}")).toBe("blue");
    expect(color(".a{stroke:red}", "stroke:blue")).toBe("blue");
  });

  it("PDF draws it with a graphics state, balanced and declared once", () => {
    const text = pdfOf([line({ transparency: 0.5 }), square({ transparency: 0.5 }), line({ id: "z" })]);
    expect(text.match(/\/Op0_5 gs/g)).toHaveLength(2);
    expect(text.match(/\/Op0_5 << \/Type \/ExtGState \/CA 0\.5 \/ca 0\.5 >>/g)).toHaveLength(1);
    expect(pdfOf([line()])).not.toContain("ExtGState");
  });

  it("EPS has none, so it takes the colour it has on white paper", () => {
    const eps = entitiesToEps([line({ color: "#ff0000", transparency: 0.5 })]);
    expect(typeof eps === "string" ? eps : latin1(eps as unknown as Uint8Array)).toMatch(/\n1 0\.50\d* 0\.50\d* rg/);
  });
});

describe("transparency on the canvas and through edits", () => {
  it("is applied to strokes, not to the neighbours", () => {
    const strokes: { alpha: number; color: string }[] = [];
    const state: Record<string, unknown> = { globalAlpha: 1, strokeStyle: "" };
    const saved: Record<string, unknown>[] = [];
    const ctx = new Proxy(state, {
      get: (t, k: string) =>
        k in t ? t[k] : k === "save" ? () => saved.push({ ...t }) : k === "restore" ? () => Object.assign(t, saved.pop()) : k === "stroke" ? () => strokes.push({ alpha: t.globalAlpha as number, color: t.strokeStyle as string }) : () => undefined,
      set: (t, k: string, v) => ((t[k] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    const env = { ink: "#000", hatchInk: "#000" } as unknown as Parameters<typeof drawEntities>[3]["env"];
    drawEntities(ctx, [line({ color: "red", transparency: 0.75 }), line({ id: "m", color: "blue" })], { scale: 1, ox: 0, oy: 50 }, { width: 200, height: 100, env });
    expect(strokes).toEqual([{ alpha: 0.25, color: "red" }, { alpha: 1, color: "blue" }]);
  });

  it("stays on pieces cut from the entity and through a code edit", () => {
    expect(splitAt(line({ transparency: 0.3 }), { x: 40, y: 0 })!.map((e) => e.transparency)).toEqual([0.3, 0.3]);
    expect(explodePolyline(square({ transparency: 0.3 })).every((e) => e.transparency === 0.3)).toBe(true);
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: line({ name: "L1", transparency: 0.3 }) });
    bus.execute({ type: "batch", commands: diffToCommands(doc, parseCode(toCode(doc).replace("100", "80")).entities) });
    expect(doc.get("l")).toMatchObject({ b: { x: 80, y: 0 }, transparency: 0.3 });
  });
});
