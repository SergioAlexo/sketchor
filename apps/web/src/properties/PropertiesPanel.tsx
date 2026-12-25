import { TEXT_STYLE_PRESETS, withTransparency } from "@sketchor/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { dynamicSpecOf, paramFields, resetParams, withParamValue } from "@sketchor/core";
import type { BlockDefinition, BlockTreeNode, Command, Entity, HatchEntity, InsertEntity, PolylineEntity, SplineEntity } from "@sketchor/core";
import { parseLin, resetAttributePositions } from "@sketchor/core";
import { typedNumber, type TypedNumberKind } from "@sketchor/core";
import { changeEquation, curveText, paramEnv, PARAMS_TABLE } from "@sketchor/core";
import { GRADIENT_NAMES, blockTree, editableAttributes, isMirroredInsert, withAttributeValues, withInsertArray, withInsertScale, explodeHatchCommands, recreateBoundaryCommands, drawOrderCommands, sameVariantIds, entityArea, entityLength, arcPointAt, arcSweep, bulgeToArc, BUILTIN_LINETYPES, dist, ellipseSweep, nurbsDomain, nurbsPointAt, findClosedRegions, isFullEllipse, layerOf, polylineLength, addSplinePoint, polylineToSpline, rebuildSpline, refitSpline, removeSplinePoint, splineToControlPoints, splineToPolyline, relieveCorners, type ReliefStyle } from "@sketchor/core";
import { TableCells } from "./TableCells";
import { DimOverrides } from "../dimstyles/DimOverrides";
import { CornerRelief } from "../tools/CornerRelief";
import { canBeAnnotative, isAnnotative, scaleOffsetOf, withAnnotative, withScaleAdded, withScaleOffset, withScaleOffsetsReset, withScaleRemoved } from "@sketchor/core";
import { cannotDrive, dimEditValue, dimValueKind, drivingCheck, withDriving, type DimensionEntity } from "@sketchor/core";
import { dimStyleFor, FCF_MODIFIERS, fcfToggleTolerance, fcfWithSymbol, GDT_SYMBOLS, gdtSymbolSvgPath, parseFcf, toleranceWithTextHeight } from "@sketchor/core";
import { bus, doc, selectableEntities, useApp } from "../state/store";
import { workingAnnotationScale } from "../layouts/annotationScale";
import { settingsFromHatch } from "../tools/hatchTool";
import { parseLength } from "../tools/typedInput";
import { useTextStyleUi } from "../textstyles/textStyleUi";
import { factorFromMm, formatArea, formatLength, type DisplayUnit } from "../units";
import { automaticColour, useTheme } from "../theme/themeStore";
import { t, tOr, type MessageId } from "../i18n";
import { coreText } from "../i18n/coreText";

/** File-format keyword and frame syntax: the same in every language. */
const BYLAYER = "BYLAYER";
const FCF_EXAMPLE = "position|Ø0.5(M)|A|B";

/**
 * Properties panel (roadmap T-28): what's selected, as numbers you can
 * edit. A common section (layer, colour, construction) applies to the
 * whole selection; with exactly one entity selected its geometry is laid
 * out field by field — coordinates, radius, angles, text — plus the
 * read-only figures AutoCAD's Quick Properties shows (length, area,
 * circumference). Every edit is one `update-entity` per entity, so it
 * undoes like anything else.
 *
 * Lengths are shown and typed in the tab's display unit; angles in
 * degrees. A field commits on Enter or blur and reverts on Escape.
 */
