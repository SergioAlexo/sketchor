/**
 * E-06: the parts list of a 3D model's full view, the counterpart of a
 * drawing's layer list. Pure, so the naming and grouping are tested without
 * a browser; the stage hides what the list switches off.
 */
import type { Model3D } from "./three/types";

export interface PartRow {
  label: string;
  /** Indices into `model.parts` this row shows or hides. */
  parts: number[];
  /** The part's colour (its first vertex), as CSS. */
  color: string | null;
}

/** Up to this many parts each get a row of their own; a bigger assembly gets one row per name. */
export const MAX_PART_ROWS = 500;

/** One row per part in file order, repeats numbered ("Screw", "Screw (2)"); past `MAX_PART_ROWS`, one per name. */
export function partRows(model: Pick<Model3D, "parts" | "colors">): PartRow[] {
  const color = (i: number): string | null => {
    const at = model.parts[i].vertexStart * 3;
    return at + 2 < model.colors.length ? `rgb(${model.colors[at]}, ${model.colors[at + 1]}, ${model.colors[at + 2]})` : null;
  };
  const byName = new Map<string, PartRow>();
  const each: PartRow[] = [];
  model.parts.forEach((p, i) => {
    const name = p.name || "Part";
    const group = byName.get(name);
    if (group) group.parts.push(i);
    else byName.set(name, { label: name, parts: [i], color: color(i) });
    const n = byName.get(name)!.parts.length;
    if (i < MAX_PART_ROWS) each.push({ label: n > 1 ? `${name} (${n})` : name, parts: [i], color: color(i) });
  });
  return model.parts.length <= MAX_PART_ROWS ? each : [...byName.values()];
}
