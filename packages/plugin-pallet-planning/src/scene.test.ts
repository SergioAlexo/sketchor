import { expect, it } from "vitest";
import type { DocumentReadModel, Point } from "@sketchor/plugin-sdk";
import {
  buildPalletDrawing, buildPalletReportHtml, DEFAULT_PALLET_RULES, generatePalletPlan, palletSceneMatchesPlan,
  planFromPalletScene, readPalletReport, type PalletPlan, type ProductRow,
  stagePalletProducts,
} from "./index";

const mm = { unit: "mm", perMm: 1, label: "mm" } as const;
const row: ProductRow = {
  id: "unit", jobId: "example", productId: "Unit", lengthMm: 320, widthMm: 160,
  quantity: 3, canRotate: true, stack: { maxLayers: 2, pattern: "alternate" },
};

function draw(plan: PalletPlan): DocumentReadModel {
  return {
    revision: 0, groups: [], constraints: [],
    entities: buildPalletDrawing(plan, mm).flatMap(cmd => cmd.type === "add-entity" ? [cmd.entity] : []),
  };
}

function editGeometry(
  model: DocumentReadModel, product: string, points: (original: Point[]) => Point[],
): DocumentReadModel {
  return { ...model, entities: model.entities.map(entity => entity.type === "polyline" && entity.name === `Product ${product}`
    ? { ...entity, points: points(entity.points) } : entity) };
}