export function PropertiesPanel({ onClose }: { onClose: () => void }) {
  const automatic = useTheme((s) => automaticColour(s.tokens));
  const selection = useApp((s) => s.selection);
  const revision = useApp((s) => s.revision);
  const layers = useApp((s) => s.layers);
  const unit = useApp((s) => s.displayUnit);
  const entities = useMemo(
    () => selection.map((id) => doc.get(id)).filter((e): e is Entity => !!e),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, revision],
  );

  const applyAll = (patch: (e: Entity) => Entity) => {
    const commands: Command[] = entities.map((e) => ({ type: "update-entity", entity: patch(e) }));
    if (commands.length === 1) bus.execute(commands[0]);
    else if (commands.length > 1) bus.execute({ type: "batch", commands });
    useApp.getState().syncLayersFromDoc?.();
  };

  const reorder = (move: "front" | "back") => {
    for (const command of drawOrderCommands(doc, entities.map((e) => e.id), move)) bus.execute(command);
  };

  const common = (key: "layer" | "color" | "construction" | "linetype" | "lineweight" | "linetypeScale") => {
    const values = new Set(entities.map((e) => (key === "layer" ? layerOf(e) : String(e[key] ?? ""))));
    return values.size === 1 ? [...values][0] : null;
  };

  const transparencies = new Set(entities.map((e) => e.transparency ?? 0));
  const transparency = transparencies.size === 1 ? [...transparencies][0] : null;

  return (
    <aside className="propspanel" data-testid="properties-panel">
      <div className="layerpanel-header">
        <span>{t("props.heading")}</span>
        <button className="btn ghost sm" onClick={onClose} title={t("common.close")}>
          ✕
        </button>
      </div>
      {entities.length === 0 ? (
        <div className="propspanel-empty">{t("props.empty")}</div>
      ) : (
        <div className="propspanel-body">
          <div className="propspanel-summary" data-testid="properties-summary">
            {summarize(entities)}
          </div>
          <Section title={t("props.common")}>
            <Row label={t("props.layer")}>
              <select
                className="propspanel-input"
                value={common("layer") ?? ""}
                data-testid="prop-layer"
                onChange={(e) => {
                  const layer = e.target.value;
                  applyAll((en) => (layer === "0" ? stripKey(en, "layer") : { ...en, layer }));
                }}
              >
                {common("layer") === null && <option value="">{t("props.varies")}</option>}
                {layers.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Row>
            <Row label={t("props.color")}>
              <TextField
                value={common("color") ?? ""}
                placeholder={common("color") === null ? t("props.varies") : t("props.colorDefault")}
                testId="prop-color"
                onCommit={(v) => applyAll((en) => (v.trim() ? { ...en, color: v.trim() } : stripKey(en, "color")))}
              />
              <input
                type="color"
                className="propspanel-swatch"
                value={cssToHex(common("color") ?? "") ?? automatic}
                onChange={(e) => applyAll((en) => ({ ...en, color: e.target.value }))}
                title={t("props.pickColor")}
              />
            </Row>
            <Row label={t("props.linetype")}>
              <select
                className="propspanel-input"
                value={common("linetype") ?? ""}
                data-testid="prop-linetype"
                onChange={(e) => {
                  const linetype = e.target.value;
                  applyAll((en) => (linetype ? { ...en, linetype } : stripKey(en, "linetype")));
                }}
              >
                <option value="">{BYLAYER}</option>
                {Object.values(BUILTIN_LINETYPES).map((lt) => (
                  <option key={lt.name} value={lt.name}>
                    {lt.name}
                  </option>
                ))}
                {doc.records("linetypes").map((lt) => (
                  <option key={`custom-${lt.name}`} value={lt.name}>
                    {lt.name}
                  </option>
                ))}
              </select>
              <LoadLinButton />
            </Row>
            <Row label={t("props.lineweight")}>
              <TextField
                value={common("lineweight") ?? ""}
                placeholder={common("lineweight") === null ? t("props.varies") : BYLAYER}
                testId="prop-lineweight"
                onCommit={(v) => {
                  if (!v.trim()) return applyAll((en) => stripKey(en, "lineweight"));
                  return commitNumber(v, "number", (n) => applyAll((en) => (n >= 0 ? { ...en, lineweight: n } : stripKey(en, "lineweight"))));
                }}
              />
            </Row>
            <Row label={t("props.linetypeScale")}>
              <TextField
                value={common("linetypeScale") ?? ""}
                placeholder={common("linetypeScale") === null ? t("props.varies") : "1"}
                testId="prop-linetype-scale"
                onCommit={(v) => {
                  if (!v.trim()) return applyAll((en) => stripKey(en, "linetypeScale"));
                  return commitNumber(v, "number", (n) => applyAll((en) => (n > 0 && n !== 1 ? { ...en, linetypeScale: n } : stripKey(en, "linetypeScale"))));
                }}
              />
            </Row>
            <Row label={t("props.transparencyPct")}>
              <TextField
                value={transparency === null || transparency <= 0 ? "" : String(Math.round(transparency * 1000) / 10)}
                placeholder={transparency === null ? t("props.varies") : "0"}
                testId="prop-transparency"
                onCommit={(v) => {
                  const n = v.trim() === "" ? 0 : Number(v.replace("%", ""));
                  if (Number.isFinite(n)) applyAll((en) => withTransparency(en, Math.min(100, Math.max(0, n)) / 100));
                }}
              />
            </Row>
            <Row label={t("props.construction")}>
              <input
                type="checkbox"
                data-testid="prop-dashed"
                checked={common("construction") === "true"}
                ref={(el) => {
                  if (el) el.indeterminate = common("construction") === null;
                }}
                onChange={(e) => applyAll((en) => (e.target.checked ? { ...en, construction: true } : stripKey(en, "construction")))}
              />
            </Row>
            <div className="propspanel-row propspanel-actions">
              <button className="btn ghost sm" data-testid="prop-draw-front" title={t("props.frontTitle")} onClick={() => reorder("front")}>
                {t("props.front")}
              </button>
              <button className="btn ghost sm" data-testid="prop-draw-back" title={t("props.backTitle")} onClick={() => reorder("back")}>
                {t("props.back")}
              </button>
            </div>
          </Section>
          <CustomBlockParams entities={entities} applyAll={applyAll} />
          {entities.length === 1 && entities[0]!.type === "insert" && <TableCells insert={entities[0] as InsertEntity} />}
          <AnnotativeSection entities={entities} applyAll={applyAll} unit={unit} />
          {entities.length === 1 && entities[0].type === "dimension" && entities[0].kind === "tolerance" && <ToleranceFrame key={entities[0].id} dim={entities[0]} />}
          {entities.length === 1 && entities[0].type === "dimension" && entities[0].kind === "weld" && (
            <div className="propspanel-row" title={t("props.weldTitle")}>
              <span>{t("props.weld")}</span>
              <input key={entities[0].id + entities[0].textOverride} type="text" data-testid="prop-weld" defaultValue={entities[0].textOverride ?? ""} onBlur={(e) => e.target.value !== (entities[0] as DimensionEntity).textOverride && bus.execute({ type: "update-entity", entity: { ...(entities[0] as DimensionEntity), textOverride: e.target.value } })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
            </div>
          )}
          {entities.length === 1 && entities[0].type === "dimension" && <DimensionDriving key={entities[0].id} dim={entities[0]} unit={unit} />}
          <DimOverrides />
          <CornerRelief />
          {entities.length === 1 && <Geometry entity={entities[0]} unit={unit} />}
        </div>
      )}
    </aside>
  );
}

function stripKey(e: Entity, key: "layer" | "color" | "construction" | "linetype" | "lineweight" | "linetypeScale" | "style" | "halign" | "valign" | "widthFactor" | "oblique" | "twist"): Entity {
  const copy = { ...e } as Record<string, unknown>;
  delete copy[key];
  return copy as unknown as Entity;
}

function summarize(entities: Entity[]): string {
  if (entities.length === 1) return `${kindCount(entities[0].type, 1)}${entities[0].name ? ` · ${entities[0].name}` : ""}`;
  const counts = new Map<string, number>();
  for (const e of entities) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  return t("props.selected", { count: entities.length, list: [...counts].map(([type, n]) => kindCount(type, n)).join(", ") });
}

function kindCount(type: string, count: number): string {
  return tOr(`kind.${type}`, `${count} ${type}`, { count });
}

function cssToHex(c: string): string | null {
  return /^#[0-9a-f]{6}$/i.test(c) ? c : null;
}

/* ------------------------------- geometry -------------------------------- */

function Geometry({ entity, unit }: { entity: Entity; unit: DisplayUnit }) {
  const update = (e: Entity) => bus.execute({ type: "update-entity", entity: e });
  const deg = (rad: number) => (rad * 180) / Math.PI;
  const rad = (d: number) => (d * Math.PI) / 180;
  switch (entity.type) {
    case "line": {
      const len = dist(entity.a, entity.b);
      const ang = Math.atan2(entity.b.y - entity.a.y, entity.b.x - entity.a.x);
      return (
        <Section title={t("props.line")}>
          <PointRow label={t("props.start")} p={entity.a} unit={unit} onCommit={(p) => update({ ...entity, a: p })} testId="prop-a" />
          <PointRow label={t("props.end")} p={entity.b} unit={unit} onCommit={(p) => update({ ...entity, b: p })} testId="prop-b" />
          <LengthRow
            label={t("props.length")}
            value={len}
            unit={unit}
            testId="prop-length"
            onCommit={(v) => {
              if (len < 1e-12 || v <= 0) return;
              update({ ...entity, b: { x: entity.a.x + (Math.cos(ang) * v), y: entity.a.y + (Math.sin(ang) * v) } });
            }}
          />
          <NumberRow
            label={t("common.angle")}
            value={deg(ang)}
            suffix="°"
            testId="prop-angle"
            onCommit={(v) => update({ ...entity, b: { x: entity.a.x + Math.cos(rad(v)) * len, y: entity.a.y + Math.sin(rad(v)) * len } })}
          />
        </Section>
      );
    }
    case "circle":
      return (
        <Section title={t("props.circle")}>
          <PointRow label={t("props.center")} p={entity.center} unit={unit} onCommit={(p) => update({ ...entity, center: p })} testId="prop-center" />
          <LengthRow label={t("props.radius")} value={entity.radius} unit={unit} testId="prop-radius" onCommit={(v) => v > 0 && update({ ...entity, radius: v })} />
          <LengthRow label={t("props.diameter")} value={entity.radius * 2} unit={unit} testId="prop-diameter" onCommit={(v) => v > 0 && update({ ...entity, radius: v / 2 })} />
          <ReadRow label={t("props.circumference")} value={formatLength(2 * Math.PI * entity.radius, unit)} />
          <ReadRow label={t("props.area")} value={formatArea(Math.PI * entity.radius * entity.radius, unit)} />
        </Section>
      );
    case "arc": {
      const sweep = arcSweep(entity.startAngle, entity.endAngle, entity.ccw);
      return (
        <Section title={t("props.arc")}>
          <PointRow label={t("props.center")} p={entity.center} unit={unit} onCommit={(p) => update({ ...entity, center: p })} testId="prop-center" />
          <LengthRow label={t("props.radius")} value={entity.radius} unit={unit} testId="prop-radius" onCommit={(v) => v > 0 && update({ ...entity, radius: v })} />
          <NumberRow label={t("props.start")} value={deg(entity.startAngle)} suffix="°" testId="prop-start" onCommit={(v) => update({ ...entity, startAngle: rad(v) })} />
          <NumberRow label={t("props.end")} value={deg(entity.endAngle)} suffix="°" testId="prop-end" onCommit={(v) => update({ ...entity, endAngle: rad(v) })} />
          <Row label={t("props.direction")}>
            <select className="propspanel-input" value={entity.ccw ? "ccw" : "cw"} onChange={(e) => update({ ...entity, ccw: e.target.value === "ccw" })}>
              <option value="ccw">{t("props.ccw")}</option>
              <option value="cw">{t("props.cw")}</option>
            </select>
          </Row>
          <ReadRow label={t("props.sweep")} value={`${round(deg(sweep))}°`} />
          <ReadRow label={t("props.length")} value={formatLength(entity.radius * sweep, unit)} />
          <ReadRow label={t("props.startPoint")} value={fmtPoint(arcPointAt(entity.center, entity.radius, entity.startAngle), unit)} />
          <ReadRow label={t("props.endPoint")} value={fmtPoint(arcPointAt(entity.center, entity.radius, entity.endAngle), unit)} />
        </Section>
      );
    }
    case "ellipse": {
      const major = Math.hypot(entity.majorAxis.x, entity.majorAxis.y);
      const full = isFullEllipse(entity);
      const rotation = (Math.atan2(entity.majorAxis.y, entity.majorAxis.x) * 180) / Math.PI;
      const setMajor = (length: number, angleDeg: number) =>
        length > 0 && update({ ...entity, majorAxis: { x: length * Math.cos(rad(angleDeg)), y: length * Math.sin(rad(angleDeg)) } });
      return (
        <Section title={full ? t("props.ellipse") : t("props.ellipticalArc")}>
          <PointRow label={t("props.center")} p={entity.center} unit={unit} onCommit={(p) => update({ ...entity, center: p })} testId="prop-center" />
          <LengthRow label={t("props.majorRadius")} value={major} unit={unit} testId="prop-major" onCommit={(v) => setMajor(v, rotation)} />
          <LengthRow label={t("props.minorRadius")} value={major * entity.ratio} unit={unit} testId="prop-minor" onCommit={(v) => v > 0 && major > 0 && update({ ...entity, ratio: Math.min(1, v / major) })} />
          <NumberRow label={t("props.rotation")} value={round(rotation)} suffix="°" testId="prop-rotation" onCommit={(v) => setMajor(major, v)} />
          {full ? null : (
            <>
              <NumberRow label={t("props.start")} value={deg(entity.start)} suffix="°" testId="prop-start" onCommit={(v) => update({ ...entity, start: rad(v) })} />
              <NumberRow label={t("props.end")} value={deg(entity.end)} suffix="°" testId="prop-end" onCommit={(v) => update({ ...entity, end: rad(v) })} />
              <ReadRow label={t("props.sweep")} value={`${round(deg(ellipseSweep(entity)))}°`} />
            </>
          )}
          <ReadRow label={full ? t("props.perimeter") : t("props.length")} value={formatLength(entityLength(entity) ?? 0, unit)} />
          {full && <ReadRow label={t("props.area")} value={formatArea(entityArea(entity) ?? 0, unit)} />}
        </Section>
      );
    }
    case "spline": {
      const [lo, hi] = nurbsDomain(entity);
      const rational = entity.weights?.some((w) => w !== 1) ?? false;
      return (
        <Section title={t("props.spline")}>
          <ReadRow label={t("props.degree")} value={String(entity.degree)} />
          <ReadRow label={t("props.controlPoints")} value={String(entity.controlPoints.length)} />
          <ReadRow label={t("props.fitPoints")} value={entity.fitPoints ? String(entity.fitPoints.length) : t("props.noFitPoints")} />
          <ReadRow label={t("props.kind")} value={rational ? t("props.rational") : t("props.nonRational")} />
          <ReadRow label={t("props.length")} value={formatLength(entityLength(entity) ?? 0, unit)} />
          {entityArea(entity) !== null && <ReadRow label={t("props.area")} value={formatArea(entityArea(entity) ?? 0, unit)} />}
          <ReadRow label={t("props.startPoint")} value={fmtPoint(nurbsPointAt(entity, lo), unit)} />
          <ReadRow label={t("props.endPoint")} value={fmtPoint(nurbsPointAt(entity, hi), unit)} />
          <Row label={t("props.closed")}>
            <input type="checkbox" checked={entity.closed} data-testid="prop-closed" onChange={(e) => update({ ...entity, closed: e.target.checked })} />
          </Row>
          {entity.equation && <SplineEquation key={entity.id} entity={entity} />}
          <SplineActions entity={entity} />
          <SplineHandles entity={entity} unit={unit} />
        </Section>
      );
    }
    case "hatch": {
      const p = entity.paint;
      return (
        <Section title={t("props.hatch")}>
          <ReadRow label={t("props.loops")} value={String(entity.loops.length)} />
          {entityArea(entity) !== null && <ReadRow label={t("props.area")} value={formatArea(entityArea(entity)!, unit)} />}
          {entity.sources && entity.sources.length > 0 && (
            <ReadRow label={t("props.boundary")} value={entity.boundaryLost ? t("props.boundaryLost") : entity.associative ? t("props.associative") : t("props.notAssociative")} />
          )}
          {p.kind === "pattern" ? (
            <>
              <Row label={t("props.pattern")}>
                <TextField
                  value={p.name}
                  testId="prop-hatch-pattern"
                  onCommit={(v) => {
                    const { def: _def, ...rest } = p;
                    void _def;
                    if (v) update({ ...entity, paint: { ...rest, name: v } });
                  }}
                />
              </Row>
              <NumberRow label={t("common.scale")} value={p.scale} testId="prop-hatch-scale" onCommit={(v) => v > 0 && update({ ...entity, paint: { ...p, scale: v } })} />
              <NumberRow label={t("common.angle")} value={round(p.angle)} suffix="°" testId="prop-hatch-angle" onCommit={(v) => update({ ...entity, paint: { ...p, angle: v } })} />
            </>
          ) : p.kind === "solid" ? (
            <ReadRow label={t("props.solidColor")} value={p.color} />
          ) : (
            <>
              <Row label={t("props.gradient")}>
                <select value={p.name.toUpperCase()} data-testid="prop-hatch-gradient" onChange={(e) => update({ ...entity, paint: { ...p, name: e.target.value } })}>
                  {GRADIENT_NAMES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </Row>
              <NumberRow label={t("common.angle")} value={round(p.angle)} suffix="°" testId="prop-hatch-grad-angle" onCommit={(v) => update({ ...entity, paint: { ...p, angle: v } })} />
              <Row label={t("props.colorN", { n: 1 })}>
                <TextField value={p.colors[0]} testId="prop-hatch-grad-c1" onCommit={(v) => v && update({ ...entity, paint: { ...p, colors: [v, p.colors[1]] } })} />
              </Row>
              <Row label={t("props.colorN", { n: 2 })}>
                <TextField value={p.colors[1] ?? ""} testId="prop-hatch-grad-c2" onCommit={(v) => update({ ...entity, paint: { ...p, colors: v ? [p.colors[0], v] : [p.colors[0]] } })} />
              </Row>
            </>
          )}
          {p.kind === "pattern" && (
            <Row label={t("props.background")}>
              <TextField value={entity.backgroundColor ?? ""} testId="prop-hatch-bg" onCommit={(v) => update(withBackground(entity, v))} />
            </Row>
          )}
          {p.kind === "pattern" && <PointRow label={t("props.origin")} p={p.origin ?? { x: 0, y: 0 }} unit={unit} testId="prop-hatch-origin" onCommit={(o) => update({ ...entity, paint: { ...p, origin: o } })} />}
          <Row label={t("props.islands")}>
            <select
              value={entity.style}
              data-testid="prop-hatch-style"
              onChange={(e) => update({ ...entity, style: e.target.value as typeof entity.style })}
            >
              <option value="normal">{t("props.islandNormal")}</option>
              <option value="outer">{t("props.islandOuter")}</option>
              <option value="ignore">{t("props.islandIgnore")}</option>
            </select>
          </Row>
          <HatchActions entity={entity} />
        </Section>
      );
    }
    case "polyline":
      return <PolylineGeometry entity={entity} unit={unit} />;
    case "point":
      return (
        <Section title={t("props.point")}>
          <PointRow label={t("props.position")} p={entity.p} unit={unit} onCommit={(p) => update({ ...entity, p })} testId="prop-p" />
        </Section>
      );
    case "text":
      return (
        <Section title={t("props.text")}>
          <Row label={t("props.text")}>
            <TextField value={entity.text} testId="prop-text" onCommit={(v) => update({ ...entity, text: v })} />
          </Row>
          <PointRow label={t("props.position")} p={entity.at} unit={unit} onCommit={(p) => update({ ...entity, at: p })} testId="prop-at" />
          <LengthRow label={t("common.height")} value={entity.height} unit={unit} testId="prop-height" onCommit={(v) => v > 0 && update({ ...entity, height: v })} />
          <NumberRow label={t("props.rotation")} value={deg(entity.rotation)} suffix="°" testId="prop-rotation" onCommit={(v) => update({ ...entity, rotation: rad(v) })} />
          <Row label={t("props.style")}>
            <select
              className="propspanel-input"
              value={entity.style ?? "Standard"}
              data-testid="prop-text-style"
              onChange={(e) => {
                const name = e.target.value;
                const preset = TEXT_STYLE_PRESETS.find((s) => s.name === name);
                const next = name === "Standard" ? stripKey(entity, "style") : { ...entity, style: name };
                // Picking a built-in preset the drawing doesn't have yet adds it to the table in the same undo step.
                if (preset && !doc.hasRecord("textStyles", name)) {
                  bus.execute({ type: "batch", commands: [{ type: "put-table-record", table: "textStyles", record: preset }, { type: "update-entity", entity: next }] });
                } else update(next);
              }}
            >
              {[...new Set(["Standard", ...TEXT_STYLE_PRESETS.map((s) => s.name), ...doc.records("textStyles").map((r) => r.name)])].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
            <button className="btn ghost sm" data-testid="prop-text-styles" title={t("props.stylesTitle")} onClick={() => useTextStyleUi.getState().setOpen(true)}>
              {t("props.manage")}
            </button>
          </Row>
          <Row label={t("props.align")}>
            <select
              className="propspanel-input"
              value={`${entity.halign ?? "left"}/${entity.valign ?? "baseline"}`}
              data-testid="prop-text-align"
              onChange={(e) => {
                const [h, v] = e.target.value.split("/");
                const base = stripKey(stripKey(entity, "halign"), "valign");
                update({ ...base, ...(h !== "left" ? { halign: h as "center" | "right" } : {}), ...(v !== "baseline" ? { valign: v as "bottom" | "middle" | "top" } : {}) });
              }}
            >
              {["left", "center", "right"].flatMap((h) => ["baseline", "bottom", "middle", "top"].map((v) => (
                <option key={`${h}/${v}`} value={`${h}/${v}`}>{t(`props.align.${h}` as MessageId)} / {t(`props.align.${v}` as MessageId)}</option>
              )))}
            </select>
          </Row>
          <NumberRow label={t("props.widthFactor")} value={entity.widthFactor ?? 1} testId="prop-text-width" onCommit={(v) => update(v > 0 && v !== 1 ? { ...entity, widthFactor: v } : stripKey(entity, "widthFactor"))} />
          <NumberRow label={t("props.oblique")} value={entity.oblique ?? 0} suffix="°" testId="prop-text-oblique" onCommit={(v) => update(v ? { ...entity, oblique: v } : stripKey(entity, "oblique"))} />
        </Section>
      );
    case "viewport":
      return (
        <Section title={t("props.viewport")}>
          <PointRow label={t("props.viewportCenter")} p={entity.center} unit={unit} onCommit={(p) => update({ ...entity, center: p })} testId="prop-center" />
          <LengthRow label={t("props.width")} value={entity.width} unit={unit} testId="prop-width" onCommit={(v) => v > 0 && update({ ...entity, width: v })} />
          <LengthRow label={t("common.height")} value={entity.height} unit={unit} testId="prop-height" onCommit={(v) => v > 0 && update({ ...entity, height: v })} />
          <NumberRow label={t("props.viewportScale")} value={entity.scale} testId="prop-vp-scale" onCommit={(v) => v > 0 && update({ ...entity, scale: v })} />
          <NumberRow label={t("props.viewportTwist")} value={((entity.twist ?? 0) * 180) / Math.PI} suffix="°" testId="prop-vp-twist" onCommit={(v) => update(v % 360 ? { ...entity, twist: (v * Math.PI) / 180 } : stripKey(entity, "twist"))} />
          <Row label={t("props.locked")}>
            <input type="checkbox" checked={!!entity.locked} data-testid="prop-vp-locked" onChange={(ev) => update(ev.target.checked ? { ...entity, locked: true } : (({ locked: _l, ...rest }) => rest)(entity))} />
          </Row>
          <Row label={t("props.frozenLayers")}>
            <input
              type="text"
              defaultValue={(entity.frozenLayers ?? []).join(", ")}
              key={(entity.frozenLayers ?? []).join(",")}
              data-testid="prop-vp-frozen"
              onBlur={(ev) => {
                const names = ev.target.value.split(",").map((n) => n.trim()).filter(Boolean);
                update(names.length ? { ...entity, frozenLayers: names } : (({ frozenLayers: _f, ...rest }) => rest)(entity));
              }}
            />
          </Row>
        </Section>
      );
    case "image":
      return (
        <Section title={t("props.image")}>
          <PointRow label={t("props.insert")} p={entity.insert} unit={unit} onCommit={(p) => update({ ...entity, insert: p })} testId="prop-insert" />
          <LengthRow label={t("props.width")} value={entity.width} unit={unit} testId="prop-width" onCommit={(v) => v > 0 && update({ ...entity, width: v })} />
          <LengthRow label={t("common.height")} value={entity.height} unit={unit} testId="prop-height" onCommit={(v) => v > 0 && update({ ...entity, height: v })} />
          <NumberRow label={t("props.rotation")} value={deg(entity.rotation)} suffix="°" testId="prop-rotation" onCommit={(v) => update({ ...entity, rotation: rad(v) })} />
        </Section>
      );
    case "insert":
      return <InsertGeometry entity={entity} unit={unit} />;
    default:
      return null; // a kind with no geometry editor yet
  }
}

/** B-10: an insert's placement, scale (with a uniform lock), array, attribute values and block swap. */
function InsertGeometry({ entity, unit }: { entity: InsertEntity; unit: DisplayUnit }) {
  const [lock, setLock] = useState(false);
  const update = (e: Entity) => bus.execute({ type: "update-entity", entity: e });
  const def = doc.getRecord("blocks", entity.block) as BlockDefinition | undefined;
  const names = (doc.records("blocks") as BlockDefinition[]).map((b) => b.name);
  const arr = entity.array;
  const f = factorFromMm(unit);
  const deg = (r: number) => (r * 180) / Math.PI;
  const attrs = editableAttributes(doc, entity);
  const tree = blockTree(doc, entity.block);
  const renderTree = (nodes: BlockTreeNode[], depth = 0): React.ReactNode =>
    nodes.map((n) => (
      <div key={`${depth}-${n.block}`} className="straighten-hint" style={{ paddingLeft: 8 + depth * 10 }}>
        {n.block} x{n.count}
        {renderTree(n.children, depth + 1)}
      </div>
    ));
  return (
    <Section title={t("props.block")}>
      <Row label={t("props.block")}>
        <select
          value={entity.block}
          data-testid="prop-block"
          onChange={(e) => {
            const to = e.target.value;
            if (to && to !== entity.block) update({ ...entity, block: to });
          }}
        >
          {!def && <option value={entity.block}>{t("props.missingBlock", { name: entity.block })}</option>}
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </Row>
      <PointRow label={t("props.insert")} p={entity.insert} unit={unit} onCommit={(p) => update({ ...entity, insert: p })} testId="prop-insert" />
      <NumberRow label={t("props.scaleX")} value={entity.scale.x} testId="prop-scale-x" onCommit={(v) => update(withInsertScale(entity, def, "x", v, lock))} />
      <NumberRow label={t("props.scaleY")} value={entity.scale.y} testId="prop-scale-y" onCommit={(v) => update(withInsertScale(entity, def, "y", v, lock))} />
      <Row label={t("props.uniform")}>
        <input type="checkbox" checked={lock || !!def?.scaleUniformly} disabled={!!def?.scaleUniformly} data-testid="prop-scale-lock" onChange={(e) => setLock(e.target.checked)} />
        {isMirroredInsert(entity) && <span className="straighten-hint"> {t("props.mirrored")}</span>}
      </Row>
      <NumberRow label={t("props.rotation")} suffix="°" value={deg(entity.rotation)} testId="prop-rotation" onCommit={(v) => update({ ...entity, rotation: (v * Math.PI) / 180 })} />
      <NumberRow label={t("props.columns")} value={arr?.cols ?? 1} testId="prop-array-cols" onCommit={(v) => update(withInsertArray(entity, { cols: v }))} />
      <NumberRow label={t("props.rows")} value={arr?.rows ?? 1} testId="prop-array-rows" onCommit={(v) => update(withInsertArray(entity, { rows: v }))} />
      {arr && (
        <>
          <NumberRow label={`${t("props.columnSpacing")} (${unit})`} value={arr.colSpacing * f} testId="prop-array-colsp" onCommit={(v) => update(withInsertArray(entity, { colSpacing: v / f }))} />
          <NumberRow label={`${t("props.rowSpacing")} (${unit})`} value={arr.rowSpacing * f} testId="prop-array-rowsp" onCommit={(v) => update(withInsertArray(entity, { rowSpacing: v / f }))} />
        </>
      )}
      {attrs.map((a) => (
        <Row key={a.tag} label={a.prompt || a.tag}>
          <TextField
            value={entity.attributes[a.tag] ?? ""}
            placeholder={a.default ?? ""}
            testId={`prop-attr-${a.tag}`}
            onCommit={(v) => update(withAttributeValues(entity, { [a.tag]: v }))}
          />
        </Row>
      ))}
      {entity.attributePositions && (
        <div className="propspanel-row propspanel-actions">
          <button className="btn ghost sm" data-testid="prop-attr-reset-positions" title={t("props.resetTextsTitle")} onClick={() => update(resetAttributePositions(entity))}>
            {t("props.resetTexts")}
          </button>
        </div>
      )}
      {tree.length > 0 && (
        <div data-testid="prop-block-tree">
          <div className="straighten-hint">{t("props.contains")}</div>
          {renderTree(tree)}
        </div>
      )}
    </Section>
  );
}

/**
 * D-08/L-05: the "Annotative" section: a flag on text, mtext, dimensions, leaders, hatches and block inserts, the scales the
 * object supports, and "Add current scale" (the model-space annotation scale). Applies to the whole selection.
 */
function AnnotativeSection({ entities, applyAll, unit }: { entities: Entity[]; applyAll: (patch: (e: Entity) => Entity) => void; unit: DisplayUnit }) {
  const able = entities.filter(canBeAnnotative);
  if (able.length === 0) return null;
  const current = workingAnnotationScale();
  const on = able.filter(isAnnotative).length;
  const lists = new Set(able.filter(isAnnotative).map((e) => (e.annoScales?.length ? e.annoScales.join(", ") : t("props.allScales"))));
  const only = (fn: (e: Entity) => Entity | null) => applyAll((e) => (canBeAnnotative(e) ? (fn(e) ?? e) : e));
  return (
    <Section title={t("props.annotative")}>
      <div data-testid="prop-annotative">
        <Row label={t("props.annotative")}>
          <input
            type="checkbox"
            data-testid="prop-annotative-flag"
            checked={on === able.length}
            ref={(el) => {
              if (el) el.indeterminate = on > 0 && on < able.length;
            }}
            onChange={(e) => only((en) => withAnnotative(en, e.target.checked, current))}
          />
        </Row>
        {on > 0 && (
          <>
            <ReadRow label={t("props.scales")} value={lists.size === 1 ? [...lists][0] : t("props.mixedScales")} />
            <div className="propspanel-row propspanel-actions">
              <button className="btn ghost sm" data-testid="prop-annotative-add" title={t("props.addScaleTitle", { scale: current })} onClick={() => only((en) => withScaleAdded(en, current))}>
                {t("props.addScale", { scale: current })}
              </button>
              <button className="btn ghost sm" data-testid="prop-annotative-remove" title={t("props.removeScaleTitle", { scale: current })} onClick={() => only((en) => withScaleRemoved(en, current))}>
                {t("props.removeScale", { scale: current })}
              </button>
            </div>
            {able.length === 1 && able[0].type !== "hatch" && (
              // D-08: where this object sits at the current scale only (a per-scale position override).
              <PointRow
                label={t("props.offsetAt", { scale: current })}
                p={scaleOffsetOf(able[0], current) ?? { x: 0, y: 0 }}
                unit={unit}
                testId="prop-annotative-offset"
                onCommit={(p) => {
                  const was = scaleOffsetOf(able[0], current) ?? { x: 0, y: 0 };
                  only((en) => withScaleOffset(en, current, { x: p.x - was.x, y: p.y - was.y }));
                }}
              />
            )}
            {able.some((e) => isAnnotative(e) && e.annoOffsets) && (
              <div className="propspanel-row propspanel-actions">
                <button className="btn ghost sm" data-testid="prop-annotative-reset" title={t("props.resetScalesTitle")} onClick={() => only(withScaleOffsetsReset)}>
                  {t("props.resetScales")}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Section>
  );
}

/**
 * B-22: the "Custom" section of a dynamic block — one control per parameter
 * (number with its value set as a list, dropdown for visibility/lookup, flip
 * toggle) plus "Reset block". Shown when every selected entity is an insert of
 * the same dynamic block; an edit applies to all of them.
 */
function CustomBlockParams({ entities, applyAll }: { entities: Entity[]; applyAll: (patch: (e: Entity) => Entity) => void }) {
  const first = entities[0];
  if (!first || first.type !== "insert" || !entities.every((e) => e.type === "insert" && e.block === first.block)) return null;
  const def = doc.getRecord("blocks", first.block) as BlockDefinition | undefined;
  if (!def || !dynamicSpecOf(def)) return null;
  const fields = paramFields(def, first);
  const set = (key: string, value: number | string) => applyAll((e) => (e.type === "insert" ? withParamValue(def, e, key, value) : e));
  const deg = (r: number) => Math.round(((r * 180) / Math.PI) * 1000) / 1000;
  return (
    <Section title={t("props.custom")}>
      <div data-testid="prop-custom">
        {fields.map((f) => (
          <Row key={f.key} label={paramLabel(f)}>
            {f.control === "choice" || (f.control === "number" && f.options) ? (
              <select
                className="propspanel-input"
                value={String(f.value)}
                data-testid={`prop-param-${f.key}`}
                onChange={(e) => set(f.key, f.control === "choice" ? e.target.value : Number(e.target.value))}
              >
                {(f.options ?? []).map((o) => (
                  <option key={String(o)} value={String(o)}>
                    {String(o)}
                  </option>
                ))}
              </select>
            ) : f.control === "toggle" ? (
              <input type="checkbox" checked={f.value === 1} data-testid={`prop-param-${f.key}`} onChange={(e) => set(f.key, e.target.checked ? 1 : 0)} />
            ) : (
              <TextField
                value={String(f.control === "angle" ? deg(Number(f.value)) : round(Number(f.value)))}
                testId={`prop-param-${f.key}`}
                onCommit={(v) => commitNumber(v, f.control === "angle" ? "degrees" : "number", (n) => set(f.key, f.control === "angle" ? (n * Math.PI) / 180 : n))}
              />
            )}
          </Row>
        ))}
        <Row label="">
          <button className="btn ghost sm" data-testid="prop-param-reset" onClick={() => applyAll((e) => (e.type === "insert" ? resetParams(e) : e))}>
            {t("props.resetBlock")}
          </button>
          <button
            className="btn ghost sm"
            data-testid="prop-param-select-same"
            title={t("props.selectSameTitle")}
            onClick={() => useApp.getState().setSelection(sameVariantIds(def, selectableEntities(), entities))}
          >
            {t("props.selectSame")}
          </button>
        </Row>
      </div>
    </Section>
  );
}

/** The core names a polar parameter's second field "<name> angle"; the name is the user's own. */
function paramLabel(f: { key: string; label: string }): string {
  return f.key.endsWith(".angle") && f.label.endsWith(" angle") ? t("props.paramAngle", { name: f.label.slice(0, -" angle".length) }) : f.label;
}

/** Show-CVs toggle and the end-tangent handles of a fit spline (C-07). */
function SplineHandles({ entity, unit }: { entity: SplineEntity; unit: DisplayUnit }) {
  const showCvs = useApp((s) => s.showSplineCvs);
  const setShowCvs = useApp((s) => s.setShowSplineCvs);
  const update = (e: Entity | null) => e && bus.execute({ type: "update-entity", entity: e });
  const first = entity.fitPoints?.[0];
  const last = entity.fitPoints?.[entity.fitPoints.length - 1];
  return (
    <>
      <Row label={t("props.showCvs")}>
        <input type="checkbox" checked={showCvs} data-testid="prop-show-cvs" onChange={(e) => setShowCvs(e.target.checked)} />
      </Row>
      {entity.fitPoints && !entity.closed && first && last && (
        <>
          <ReadRow label={t("props.startTangent")} value={entity.startTangent ? fmtPoint(entity.startTangent, unit) : t("props.freeTangent")} />
          <ReadRow label={t("props.endTangent")} value={entity.endTangent ? fmtPoint(entity.endTangent, unit) : t("props.freeTangent")} />
          {(entity.startTangent || entity.endTangent) && (
            <Row label="">
              <button
                className="btn ghost sm"
                title={t("props.clearTangentsTitle")}
                data-testid="prop-clear-tangents"
                onClick={() => {
                  const { startTangent: _s, endTangent: _e, ...rest } = entity;
                  update(refitSpline(rest as SplineEntity, entity.fitPoints!));
                }}
              >
                {t("props.clearTangents")}
              </button>
            </Row>
          )}
        </>
      )}
    </>
  );
}

/** SK-14: the formulas of a curve drawn from them; a change redraws it in place. */
function SplineEquation({ entity }: { entity: SplineEntity }) {
  const [error, setError] = useState("");
  const commit = (text: string) => {
    const r = changeEquation(entity, text, paramEnv(doc.records(PARAMS_TABLE)));
    setError("error" in r ? r.error : "");
    if ("spline" in r) bus.execute({ type: "update-entity", entity: r.spline });
  };
  return (
    <>
      <Row label={t("props.formulas")}>
        <TextField value={curveText(entity.equation!)} onCommit={commit} testId="prop-equation" placeholder={t("props.formulasExample")} />
      </Row>
      {error && <ReadRow label="" value={coreText(error)} />}
    </>
  );
}

/** Spline editing actions (C-07): each is one undo step through `update-entity`. */
function SplineActions({ entity }: { entity: SplineEntity }) {
  const update = (e: Entity | null) => e && bus.execute({ type: "update-entity", entity: e });
  const [count, setCount] = useState(8);
  const points = entity.fitPoints ?? entity.controlPoints;
  const addAtWidestGap = () => {
    let best = 0;
    let at = { x: 0, y: 0 };
    for (let i = 1; i < points.length; i++) {
      const d = dist(points[i - 1], points[i]);
      if (d > best) {
        best = d;
        at = { x: (points[i - 1].x + points[i].x) / 2, y: (points[i - 1].y + points[i].y) / 2 };
      }
    }
    update(addSplinePoint(entity, at));
  };
  return (
    <>
      <div className="propspanel-row propspanel-actions">
        {entity.fitPoints && (
          <button className="btn ghost sm" title={t("props.toCvsTitle")} data-testid="prop-to-cvs" onClick={() => update(splineToControlPoints(entity))}>
            {t("props.toCvs")}
          </button>
        )}
        <button className="btn ghost sm" title={entity.fitPoints ? t("props.addFitTitle") : t("props.addControlTitle")} data-testid="prop-add-point" onClick={addAtWidestGap}>
          {t("props.addPoint")}
        </button>
        <button className="btn ghost sm" title={t("props.removePointTitle")} data-testid="prop-remove-point" onClick={() => update(removeSplinePoint(entity, points.length - 1))}>
          {t("props.removePoint")}
        </button>
      </div>
      <div className="propspanel-row propspanel-actions">
        <input type="number" min={2} max={500} value={count} data-testid="prop-rebuild-count" style={{ width: 56 }} onChange={(e) => setCount(Number(e.target.value))} />
        <button className="btn ghost sm" title={t("props.rebuildTitle")} data-testid="prop-rebuild" onClick={() => update(rebuildSpline(entity, count))}>
          {t("props.rebuild")}
        </button>
        <button className="btn ghost sm" title={t("props.toPolylineTitle")} data-testid="prop-to-polyline" onClick={() => update(splineToPolyline(entity, 0.05))}>
          {t("props.toPolyline")}
        </button>
      </div>
    </>
  );
}

function PolylineGeometry({ entity, unit }: { entity: PolylineEntity; unit: DisplayUnit }) {
  const update = (e: Entity) => bus.execute({ type: "update-entity", entity: e });
  const area = useMemo(() => (entity.closed ? findClosedRegions([entity])[0]?.area ?? null : null), [entity]);
  const [showVertices, setShowVertices] = useState(false);
  const [cutter, setCutter] = useState("6");
  const [reliefNote, setReliefNote] = useState<string | null>(null);
  const relieve = (style: ReliefStyle) => {
    const typed = typedNumber(cutter, "length", paramEnv(doc.records(PARAMS_TABLE)), 1 / factorFromMm(unit));
    const diameter = typed.ok ? typed.value : 0;
    if (!(diameter > 0)) return setReliefNote(t("props.cutterFirst"));
    const r = relieveCorners(entity, diameter / 2, style);
    if (r.relieved) update(r.entity);
    setReliefNote(t("props.relieved", { count: r.relieved, skipped: r.skipped ? t("props.relievedSkipped", { n: r.skipped }) : "" }));
  };
  return (
    <Section title={t("props.polyline")}>
      <ReadRow label={t("props.vertices")} value={String(entity.points.length)} />
      <Row label={t("props.closed")}>
        <input type="checkbox" checked={entity.closed} data-testid="prop-closed" onChange={(e) => update({ ...entity, closed: e.target.checked })} />
      </Row>
      <ReadRow label={t("props.length")} value={formatLength(polylineLength(entity), unit)} />
      {area !== null && <ReadRow label={t("props.area")} value={formatArea(area, unit)} />}
      <div className="propspanel-row propspanel-actions">
        <button
          className="btn ghost sm"
          title={t("props.toSplineTitle")}
          data-testid="prop-to-spline"
          onClick={() => {
            const s = polylineToSpline(entity);
            if (s) update(s);
          }}
        >
          {t("props.toSpline")}
        </button>
        <button className="btn ghost sm" onClick={() => setShowVertices((v) => !v)} data-testid="prop-vertices-toggle">
          {showVertices ? t("props.hideVertices") : t("props.verticesCount", { n: entity.points.length })}
        </button>
        <button
          className="btn ghost sm"
          title={t("props.reverseTitle")}
          data-testid="prop-reverse"
          onClick={() => update(reversePolyline(entity))}
        >
          {t("props.reverse")}
        </button>
      </div>
      {entity.closed && (
        <div className="propspanel-row propspanel-actions" title={t("props.reliefTitle")}>
          <span>{t("props.cutter")}</span>
          <input type="text" value={cutter} data-testid="prop-relief-cutter" style={{ width: 56 }} onChange={(e) => setCutter(e.target.value)} />
          <button className="btn ghost sm" data-testid="prop-dogbone" onClick={() => relieve("dogbone")}>
            {t("props.dogbone")}
          </button>
          <button className="btn ghost sm" data-testid="prop-tbone" onClick={() => relieve("t-bone")}>
            {t("props.tbone")}
          </button>
        </div>
      )}
      {reliefNote && <ReadRow label={t("props.relief")} value={reliefNote} />}
      {showVertices &&
        entity.points.map((p, i) => (
          <div key={i} className="propspanel-vertex">
            <PointRow
              label={`#${i + 1}`}
              p={p}
              unit={unit}
              testId={`prop-vertex-${i}`}
              onCommit={(np) => update({ ...entity, points: entity.points.map((q, j) => (j === i ? np : q)) })}
            />
            <div className="propspanel-vertex-actions">
              <button
                className="btn ghost sm"
                title={t("props.vertexAdd")}
                data-testid={`prop-vertex-add-${i}`}
                onClick={() => update(insertVertexAfter(entity, i))}
              >
                +
              </button>
              <button
                className="btn ghost sm"
                title={(entity.bulges?.[i] ?? 0) !== 0 ? t("props.legStraight") : t("props.legArc")}
                data-testid={`prop-vertex-arc-${i}`}
                disabled={!entity.closed && i === entity.points.length - 1}
                onClick={() => update(toggleLegArc(entity, i))}
              >
                {(entity.bulges?.[i] ?? 0) !== 0 ? "—" : "⌒"}
              </button>
              <button
                className="btn ghost sm"
                title={t("props.vertexRemove")}
                data-testid={`prop-vertex-remove-${i}`}
                disabled={entity.points.length <= 2}
                onClick={() => update(removeVertex(entity, i))}
              >
                ×
              </button>
            </div>
          </div>
        ))}
    </Section>
  );
}

/* ---------------------------- polyline editing ---------------------------- */

const legCount = (pl: PolylineEntity) => (pl.closed ? pl.points.length : pl.points.length - 1);
const bulgesOf = (pl: PolylineEntity) => Array.from({ length: legCount(pl) }, (_, i) => pl.bulges?.[i] ?? 0);
const withBulges = (pl: PolylineEntity, bulges: number[]): PolylineEntity =>
  bulges.some((b) => b !== 0) ? { ...pl, bulges } : (({ bulges: _b, ...rest }) => rest)(pl);

/** Reversed vertex order; each bulge moves to its leg's new index and flips sign. */
function reversePolyline(pl: PolylineEntity): PolylineEntity {
  const n = pl.points.length;
  const points = [...pl.points].reverse();
  const old = bulgesOf(pl);
  const bulges: number[] = [];
  for (let i = 0; i < legCount(pl); i++) {
    // New leg i runs from new point i to i+1 = old points (n-1-i) → (n-2-i), i.e. old leg (n-2-i) backwards.
    const oldLeg = ((n - 2 - i) % n + n) % n;
    bulges.push(-old[oldLeg]);
  }
  return withBulges({ ...pl, points }, bulges);
}

/** A new vertex at the middle of leg i (straight legs only keep the bulge split; an arc leg is split into two arcs of half the sweep). */
function insertVertexAfter(pl: PolylineEntity, i: number): PolylineEntity {
  const n = pl.points.length;
  const a = pl.points[i];
  const b = pl.points[(i + 1) % n];
  if (!pl.closed && i === n - 1) return { ...pl, points: [...pl.points, { x: a.x + 10, y: a.y }] };
  const old = bulgesOf(pl);
  const bulge = old[i] ?? 0;
  let mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  let half = 0;
  if (bulge !== 0) {
    const arc = bulgeToArc(a, b, bulge);
    if (arc) {
      const sweep = arcSweep(arc.startAngle, arc.endAngle, arc.ccw);
      const midAngle = arc.ccw ? arc.startAngle + sweep / 2 : arc.startAngle - sweep / 2;
      mid = arcPointAt(arc.center, arc.radius, midAngle);
      half = Math.tan(sweep / 8) * Math.sign(bulge);
    }
  }
  const points = [...pl.points.slice(0, i + 1), mid, ...pl.points.slice(i + 1)];
  const bulges = [...old.slice(0, i), half, half, ...old.slice(i + 1)];
  return withBulges({ ...pl, points }, bulges);
}

function removeVertex(pl: PolylineEntity, i: number): PolylineEntity {
  const points = pl.points.filter((_, j) => j !== i);
  const old = bulgesOf(pl);
  // The leg into the removed vertex and the leg out of it merge into one straight leg.
  const bulges = old.filter((_, j) => j !== i);
  if (i > 0 && i - 1 < bulges.length) bulges[i - 1] = 0;
  return withBulges({ ...pl, points }, bulges.slice(0, pl.closed ? points.length : points.length - 1));
}

function toggleLegArc(pl: PolylineEntity, i: number): PolylineEntity {
  const bulges = bulgesOf(pl);
  bulges[i] = bulges[i] !== 0 ? 0 : 0.3;
  return withBulges(pl, bulges);
}

/**
 * D-06: a feature control frame's content and lettering height. The symbol
 * picker and modifier toggles edit the row being shown (composite frames have
 * one per line); everything goes through one `update-entity`.
 */
function ToleranceFrame({ dim }: { dim: DimensionEntity }) {
  const [row, setRow] = useState(0);
  const content = dim.textOverride ?? "";
  const rows = Math.max(1, content.split(/\r?\n/).length);
  const r = Math.min(row, rows - 1);
  const current = parseFcf(content)[r]?.symbol ?? "";
  const update = (next: DimensionEntity) => bus.execute({ type: "update-entity", entity: next });
  const styleHeight = dimStyleFor({ ...dim, overrides: undefined }, doc).textHeight;
  return (
    <Section title={t("props.fcf")}>
      <Row label={t("props.content")}>
        <TextField
          value={content.replace(/\r?\n/g, " / ")}
          testId="prop-fcf-content"
          placeholder={FCF_EXAMPLE}
          onCommit={(v) => update({ ...dim, textOverride: v.split(/\s+\/\s+/).join("\n") })}
        />
      </Row>
      {rows > 1 && (
        <Row label={t("props.row")}>
          <select className="propspanel-input" data-testid="prop-fcf-row" value={r} onChange={(e) => setRow(Number(e.target.value))}>
            {Array.from({ length: rows }, (_, i) => (
              <option key={i} value={i}>
                {i + 1}
              </option>
            ))}
          </select>
        </Row>
      )}
      <div className="propspanel-row fcf-picker" role="group" aria-label={t("props.fcfSymbol")}>
        {GDT_SYMBOLS.map((s) => (
          <button
            key={s.key}
            className={`btn ghost sm fcf-symbol${current === s.key ? " active" : ""}`}
            title={coreText(s.label)}
            aria-pressed={current === s.key}
            data-testid={`prop-fcf-symbol-${s.key}`}
            onClick={() => update({ ...dim, textOverride: fcfWithSymbol(content, s.key, r) })}
          >
            <svg viewBox="-1 -1 2 2" width="16" height="16" aria-hidden="true">
              <path d={gdtSymbolSvgPath(s.key)} fill="none" stroke="currentColor" strokeWidth="0.14" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ))}
      </div>
      <div className="propspanel-row fcf-picker" role="group" aria-label={t("props.fcfModifiers")}>
        {["Ø", ...FCF_MODIFIERS].map((m) => (
          <button
            key={m}
            className="btn ghost sm"
            title={m === "Ø" ? t("props.fcfDiameter") : t("props.fcfModifier", { symbol: m })}
            data-testid={`prop-fcf-mod-${m === "Ø" ? "dia" : m}`}
            onClick={() => update({ ...dim, textOverride: fcfToggleTolerance(content, m, r) })}
          >
            {m === "Ø" ? "Ø" : `(${m})`}
          </button>
        ))}
      </div>
      <Row label={t("props.textHeight")}>
        <TextField
          value={dim.overrides?.textHeight !== undefined ? String(dim.overrides.textHeight) : ""}
          placeholder={t("props.fromStyle", { value: styleHeight })}
          testId="prop-fcf-height"
          onCommit={(v) => {
            if (!v.trim()) return update(toleranceWithTextHeight(dim, null));
            return commitNumber(v, "number", (n) => update(toleranceWithTextHeight(dim, n > 0 ? n : null)));
          }}
        />
      </Row>
    </Section>
  );
}

/**
 * Z-04: "Load .lin..." - an AutoCAD linetype file's simple linetypes join the drawing's `linetypes` table (one undo
 * step; existing names are kept). acad.lin is in inches: a file named acad*.lin without "iso" is scaled by 25.4.
 */
function LoadLinButton() {
  const ref = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = async (file: File) => {
    const inch = /^acad(?!iso)/i.test(file.name);
    const { linetypes, issues } = parseLin(await file.text(), inch ? 25.4 : 1);
    const fresh = linetypes.filter((l) => !doc.hasRecord("linetypes", l.name) && !(l.name.toUpperCase() in BUILTIN_LINETYPES));
    if (fresh.length > 0) bus.execute({ type: "batch", commands: fresh.map((record) => ({ type: "put-table-record" as const, table: "linetypes", record })) });
    setNote(t("props.linLoaded", { count: fresh.length, notes: issues.length ? t("props.linNotes", { count: issues.length, first: coreText(issues[0]) }) : "" }));
  };
  return (
    <>
      <button className="btn ghost sm" title={t("props.loadLinTitle")} data-testid="prop-linetype-load" onClick={() => ref.current?.click()}>
        {t("props.loadLin")}
      </button>
      <input
        ref={ref}
        type="file"
        accept=".lin,text/plain"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void load(f);
          e.target.value = "";
        }}
      />
      {note && <span className="straighten-hint">{note}</span>}
    </>
  );
}

/* --------------------------------- fields -------------------------------- */

/**
 * D-02b: the driving / reference toggle for one dimension. Turning it on holds
 * what the dimension measures now (nothing moves); when that would over-define
 * the sketch the panel says so and asks before making it driving anyway.
 */
function DimensionDriving({ dim, unit }: { dim: DimensionEntity; unit: DisplayUnit }) {
  const [over, setOver] = useState<string | null>(null);
  if (["leader", "tolerance", "weld", "centermark", "centerline"].includes(dim.kind)) return null;
  const lookup = (id: string) => doc.get(id);
  const why = cannotDrive(dim, lookup);
  const v = dimEditValue(dim, lookup);
  const shown = dimValueKind(dim) === "angle" ? `${Math.round(((v * 180) / Math.PI) * 1000) / 1000}°` : formatLength(v, unit);
  const apply = (driving: boolean, force = false) => {
    const next = withDriving(dim, driving, lookup);
    if ("error" in next) return;
    if (driving && !force) {
      const check = drivingCheck(dim, next.value!, doc.all(), doc.solverConstraints());
      if (!check.ok) return setOver(check.message);
    }
    setOver(null);
    bus.execute({ type: "update-entity", entity: next });
  };
  return (
    <Section title={t("props.dimension")}>
      <Row label={t("props.driving")}>
        <input
          type="checkbox"
          data-testid="prop-driving"
          checked={dim.driving}
          disabled={!!why && !dim.driving}
          title={why ? coreText(why) : dim.driving ? t("props.drivingOff") : t("props.drivingOn")}
          onChange={(e) => apply(e.target.checked)}
        />
        <span className="propspanel-note">{dim.driving ? t("props.drives") : why ? t("props.referenceOnly") : t("props.reference")}</span>
      </Row>
      <ReadRow label={dim.driving ? t("props.value") : t("props.measures")} value={dim.expression ? `${shown} = ${dim.expression}` : shown} />
      {over && (
        <div className="propspanel-warning" data-testid="prop-driving-over">
          <div>{coreText(over)}</div>
          <button className="btn ghost sm" data-testid="prop-driving-force" onClick={() => apply(true, true)}>
            {t("props.driveAnyway")}
          </button>
          <button className="btn ghost sm" onClick={() => setOver(null)}>
            {t("props.keepReference")}
          </button>
        </div>
      )}
      {why && <div className="propspanel-note">{coreText(why)}</div>}
    </Section>
  );
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="propspanel-section">
      <div className="propspanel-section-title">{title}</div>
      {children}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="propspanel-row">
      <span className="propspanel-label" title={label}>{label}</span>
      <span className="propspanel-field">{children}</span>
    </label>
  );
}

function ReadRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="propspanel-row">
      <span className="propspanel-label" title={label}>{label}</span>
      <span className="propspanel-read">{value}</span>
    </div>
  );
}

/** What a numeric field does with typed text: `apply` gets the number an expression comes to, or the reason it is none comes back. */
function commitNumber(text: string, kind: TypedNumberKind, apply: (n: number) => void, unit: DisplayUnit = "mm"): string | void {
  // Feet and inches (2'6") are a way of writing a length, not an expression.
  const written = kind === "length" ? parseLength(text, unit) : null;
  const r = written !== null ? { ok: true as const, value: written } : typedNumber(text, kind, paramEnv(doc.records(PARAMS_TABLE)), 1 / factorFromMm(unit));
  if (!r.ok) return coreText(r.error);
  apply(r.value);
}

/** A text field that commits on Enter/blur and reverts on Escape, re-syncing when the value changes underneath it. A text returned by `onCommit` is the reason it was refused: the field keeps the draft, marked. */
export function TextField({ value, onCommit, testId, placeholder }: { value: string; onCommit: (v: string) => string | void; testId?: string; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  useEffect(() => {
    setDraft(value);
    setError("");
  }, [value]);
  return (
    <input
      className="propspanel-input"
      value={draft}
      title={error || undefined}
      aria-invalid={error ? true : undefined}
      placeholder={placeholder}
      data-testid={testId}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => setError(draft === value ? "" : onCommit(draft) || "")}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          (e.target as HTMLInputElement).blur(); // commits
        } else if (e.key === "Escape") {
          setDraft(value);
          (e.target as HTMLInputElement).blur();
        }
        e.stopPropagation();
      }}
    />
  );
}

