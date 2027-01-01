import { mcadPreview, newEntityId, type ImageEntity } from "@sketchor/core";
import { importEpsResult, openIntoSession } from "../state/store";
import { t } from "../i18n";

export const isMcadFile = (name: string): boolean => /\.(sldprt|sldasm|slddrw|ipt|iam|idw)$/i.test(name);

/** The preview picture saved in a SolidWorks or Inventor file, as a data URI. */
export function mcadPreviewUrl(bytes: Uint8Array): string | null {
  const preview = mcadPreview(bytes);
  return preview && dataUrl(preview.mime, preview.data);
}

export const pngUrl = (data: Uint8Array): string => dataUrl("image/png", data);

function dataUrl(mime: string, data: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

/** Opens a drawing tab holding the file's saved preview — all that is readable of these formats so far. */
export function openPreviewTab(name: string, bytes: Uint8Array): void {
  const preview = mcadPreview(bytes);
  const url = preview && mcadPreviewUrl(bytes);
  const entities: ImageEntity[] =
    preview && url ? [{ id: newEntityId(), type: "image", insert: { x: 0, y: 0 }, width: preview.width, height: preview.height, rotation: 0, dataUrl: url }] : [];
  const note = entities.length
    ? t("import.mcadPreviewOnly")
    : t("import.mcadNoPreview");
  openIntoSession(name, () => importEpsResult(entities, [note]));
}
