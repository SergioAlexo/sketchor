import { placeTableCommands, tableBody, type Entity, type Point, type TableSpec } from "@sketchor/core";
import { layerProp, type Pick, type Tool, type ToolContext } from "./tool";

/**
 * D-12: places a table (the parts list from the `table` / `bom` command) at a picked top-left corner, with the
 * grid following the cursor meanwhile. One click places it as one undo step and returns to the select tool.
 */
let pending: TableSpec | null = null;

/** The table the next pick places (set by the command that starts this tool). */
export function setPendingTable(spec: TableSpec | null): void {
  pending = spec;
}

export class TableTool implements Tool {
  readonly id = "table" as const;

  prompt(): string {
    return pending ? `Table: click the top-left corner (${pending.rows.length} row${pending.rows.length === 1 ? "" : "s"}) - Esc cancels` : "Table: start it with the table command";
  }

  busy(): boolean {
    return pending !== null;
  }

  anchor(): Point | null {
    return null;
  }

  cancel(): void {
    pending = null;
  }

  pick(ctx: ToolContext, pick: Pick): void {
    if (!pending) return;
    const placed = placeTableCommands(ctx.doc, pending, pick.point);
    for (const c of placed.commands) ctx.execute(c);
    const layer = layerProp(ctx.activeLayer());
    if (layer.layer) {
      const ins = ctx.doc.get(placed.id);
      if (ins) ctx.execute({ type: "update-entity", entity: { ...ins, ...layer } });
    }
    pending = null;
    ctx.setSelection([placed.id]);
    ctx.setTool("select");
  }

  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (!pending || !cursor) return [];
    return tableBody(pending)
      .filter((e) => e.type === "line")
      .map((e) => (e.type === "line" ? { ...e, id: `table-preview-${e.id}`, a: { x: e.a.x + cursor.x, y: e.a.y + cursor.y }, b: { x: e.b.x + cursor.x, y: e.b.y + cursor.y } } : e));
  }
}
