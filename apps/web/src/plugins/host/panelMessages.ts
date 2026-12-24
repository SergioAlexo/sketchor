import type { UiShowOptions } from "@sketchor/core";

/** The pure half of uiManager.ts: what a panel is, and which plugin a window message belongs to. */

export interface PanelState {
  readonly pluginId: string;
  readonly html: string;
  readonly title: string;
  readonly width?: number;
  readonly height?: number;
}

export function panelStateOf(pluginId: string, html: string, options: UiShowOptions | undefined): PanelState {
  return { pluginId, html, title: options?.title ?? pluginId, width: options?.width, height: options?.height };
}

/**
 * Attributes a window message by matching the frame that sent it — the frame's
 * opaque origin ("null") can't be trusted, but its contentWindow identity can.
 */
export function pluginIdForSource(source: unknown, frames: Iterable<readonly [string, { readonly contentWindow: unknown }]>): string | null {
  if (!source) return null;
  for (const [pluginId, frame] of frames) if (source === frame.contentWindow) return pluginId;
  return null;
}

/** The `{ pluginMessage }` envelope's content, or null for anything else a frame posts. */
export function pluginMessageOf(data: unknown): { message: unknown } | null {
  // `in` throws on a primitive, and a panel may post any value it likes.
  if (typeof data === "object" && data !== null && "pluginMessage" in data) return { message: data.pluginMessage };
  return null;
}