it("draws padding before forming a pallet and preserves positions when padded outlines touch", () => {
  const IN = 25.4;
  const product = { ...row, quantity: 2, lengthMm: 24 * IN, widthMm: 7.5 * IN };
  const rules = DEFAULT_PALLET_RULES;
  const version = { id: "padding", revisionId: "stage", parentRevisionId: null };
  const plan = stagePalletProducts({ products: [product], rules }, null, version);
  const model = draw(plan);
  const guide = model.entities.find(entity => entity.name === "Product padding unit/1");
  expect(guide?.type).toBe("polyline");
  if (guide?.type !== "polyline") throw new Error("Missing padding outline");
  expect(guide.points[0]).toEqual({ x: -IN, y: -IN });
  expect(guide.points[2].x - guide.points[0].x).toBeCloseTo(26 * IN);
  expect(guide.points[2].y - guide.points[0].y).toBeCloseTo(9.5 * IN);
  expect(plan.products[0]).toMatchObject({ lengthMm: 24 * IN, widthMm: 7.5 * IN });

  const vertices = model.entities.filter(e => e.type === "polyline" && /^Product unit\//.test(e.name ?? ""));
  const moved = editGeometry(model, "unit/2", points => points.map(p =>
    ({ ...p, x: p.x - plan.looseStacks![1].origin.x + 26 * IN })));
  const formed = planFromPalletScene(plan, moved, vertices.map(e => e.id), { type: "group-selection" }, "formed");
  const [first, second] = formed.pallets[0].placements;
  expect(second.xMm - first.xMm).toBeCloseTo(26 * IN);
  expect(formed.pallets[0].base.lengthMm).toBeCloseTo(53 * IN);

  const touching = editGeometry(moved, "unit/2", points => points.map(p => ({ ...p, x: p.x - 2 * IN })));
  const regrouped = planFromPalletScene(plan, touching, [], { type: "group" }, "regrouped");
  expect(regrouped.pallets).toHaveLength(1);
  expect(regrouped.pallets[0].placements[1].xMm - regrouped.pallets[0].placements[0].xMm).toBeCloseTo(26 * IN);

  const noPadding = stagePalletProducts({ products: [product], rules: { ...rules, productMarginMm: 0 } }, plan, version);
  expect(draw(noPadding).entities.some(e => e.name?.startsWith("Product padding "))).toBe(false);
});

it("adopts three separated groups at their drawn locations and preserves the combined stack", () => {
  const source = generatePalletPlan({
    products: [row, { ...row, id: "wide", quantity: 1, stack: undefined }],
    rules: DEFAULT_PALLET_RULES,
  }, { id: "plan", revisionId: "generated", parentRevisionId: null });
  const original = draw(source);
  const model = editGeometry(editGeometry(editGeometry(original, "unit/1", () => [
    { x: 60, y: 0 }, { x: 60, y: 320 }, { x: -100, y: 320 }, { x: -100, y: 0 },
  ]), "unit/2", points => points.map(p => ({ x: p.x + 1000, y: p.y }))),
  "wide/1", points => points.map(p => ({ x: p.x + 2200, y: p.y })));
  expect(palletSceneMatchesPlan(source, original)).toBe(true);
  expect(palletSceneMatchesPlan(source, model)).toBe(false);
  const next = planFromPalletScene(source, model, [], { type: "group" }, "scene");
  expect(next.pallets.map(pallet => pallet.placements.map(unit => [unit.id, unit.layer]))).toEqual([
    [["unit/1", 1], ["unit/3", 2]], [["unit/2", 1]], [["wide/1", 1]],
  ]);
  expect(next.pallets[0].placements.map(unit => unit.rotation)).toEqual([90, 90]);
  expect(next.pallets[0].sceneOrigin?.x).toBeCloseTo(-138.1);
  expect(next.pallets[0].sceneOrigin?.y).toBeCloseTo(-38.1);
  expect(palletSceneMatchesPlan(next, draw(next))).toBe(true);
  expect(readPalletReport(buildPalletReportHtml(next, "mm"))).toEqual(next);
  expect(next.generation).toEqual(source.generation);
  const selected = model.entities.filter(entity => entity.name === "Product unit/1" || entity.name === "Product unit/2");
  const forced = planFromPalletScene(source, model, selected.map(entity => entity.id), { type: "group-selection" }, "selection");
  expect(forced.pallets.map(pallet => pallet.placements.length)).toEqual([3]);
  expect(forced.looseStacks?.[0].placements[0].id).toBe("wide/1");
});

it("moves the top unit of the selected 2D stack onto the Shift-selected support", () => {
  const source = generatePalletPlan({ products: [row], rules: DEFAULT_PALLET_RULES },
    { id: "plan", revisionId: "generated", parentRevisionId: null });
  const model = draw(source);
  const select = (unit: string) => model.entities.find(entity => entity.name === `Product ${unit}`)!.id;
  const selected = [select("unit/1"), select("unit/2")];
  const next = planFromPalletScene(source, model, selected, { type: "layer", layer: 2 }, "layer");
  expect(next.pallets.flatMap(pallet => pallet.placements).find(unit => unit.id === "unit/3")).toMatchObject({
    layer: 2, supportId: "unit/2",
  });
  expect(() => planFromPalletScene(source, model, selected, { type: "layer", layer: 3 }, "bad"))
    .toThrow(/supporting stack/);
  expect(palletSceneMatchesPlan(next, draw(next))).toBe(true);
});

it("stacks different selected products in either order and forms a pallet from the stack", () => {
  const inch = 25.4;
  const plan = stagePalletProducts({
    products: [
      { id: "A", jobId: "example", productId: "A", quantity: 1, canRotate: true,
        lengthMm: 24 * inch, widthMm: 7.5 * inch, heightMm: 32 * inch },
      { id: "D", jobId: "example", productId: "D", quantity: 1, canRotate: true,
        lengthMm: 76 * inch, widthMm: 34 * inch, heightMm: 28.5 * inch },
    ],
    rules: DEFAULT_PALLET_RULES,
  }, null, { id: "mixed", revisionId: "start", parentRevisionId: null });
  const model = draw(plan);
  const select = (drawing: DocumentReadModel, product: string) =>
    drawing.entities.find(entity => entity.name === `Product ${product}`)!.id;
  const a = select(model, "A/1");
  const d = select(model, "D/1");
  const stacked = planFromPalletScene(plan, model, [d, a], { type: "stack-selection" }, "stacked");
  expect(planFromPalletScene(plan, model, [a, d], { type: "stack-selection" }, "stacked")).toEqual(stacked);
  expect(stacked.looseStacks).toHaveLength(1);
  expect(draw(stacked).entities.some(e => e.type === "text" && e.text === "D1 / A1")).toBe(true);

  const drawing = draw(stacked);
  const formed = planFromPalletScene(stacked, drawing, [select(drawing, "D/1")], { type: "group-selection" }, "pallet");
  expect(formed.pallets).toHaveLength(1);
  expect(formed.unplaced).toEqual([]);
  const [lower, upper] = formed.pallets[0].placements;
  expect(lower).toMatchObject({ id: "D/1", layer: 1 });
  expect(upper).toMatchObject({ id: "A/1", layer: 2, supportId: lower.id });
  expect((upper.xMm - lower.xMm) / inch).toBeCloseTo(26);
  expect((upper.yMm - lower.yMm) / inch).toBeCloseTo(13.25);
  expect(formed.pallets[0].packedHeightMm! / inch).toBeCloseTo(60.5);
  expect(readPalletReport(buildPalletReportHtml(formed, "in"))).toEqual(formed);

  expect(() => planFromPalletScene(plan, model, [], { type: "drop", sourceId: d, targetId: a }, "overhang"))
    .toThrow(/overhang the support/);
  expect(() => planFromPalletScene(
    { ...plan, rules: { ...plan.rules, maxLayers: 1 } }, model, [d, a], { type: "stack-selection" }, "limit",
  )).toThrow(/1-layer limit/);
});

it("starts 17 separate products, stacks by drop, and forms only the selected pallet", () => {
  const IN = 25.4;
  const products: ProductRow[] = [
    ["A", 6, 24, 7.5, 32],
    ["B", 3, 68, 26.25, 34.5],
    ["C", 6, 68, 23, 22.5],
    ["D", 2, 76, 34, 28.5],
  ].map(([productId, quantity, length, width, height]) => ({
    id: String(productId), jobId: "DEMO-01", productId: String(productId), quantity: Number(quantity),
    lengthMm: Number(length) * IN, widthMm: Number(width) * IN, heightMm: Number(height) * IN, canRotate: true,
  }));
  const rules = { ...DEFAULT_PALLET_RULES, maxLayers: 4 };
  const version = { id: "manual", revisionId: "start", parentRevisionId: null };
  let plan = stagePalletProducts({ products, rules }, null, version);
  expect(plan.looseStacks).toHaveLength(17);
  expect(plan.pallets).toEqual([]);
  expect(plan.unplaced).toHaveLength(17);
  expect(draw(plan).entities.some(e => e.type === "text" && e.text === "A6")).toBe(true);
  expect(palletSceneMatchesPlan(plan, draw(plan))).toBe(true);
  const select = (model: DocumentReadModel, id: string) => model.entities.find(entity => entity.name === `Product ${id}`)!.id;
  function drop(source: string, target: string) {
    const model = draw(plan);
    plan = planFromPalletScene(plan, model, [], { type: "drop", sourceId: select(model, source), targetId: select(model, target) },
      "drop-" + source.replace("/", "-"));
  }
  drop("A/2", "A/1");
  expect(plan.looseStacks).toHaveLength(16);
  expect(draw(plan).entities.some(e => e.type === "text" && e.text === "A1 / A2")).toBe(true);
  drop("A/4", "A/3");
  drop("A/6", "A/5");
  drop("B/2", "B/1");
  drop("B/3", "B/1");
  drop("C/6", "C/5");
  const group = ["B/1", "C/5", "A/1", "A/3", "A/5"];
  const positions = [0, 26.25, 49.25, 56.75, 64.25];
  let model = draw(plan);
  for (const [i, id] of group.entries()) {
    const x = positions[i] * IN;
    const row = products.find(product => id.startsWith(product.id))!;
    model = editGeometry(model, id, () => [
      { x: x + row.widthMm, y: 0 }, { x: x + row.widthMm, y: row.lengthMm },
      { x, y: row.lengthMm }, { x, y: 0 },
    ]);
  }
  const selection = group.map(id => select(model, id));
  const overlap = editGeometry(model, "C/5", points => points.map(p => ({ ...p, x: p.x - IN })));
  expect(() => planFromPalletScene(plan, overlap, selection, { type: "group-selection" }, "overlap"))
    .toThrow(/B and C overlap/);
  plan = planFromPalletScene(plan, model, selection, { type: "group-selection" }, "first-pallet");
  expect(plan.pallets).toHaveLength(1);
  expect(plan.pallets[0].base).toEqual({ lengthMm: 83 * IN, widthMm: 71 * IN });
  expect(plan.pallets[0].placements).toHaveLength(11);
  expect(plan.unplaced).toHaveLength(6);
  expect(plan.looseStacks).toHaveLength(6);
  expect(palletSceneMatchesPlan(plan, draw(plan))).toBe(true);
  const before = plan.pallets[0];
  let next = stagePalletProducts({ products: [...products, { ...products[0], id: "E", productId: "E", quantity: 1 }], rules },
    plan, { ...version, revisionId: "add-row" });
  expect(next.pallets[0]).toEqual(before);
  expect(next.looseStacks).toHaveLength(7);
  model = draw(plan);
  const deck = model.entities.find(entity => entity.name === `Pallet ${before.id}`)!;
  next = planFromPalletScene(plan, model, [deck.id], { type: "release" }, "release");
  expect(next.pallets).toHaveLength(0);
  expect(next.unplaced).toHaveLength(17);
  expect(readPalletReport(buildPalletReportHtml(next, "in"))).toEqual(next);

  drop("D/2", "D/1");
  drop("C/2", "C/1");
  drop("C/4", "C/3");
  model = draw(plan);
  plan = planFromPalletScene(plan, model, [select(model, "D/1")], { type: "group-selection" }, "second-pallet");
  const twoPallets = plan.pallets;
  model = draw(plan);
  const missing = new Set([
    ...twoPallets.map(pallet => `Pallet ${pallet.id}`),
    `Clearance ${twoPallets[1].id}`,
  ]);
  model.entities = model.entities.filter(entity => !missing.has(entity.name ?? ""));
  for (const [i, id] of ["C/1", "C/3"].entries()) {
    const y = 200 * IN + i * products[2].widthMm;
    const x = 200 * IN;
    const { lengthMm, widthMm } = products[2];
    model = editGeometry(model, id, () => [
      { x, y }, { x: x + lengthMm, y }, { x: x + lengthMm, y: y + widthMm }, { x, y: y + widthMm },
    ]);
  }
  const recovered = planFromPalletScene(plan, model, [], { type: "sync" }, "save-draft");
  expect(recovered.pallets).toEqual(twoPallets);
  expect(recovered.looseStacks?.map(stack => stack.origin.y)).toEqual([expect.closeTo(200 * IN), expect.closeTo(223 * IN)]);
  expect(readPalletReport(buildPalletReportHtml(recovered, "in"))).toEqual(recovered);
  plan = planFromPalletScene(plan, model, ["C/1", "C/3"].map(id => select(model, id)), { type: "group-selection" }, "third-pallet");
  expect(plan.pallets.slice(0, 2)).toEqual(twoPallets);
  expect(plan.pallets[2].base).toEqual({ lengthMm: 71 * IN, widthMm: 51 * IN });
  expect(plan.pallets.map(pallet => pallet.placements.length)).toEqual([11, 2, 4]);
  expect(plan.unplaced).toEqual([]);
  expect(palletSceneMatchesPlan(plan, draw(plan))).toBe(true);
  expect(readPalletReport(buildPalletReportHtml(plan, "in"))).toEqual(plan);
});

it("fixes inch values entered as millimetres while keeping an existing pallet and loose stack", () => {
  const products: ProductRow[] = [
    { ...row, id: "D", productId: "D", quantity: 2, lengthMm: 76, widthMm: 34, heightMm: 28.5, sourceUnit: "mm" },
    { ...row, id: "C", productId: "C", quantity: 2, lengthMm: 68, widthMm: 23, sourceUnit: "mm" },
  ];
  let plan = stagePalletProducts({ products, rules: DEFAULT_PALLET_RULES }, null,
    { id: "demo-plan", revisionId: "entered-mm", parentRevisionId: null });
  const select = (model: DocumentReadModel, id: string) => model.entities.find(entity => entity.name === `Product ${id}`)!.id;
  for (const id of ["D", "C"]) {
    const model = draw(plan);
    plan = planFromPalletScene(plan, model, [], {
      type: "drop", sourceId: select(model, `${id}/2`), targetId: select(model, `${id}/1`),
    }, `stack-${id}`);
  }
  const model = draw(plan);
  plan = planFromPalletScene(plan, model, [select(model, "D/1")], { type: "group-selection" }, "pallet-D");
  const fixed = planFromPalletScene(plan, draw(plan), [], { type: "interpret-inches" }, "correct-units");
  expect(fixed.rules).toEqual(plan.rules);
  expect(fixed.products[0]).toMatchObject({ sourceUnit: "in", lengthMm: 76 * 25.4, heightMm: 28.5 * 25.4 });
  expect(fixed.pallets[0]).toMatchObject({ id: plan.pallets[0].id, base: { lengthMm: 79 * 25.4, widthMm: 37 * 25.4 } });
  expect(fixed.pallets[0].placements.map(unit => [unit.id, unit.layer, unit.supportId])).toEqual([
    ["D/1", 1, undefined], ["D/2", 2, "D/1"],
  ]);
  expect(fixed.looseStacks?.[0].placements.map(unit => [unit.id, unit.layer])).toEqual([["C/1", 1], ["C/2", 2]]);
  expect(palletSceneMatchesPlan(fixed, draw(fixed))).toBe(true);
  expect(readPalletReport(buildPalletReportHtml(fixed, "in"))).toEqual(fixed);
  expect(() => planFromPalletScene(fixed, draw(fixed), [], { type: "interpret-inches" }, "repeat"))
    .toThrow(/all products entered in millimetres/);
});