function round(v: number): number {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

/** A world length shown in the display unit; typed back with an optional unit suffix. */
function LengthRow({ label, value, unit, onCommit, testId }: { label: string; value: number; unit: DisplayUnit; onCommit: (worldValue: number) => void; testId?: string }) {
  const shown = String(round(value * factorFromMm(unit)));
  return (
    <Row label={`${label} (${unit})`}>
      <TextField
        value={shown}
        testId={testId}
        onCommit={(v) => commitNumber(v, "length", onCommit, unit)}
      />
    </Row>
  );
}

function NumberRow({ label, value, suffix, onCommit, testId }: { label: string; value: number; suffix?: string; onCommit: (v: number) => void; testId?: string }) {
  return (
    <Row label={`${label}${suffix ? ` (${suffix})` : ""}`}>
      <TextField
        value={String(round(value))}
        testId={testId}
        onCommit={(v) => commitNumber(v, suffix === "°" ? "degrees" : "number", onCommit)}
      />
    </Row>
  );
}

function PointRow({ label, p, unit, onCommit, testId }: { label: string; p: { x: number; y: number }; unit: DisplayUnit; onCommit: (p: { x: number; y: number }) => void; testId?: string }) {
  const f = factorFromMm(unit);
  return (
    <Row label={`${label} (${unit})`}>
      <TextField
        value={String(round(p.x * f))}
        testId={testId ? `${testId}-x` : undefined}
        onCommit={(v) => commitNumber(v, "length", (x) => onCommit({ x, y: p.y }), unit)}
      />
      <TextField
        value={String(round(p.y * f))}
        testId={testId ? `${testId}-y` : undefined}
        onCommit={(v) => commitNumber(v, "length", (y) => onCommit({ x: p.x, y }), unit)}
      />
    </Row>
  );
}

function fmtPoint(p: { x: number; y: number }, unit: DisplayUnit): string {
  return `${formatLength(p.x, unit)}, ${formatLength(p.y, unit)}`;
}

function withBackground(h: HatchEntity, color: string): HatchEntity {
  const { backgroundColor: _b, ...rest } = h;
  void _b;
  return color ? { ...rest, backgroundColor: color } : rest;
}

function HatchActions({ entity }: { entity: HatchEntity }) {
  const [msg, setMsg] = useState("");
  return (
    <>
      <div className="propspanel-row propspanel-actions">
        <button className="btn ghost sm" data-testid="prop-hatch-edit" title={t("props.editHatchTitle")} onClick={() => { const app = useApp.getState(); app.setHatchSettings(settingsFromHatch(entity)); app.setTool("fill"); app.setHatchEdit({ id: entity.id, pickOrigin: false }); }}>
          {t("props.editHatch")}
        </button>
        <button className="btn ghost sm" data-testid="prop-hatch-boundary" title={t("props.recreateBoundaryTitle")} onClick={() => { const r = recreateBoundaryCommands(entity); bus.execute({ type: "batch", commands: r.commands }); useApp.getState().setSelection(r.ids); }}>
          {t("props.recreateBoundary")}
        </button>
        <button className="btn ghost sm" data-testid="prop-hatch-explode" title={t("props.explodeHatchTitle")} onClick={() => { const c = explodeHatchCommands(entity); if (!c) setMsg(t("props.tooDense")); else { bus.execute({ type: "batch", commands: c }); setMsg(""); } }}>
          {t("common.explode")}
        </button>
      </div>
      {msg && <div className="propspanel-row">{msg}</div>}
    </>
  );
}
