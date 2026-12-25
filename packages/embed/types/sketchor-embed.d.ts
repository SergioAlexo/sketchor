/**
 * Public types of `@sketchor/embed` — the element's API is the semver
 * contract (E-08). `src/publicTypes.check.ts` fails the build if the real
 * module stops matching these declarations.
 */

export type PreviewFormat = "stl" | "obj" | "ply" | "3mf" | "gltf" | "glb";

/** 2D drawings, drawn by Sketchor's own Canvas 2D renderer (since 0.3.0). */
export type DrawingFormat = "dxf" | "svg" | "eps" | "ai" | "pdf";

export type FormatVerdict =
  | { kind: "preview"; format: PreviewFormat }
  | { kind: "drawing"; format: DrawingFormat }
  | { kind: "app-only"; ext: string }
  | { kind: "unknown" };

/** `load` for a 3D model. */
export interface SketchorViewModelLoadDetail {
  name: string;
  kind: "3d";
  /** Number of parts (meshes / bodies) in the model. */
  parts: number;
  /** True when the parsed model came from the IndexedDB cache. */
  cached: boolean;
}

/** `load` for a 2D drawing. */
export interface SketchorViewDrawingLoadDetail {
  name: string;
  kind: "2d";
  /** Number of objects drawn (lines, arcs, texts, block instances…). */
  entities: number;
  /** What the importer could not read exactly, if anything. */
  warnings: string[];
  /** The paper-space sheet shown, or null for model space. */
  layout: string | null;
  /** Names of the drawing's sheets, in tab order: what the `layout` attribute accepts. */
  layouts: string[];
  /** True when the parsed drawing came from the IndexedDB cache (files under 64 kB are always parsed). */
  cached: boolean;
}

export type SketchorViewLoadDetail = SketchorViewModelLoadDetail | SketchorViewDrawingLoadDetail;

export interface SketchorViewErrorDetail {
  message: string;
}

export type SketchorViewEventMap = Omit<HTMLElementEventMap, "load" | "error"> & {
  load: CustomEvent<SketchorViewLoadDetail>;
  error: CustomEvent<SketchorViewErrorDetail>;
  play: Event;
  pause: Event;
};

/**
 * `<sketchor-view src="part.glb" autoplay>` — an animated preview of a CAD
 * file: orbitable 3D for meshes, a floating 2D view for drawings. `motion`:
 * `turntable` | `none` (3D), `float` | `draw` | `none` (2D). Attributes:
 * `src`, `format`, `autoplay`, `motion`, `theme`,
 * `background`, `controls`, `full-url`, `logo`, `up`, `max-size`, `loading`,
 * `label`, `cache`, `fit-padding`, `layers`, `layout`.
 */
export declare class SketchorView extends HTMLElement {
  play(): void;
  pause(): void;
  reset(): void;
  fit(): void;
  /** Loads a different file without touching the `src` attribute. */
  load(source: string | Blob | ArrayBuffer | Uint8Array, name?: string): Promise<void>;
  addEventListener<K extends keyof SketchorViewEventMap>(
    type: K,
    listener: (this: SketchorView, ev: SketchorViewEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
}

export declare const PREVIEW_FORMATS: readonly PreviewFormat[];
export declare const DRAWING_FORMATS: readonly DrawingFormat[];
export declare function sniffFormat(name: string, bytes: Uint8Array | null, override?: string | null): FormatVerdict;
export declare function resolveFullUrl(attr: string | null, absoluteSrc: string | null): string | null;
export declare function fileNameFromSrc(src: string): string;

/** Replaces `<a data-sketchor>` links and `<img data-sketchor-src>` images under `root` with previews; returns how many. */
export declare function upgrade(root?: ParentNode): number;
/** Upgrades the page now and anything added later. */
export declare function autoUpgrade(): void;
export declare function upgradePlan(el: {
  tag: string;
  attrs: Record<string, string>;
  href?: string;
  text?: string;
}): { src: string; attrs: Record<string, string> } | null;

declare global {
  interface HTMLElementTagNameMap {
    "sketchor-view": SketchorView;
  }
}
