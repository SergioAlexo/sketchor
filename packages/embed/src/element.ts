import { defaultPalette, needsThemeFile, paletteCss, pickMode, type EmbedPalette } from "./embedTheme";
import { parseDrawingOffThread, parseOffThread } from "./parseClient";
import { CSS } from "./styles";
import {
  DEFAULT_MAX_MB,
  SKETCHOR_SITE,
  fetchBytes,
  fileNameFromSrc,
  resolveFullUrl,
  sniffFormat,
  hiddenByLayersAttr,
  parseFitPadding,
  DEFAULT_FIT_PADDING,
  pickLayout,
} from "./load";
import type { Stage } from "./viewer";
import type { Motion2D, Stage2D } from "./viewer2d";
import type { Measurement } from "./three/measure";
import type { LayerInfo } from "./measure2d";
import type { Drawing2D } from "./parse2d";
import type { Model3D } from "./three/types";
import type { PartRow } from "./partList";

type ViewerModule = typeof import("./viewer");
let viewerModule: Promise<ViewerModule> | null = null;
/** three.js + parsers, fetched once per page, on the first element that needs them. */
const loadViewer = (): Promise<ViewerModule> => (viewerModule ??= import("./viewer"));
type Viewer2DModule = typeof import("./viewer2d");
let viewer2dModule: Promise<Viewer2DModule> | null = null;
/** E-01: the 2D renderer — its own chunk, so a page of drawings never downloads three.js. */
const loadViewer2d = (): Promise<Viewer2DModule> => (viewer2dModule ??= import("./viewer2d"));

const HINT_3D = "Drag to orbit · scroll to zoom · right-drag to pan · click to measure, Shift-click a second";
const HINT_2D = "Drag to pan · scroll to zoom · double-click to fit · click two points to measure";

const ICON_PLAY = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>`;
const ICON_PAUSE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" fill="currentColor"/></svg>`;
const ICON_EXPAND = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_CLOSE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;
const LOGO = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18L11 5l3.5 6.5L18 6l2 12" stroke="currentColor" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const TEMPLATE = `
<style>${CSS}</style>
<div class="stage" part="stage">
  <canvas part="canvas" aria-hidden="true"></canvas>
  <div class="vignette"></div>
  <div class="status" part="status" role="status">
    <div class="spinner"></div>
    <div class="card"><strong class="msg"></strong><span class="detail"></span><a class="btn open-err" target="_blank" rel="noopener">Open in Sketchor ↗</a></div>
  </div>
  <div class="bar" part="full-bar"><span class="name"></span><a class="btn open" part="open-link" target="_blank" rel="noopener">Open in Sketchor ↗</a></div>
  <span class="hint">${HINT_3D}</span>
  <div class="measure" part="measure" aria-live="polite"></div>
  <div class="layers" part="layers">
    <button class="layers-btn" type="button" aria-expanded="false"></button>
    <div class="layer-list" role="group" aria-label="Layers"></div>
  </div>
  <button class="play" part="play-button" type="button" aria-label="Play">${ICON_PLAY}</button>
  <button class="full" part="full-button" type="button" aria-label="Full view">${ICON_EXPAND}</button>
  <a class="logo" part="logo" href="${SKETCHOR_SITE}" target="_blank" rel="noopener" aria-label="Made with Sketchor">${LOGO}Sketchor</a>
</div>`;

type State = "empty" | "loading" | "idle" | "playing" | "paused" | "error";

/**
 * `<sketchor-view src="part.glb" autoplay>` — an animated preview of a CAD
 * file, drawn by Sketchor's own renderers: orbitable 3D for meshes, the
 * app's Canvas 2D renderer for drawings (DXF, SVG, EPS/AI, PDF).
 *
 * Attributes: `src`, `format`, `autoplay`, `motion` (`turntable` | `none`
 * for 3D; `float` | `draw` | `none` for drawings — `turntable` floats),
 * `background` (CSS colour or `transparent`), `controls` (`minimal` | `none`),
 * `full-url` (`auto` | `none` | URL), `logo` (`on` | `off`), `theme` (`auto` |
 * `dark` | `light` | built-in theme id | theme JSON URL), `up` (`auto` |
 * `y` | `z`), `max-size` (MB), `loading` (`lazy` | `eager`), `label`,
 * `cache` (`on` | `off` — parsed models and larger drawings kept in IndexedDB, E-03), `fit-padding`
 * (margin, `0.15` or `15%`), `layers` (drawings: `Outline,Holes` shows only
 * those, `-Notes` hides one), `layout` (drawings: a paper-space sheet by name
 * or number, `model` = model space).
 * Methods: `play()`, `pause()`, `reset()`, `fit()`, `load(src)`.
 * Events: `load`, `error`, `play`, `pause`.
 */
export class SketchorView extends HTMLElement {
  static observedAttributes = ["src", "background", "full-url", "label", "up", "format", "theme", "fit-padding", "layers", "layout"];

  private root: ShadowRoot;
  private canvas: HTMLCanvasElement;
  private stage: Stage | Stage2D | null = null;
  /** What the current stage draws: decides its colours, label and hint. */
  private kind: "2d" | "3d" = "3d";
  private state: State = "empty";
  private loadToken = 0;
  private abort: AbortController | null = null;
  private io: IntersectionObserver | null = null;
  private ro: ResizeObserver | null = null;
  private seen = false;
  private savedOverflow = "";
  private connected = false;
  private palette: EmbedPalette = defaultPalette("dark");
  /** The current drawing's layer names (E-02 `layers` is matched against them). */
  private layerNames: string[] = [];
  /** The rows of a 3D model's parts list; its checkboxes hold indices into this. */
  private partRows: PartRow[] = [];
  private drawing: Drawing2D | null = null;
  private themeToken = 0;
  private darkQuery = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  private onSchemeChange = () => void this.applyTheme();
  private reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    this.root.innerHTML = TEMPLATE;
    this.canvas = this.root.querySelector("canvas")!;
    this.$(".play").addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle();
    });
    this.$(".full").addEventListener("click", (e) => {
      e.stopPropagation();
      void this.toggleFull();
    });
    this.$(".layers-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      const open = this.$(".layers").classList.toggle("open");
      this.$(".layers-btn").setAttribute("aria-expanded", String(open));
    });
    this.$(".layer-list").addEventListener("change", () => this.applyToggles());
    this.addEventListener("keydown", (e) => {
      // Keys typed on the controls inside (a layer checkbox, a button) are theirs, not the preview's.
      if (e.composedPath()[0] !== this) return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        this.toggle();
      } else if (e.key === "f" || e.key === "F") void this.toggleFull();
      else if (e.key === "Escape" && this.hasAttribute("data-full")) {
        // First Esc drops a measurement, the next closes full view.
        if (!this.stage?.clearSelection()) void this.toggleFull(false);
      }
    });
    this.addEventListener("pointermove", (e) => {
      const r = this.getBoundingClientRect();
      this.stage?.setPointer({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: ((e.clientY - r.top) / r.height) * 2 - 1 });
    });
    this.addEventListener("pointerleave", () => this.stage?.setPointer(null));
    document.addEventListener("fullscreenchange", () => {
      if (document.fullscreenElement !== this && this.hasAttribute("data-full") && !this.classList.contains("sk-overlay")) this.exitFull();
    });
    document.addEventListener("visibilitychange", () => this.stage?.setVisible(!document.hidden && this.seen));
  }

  connectedCallback(): void {
    this.connected = true;
    if (!this.hasAttribute("tabindex")) this.tabIndex = 0;
    if (!this.hasAttribute("role")) this.setAttribute("role", "img");
    this.updateLabel();
    void this.applyTheme();
    this.darkQuery?.addEventListener("change", this.onSchemeChange);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this);
    this.io = new IntersectionObserver(
      ([e]) => {
        this.seen = e.isIntersecting;
        this.stage?.setVisible(e.isIntersecting && !document.hidden);
        if (e.isIntersecting && this.state === "empty") void this.startLoad();
      },
      { rootMargin: "200px" },
    );
    this.io.observe(this);
    if (this.getAttribute("loading") === "eager") void this.startLoad();
  }

  disconnectedCallback(): void {
    this.connected = false;
    this.darkQuery?.removeEventListener("change", this.onSchemeChange);
    this.io?.disconnect();
    this.ro?.disconnect();
    this.abort?.abort();
    this.stage?.dispose();
    this.stage = null;
    this.drawing = null;
    this.setState("empty");
    this.removeAttribute("data-ready");
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null): void {
    if (old === value) return;
    if (name === "label") this.updateLabel();
    if (name === "full-url") this.updateLinks();
    if (name === "theme" && this.connected) void this.applyTheme();
    if (name === "fit-padding") this.stage?.setFitPadding(this.fitPadding());
    if (name === "layers") this.resetToggles();
    if (name === "layout") this.changeLayout();
    if ((name === "src" || name === "background" || name === "up" || name === "format") && this.connected && this.state !== "empty") void this.startLoad();
  }

  /* ------------------------------- public API ------------------------------- */

  play(): void {
    if (!this.stage || this.state === "playing" || this.getAttribute("motion") === "none") return;
    this.stage.setPlaying(true);
    this.setState("playing");
    this.dispatchEvent(new Event("play"));
  }

  pause(): void {
    if (!this.stage || this.state !== "playing") return;
    this.stage.setPlaying(false);
    this.setState("paused");
    this.dispatchEvent(new Event("pause"));
  }

  reset(): void {
    this.pause();
    this.stage?.reset();
  }

  fit(): void {
    this.stage?.fit();
  }

  /** Loads a different file (URL, Blob or bytes) without touching the `src` attribute. */
  async load(source: string | Blob | ArrayBuffer | Uint8Array, name?: string): Promise<void> {
    await this.startLoad(source, name);
  }

  /* -------------------------------- internals ------------------------------- */

  private $<T extends Element = HTMLElement>(sel: string): T {
    return this.root.querySelector(sel) as T;
  }

  private toggle(): void {
    if (this.state === "playing") this.pause();
    else this.play();
  }

  private setState(s: State): void {
    this.state = s;
    this.setAttribute("data-state", s);
    const playBtn = this.$(".play");
    playBtn.innerHTML = s === "playing" ? ICON_PAUSE : ICON_PLAY;
    playBtn.setAttribute("aria-label", s === "playing" ? "Pause" : "Play");
  }

  private updateLabel(): void {
    const src = this.getAttribute("src");
    const what = src && sniffFormat(fileNameFromSrc(src), null, this.getAttribute("format")).kind === "drawing" ? "Drawing" : "3D model";
    const label = this.getAttribute("label") || (src ? `${what} ${fileNameFromSrc(src)}` : what);
    this.setAttribute("aria-label", label);
    this.$(".name").textContent = this.getAttribute("label") || (src ? fileNameFromSrc(src) : "");
  }

  private absoluteSrc(): string | null {
    const src = this.getAttribute("src");
    if (!src) return null;
    try {
      return new URL(src, document.baseURI).href;
    } catch {
      return null;
    }
  }

  private updateLinks(): void {
    const href = resolveFullUrl(this.getAttribute("full-url"), this.absoluteSrc());
    for (const a of this.root.querySelectorAll<HTMLAnchorElement>("a.open, a.open-err")) {
      if (href) {
        a.href = href;
        a.style.display = "";
      } else a.style.display = "none";
    }
  }

  /**
   * E-07: resolves `theme` to a palette, puts it on the host as private
   * `--sk-*` properties (the page's `--sketchor-*` still win) and re-colours a
   * live stage. A theme file that fails to load or validate falls back to auto.
   */
  private async applyTheme(): Promise<void> {
    const token = ++this.themeToken;
    const attr = this.getAttribute("theme");
    const autoPalette = () => defaultPalette(pickMode(needsThemeFile(attr) ? "auto" : attr, getComputedStyle(this).colorScheme ?? "", this.darkQuery?.matches ?? true));
    let p: EmbedPalette;
    if (needsThemeFile(attr)) {
      try {
        const { loadThemePalette } = await import("./themeLoad");
        p = await loadThemePalette(attr!, document.baseURI);
      } catch (err) {
        console.warn(`<sketchor-view> theme "${attr}": ${(err as Error)?.message ?? err}`);
        p = autoPalette();
      }
    } else p = autoPalette();
    if (token !== this.themeToken) return;
    this.palette = p;
    for (const [k, v] of Object.entries(paletteCss(p))) this.style.setProperty(k, v);
    this.setAttribute("data-theme", p.mode);
    this.applyStageColors();
  }

  /** Pushes the theme to the live stage, and makes the host's own background match what it draws on. */
  private applyStageColors(): void {
    this.style.setProperty("--sk-stage", this.kind === "2d" ? this.palette.sheet : this.palette.stage);
    if (!this.stage) return;
    if (this.stage.kind === "2d") this.stage.setColors(this.stageBackground(), this.palette.ink, this.accentColor());
    else this.stage.setColors(this.stageBackground(), this.palette.edge, this.accentColor());
  }

  /** `motion` for a drawing: `draw` traces it in first, `none` keeps it still; anything else floats. */
  private motion2d(): Motion2D {
    const m = this.getAttribute("motion");
    return m === "draw" || m === "none" ? m : "float";
  }

  /** A fresh canvas: one that has had a WebGL context can never give a 2D one, and the other way round. */
  private freshCanvas(): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.setAttribute("part", "canvas");
    c.setAttribute("aria-hidden", "true");
    this.canvas.replaceWith(c);
    this.canvas = c;
    return c;
  }

  /** Highlight colour: the page's `--sketchor-accent`, else the theme's. */
  private accentColor(): string {
    return getComputedStyle(this).getPropertyValue("--sketchor-accent").trim() || this.palette.accent;
  }

  /** E-06: the full-view readout, Onshape's measure box. Text only, so nothing from a file name can become markup. */
  private showMeasure(m: Measurement | null): void {
    const box = this.$(".measure");
    box.replaceChildren();
    if (!m || m.rows.length === 0) {
      box.classList.remove("on");
      return;
    }
    for (const r of m.rows) {
      const k = document.createElement("span");
      k.className = "k";
      k.textContent = r.label;
      const v = document.createElement("span");
      v.className = "v";
      v.textContent = (r.approx ? "≈ " : "") + r.value;
      box.append(k, v);
    }
    box.classList.add("on");
  }

  /** E-02: the sheet the `layout` attribute asks for (null = model space); says so in the console when there is no such sheet. */
  private wantedLayout(d: Drawing2D): string | null {
    const attr = this.getAttribute("layout");
    const used = new Set(d.sheets?.entities.flatMap((e) => (e.type === "viewport" ? [] : [(e as { space?: string }).space])));
    const sheets = (d.sheets?.layouts ?? []).map((l) => ({ name: l.name, hasContent: used.has(l.name) }));
    const { layout, found } = pickLayout(attr, sheets, d.entities.length === 0);
    if (!found) console.warn(`<sketchor-view> layout "${attr}": ${sheets.length ? `this drawing has ${sheets.map((s) => `"${s.name}"`).join(", ")}` : "this drawing has no layouts"}`);
    return layout;
  }

  /** `layout` changed on a drawing that is already up. */
  private changeLayout(): void {
    const stage = this.stage;
    if (stage?.kind !== "2d" || !this.drawing) return;
    stage.setLayout(this.wantedLayout(this.drawing));
    this.showMeasure(null);
    void loadViewer2d().then((m) => {
      if (this.stage === stage) this.buildLayerList(m.layerList(stage.shownEntities()));
    });
  }

  private buildLayerList(layers: LayerInfo[]): void {
    this.layerNames = layers.map((l) => l.name);
    this.partRows = [];
    this.buildToggles("Layers", layers.map((l) => ({ value: l.name, label: l.name, color: l.color, count: l.count })));
  }

  private buildPartList(rows: PartRow[]): void {
    this.layerNames = [];
    this.partRows = rows;
    this.buildToggles("Parts", rows.map((r, i) => ({ value: String(i), label: r.label, color: r.color, count: r.parts.length > 1 ? r.parts.length : null })));
  }

  /**
   * E-06: the full view's show/hide list: a drawing's layers or a model's
   * parts, when there is more than one. Built with textContent only — the
   * names come from the file.
   */
  private buildToggles(title: string, rows: { value: string; label: string; color: string | null; count: number | null }[]): void {
    const list = this.$(".layer-list");
    list.replaceChildren();
    list.setAttribute("aria-label", title);
    this.$(".layers").classList.remove("open");
    this.$(".layers-btn").setAttribute("aria-expanded", "false");
    if (rows.length < 2) {
      this.removeAttribute("data-layers");
      this.resetToggles();
      return;
    }
    for (const r of rows) {
      const row = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = r.value;
      const sw = document.createElement("span");
      sw.className = "sw";
      if (r.color) sw.style.background = r.color;
      const name = document.createElement("span");
      name.className = "ln";
      name.textContent = r.label;
      name.title = r.label;
      const n = document.createElement("span");
      n.className = "lc";
      n.textContent = r.count === null ? "" : r.count.toLocaleString("en-US");
      row.append(box, sw, name, n);
      list.append(row);
    }
    const all = document.createElement("button");
    all.type = "button";
    all.className = "show-all";
    all.textContent = "Show all";
    all.addEventListener("click", (e) => {
      e.stopPropagation();
      for (const b of this.root.querySelectorAll<HTMLInputElement>(".layer-list input")) b.checked = true;
      this.applyToggles();
    });
    list.append(all);
    this.setAttribute("data-layers", "");
    this.resetToggles();
  }

  /** Reads the checkboxes into the stage and the button's count. */
  private applyToggles(): void {
    const boxes = [...this.root.querySelectorAll<HTMLInputElement>(".layer-list input")];
    const hidden = boxes.filter((b) => !b.checked).map((b) => b.value);
    const btn = this.$(".layers-btn");
    const title = this.stage?.kind === "3d" ? "Parts" : "Layers";
    btn.textContent = hidden.length ? `${title} ${boxes.length - hidden.length}/${boxes.length}` : `${title} (${boxes.length})`;
    this.$(".layer-list").classList.toggle("some-off", hidden.length > 0);
    if (this.stage?.kind === "2d") this.stage.setHiddenLayers(hidden);
    else this.stage?.setHiddenParts(hidden.flatMap((i) => this.partRows[Number(i)]?.parts ?? []));
  }

  /** Back to what the page asked for: every part, every layer, or the `layers` attribute's choice (E-02). */
  private resetToggles(): void {
    const hidden = new Set(hiddenByLayersAttr(this.getAttribute("layers"), this.layerNames));
    const boxes = this.root.querySelectorAll<HTMLInputElement>(".layer-list input");
    if (boxes.length === 0) {
      if (this.stage?.kind === "2d") this.stage.setHiddenLayers(hidden);
      return;
    }
    for (const b of boxes) b.checked = !hidden.has(b.value);
    this.applyToggles();
  }

  /** E-02 `fit-padding`, or the default margin. */
  private fitPadding(): number {
    return parseFitPadding(this.getAttribute("fit-padding")) ?? DEFAULT_FIT_PADDING;
  }

  /** The clear colour: `background` attribute, then the page's `--sketchor-bg`, then the theme (its drawing sheet for 2D). null = transparent. */
  private stageBackground(): string | null {
    const attr = this.getAttribute("background");
    if (attr === "transparent") return null;
    if (attr) return attr;
    return getComputedStyle(this).getPropertyValue("--sketchor-bg").trim() || (this.kind === "2d" ? this.palette.sheet : this.palette.stage);
  }

  private resize(): void {
    const r = this.getBoundingClientRect();
    this.stage?.resize(r.width, r.height);
  }

  /** E-03: the parsed file from this browser's cache, else `parse()` and kept for the next visit. */
  private async cached<T extends Model3D | Drawing2D>(bytes: Uint8Array, format: string, up: string, parse: () => Promise<T>): Promise<{ value: T; cached: boolean }> {
    if (this.getAttribute("cache") === "off") return { value: await parse(), cached: false };
    const cache = await import("./modelCache").catch(() => null);
    const worth = cache && (up !== "" || bytes.byteLength >= cache.MIN_DRAWING_BYTES);
    const key = worth ? await cache.keyFor(bytes, format, up) : null;
    const hit = key ? await cache!.getCached<T>(key) : null;
    const value = hit ?? (await parse());
    if (key && !hit) void cache!.putCached(key, value);
    return { value, cached: hit !== null };
  }

  private async startLoad(source?: string | Blob | ArrayBuffer | Uint8Array, nameHint?: string): Promise<void> {
    const token = ++this.loadToken;
    this.abort?.abort();
    this.abort = new AbortController();
    this.updateLinks();
    const src = source ?? this.getAttribute("src");
    if (!src) {
      this.setState("empty");
      return;
    }
    const name = nameHint ?? (typeof src === "string" ? fileNameFromSrc(src) : src instanceof File ? src.name : "model");
    this.setState("loading");
    this.removeAttribute("data-ready");
    try {
      const maxMb = Number(this.getAttribute("max-size")) || DEFAULT_MAX_MB;
      const bytes =
        typeof src === "string"
          ? await fetchBytes(src, maxMb * 1048576, this.abort.signal)
          : src instanceof Blob
            ? new Uint8Array(await src.arrayBuffer())
            : src instanceof Uint8Array
              ? src
              : new Uint8Array(src);
      if (token !== this.loadToken) return;

      const verdict = sniffFormat(name, bytes, this.getAttribute("format"));
      if (verdict.kind === "app-only") throw new EmbedError(`.${verdict.ext.toUpperCase()} files open in Sketchor`, "This preview shows drawings (DXF, SVG, EPS, AI, PDF) and meshes (glTF, GLB, STL, OBJ, PLY, 3MF) for now.");
      if (verdict.kind === "unknown") throw new EmbedError("Unrecognised file type", `${name} isn't a format the preview can read.`);

      if (verdict.kind === "drawing") {
        const viewer2dP = loadViewer2d();
        const { value: drawing, cached } = await this.cached(bytes, verdict.format, "", () => parseDrawingOffThread(bytes, name, verdict.format));
        drawing.name = name; // the same file may have been cached under another name
        const viewer2d = await viewer2dP;
        if (token !== this.loadToken || !this.connected) return;
        this.stage?.dispose();
        this.stage = null;
        const kindChanged = this.kind !== "2d";
        this.kind = "2d";
        const canvas = kindChanged ? this.freshCanvas() : this.canvas;
        this.setAttribute("data-kind", "2d");
        this.$(".hint").textContent = HINT_2D;
        this.applyStageColors();
        const stage = new viewer2d.Stage2D(canvas, {
          background: this.stageBackground(),
          ink: this.palette.ink,
          accent: this.accentColor(),
          reducedMotion: this.reducedMotion,
          motion: this.motion2d(),
          fitPadding: this.fitPadding(),
        });
        this.stage = stage;
        stage.onMeasure = (m) => this.showMeasure(m);
        this.showMeasure(null);
        this.resize();
        this.drawing = drawing;
        stage.setDrawing(drawing, this.wantedLayout(drawing));
        const shown = stage.shownEntities();
        this.buildLayerList(viewer2d.layerList(shown));
        stage.setVisible(this.seen && !document.hidden);
        stage.renderOnce();
        this.setState("idle");
        this.setAttribute("data-ready", "");
        this.dispatchEvent(new CustomEvent("load", { detail: { name, kind: "2d", entities: shown.length, warnings: drawing.warnings, layout: stage.currentLayout(), layouts: drawing.sheets?.layouts.map((l) => l.name) ?? [], cached } }));
        if (this.hasAttribute("autoplay") && !this.reducedMotion) this.play();
        return;
      }

      const upAttr = this.getAttribute("up");
      const up = upAttr === "y" || upAttr === "z" ? upAttr : "auto";
      const viewerP = loadViewer();
      const { value: model, cached } = await this.cached(bytes, verdict.format, up, () => parseOffThread(bytes, name, verdict.format, up));
      const viewer = await viewerP;
      if (token !== this.loadToken || !this.connected) return;

      this.stage?.dispose();
      this.stage = null;
      if (this.kind !== "3d") {
        this.kind = "3d";
        this.freshCanvas();
      }
      this.setAttribute("data-kind", "3d");
      this.drawing = null;
      this.$(".hint").textContent = HINT_3D;
      this.applyStageColors();
      this.stage = new viewer.Stage(this.canvas, {
        background: this.stageBackground(),
        edge: this.palette.edge,
        accent: this.accentColor(),
        reducedMotion: this.reducedMotion,
        fitPadding: this.fitPadding(),
      });
      this.stage.onMeasure = (m) => this.showMeasure(m);
      this.showMeasure(null);
      this.resize();
      this.stage.setModel(model);
      this.buildPartList(viewer.partRows(model));
      this.stage.setVisible(this.seen && !document.hidden);
      this.stage.renderOnce();
      this.setState("idle");
      this.setAttribute("data-ready", "");
      this.dispatchEvent(new CustomEvent("load", { detail: { name, kind: "3d", parts: model.parts.length, cached } }));
      if (this.hasAttribute("autoplay") && !this.reducedMotion) this.play();
    } catch (err) {
      if (token !== this.loadToken || (err as Error)?.name === "AbortError") return;
      const e = err instanceof EmbedError ? err : new EmbedError("Preview unavailable", (err as Error)?.message ?? String(err));
      this.$(".msg").textContent = e.message;
      this.$(".detail").textContent = e.detail;
      this.setState("error");
      this.dispatchEvent(new CustomEvent("error", { detail: { message: `${e.message}: ${e.detail}` } }));
    }
  }

  private async toggleFull(force?: boolean): Promise<void> {
    const entering = force ?? !this.hasAttribute("data-full");
    if (!entering) {
      if (document.fullscreenElement === this) await document.exitFullscreen().catch(() => {});
      this.exitFull();
      return;
    }
    this.setAttribute("data-full", "");
    this.$(".full").innerHTML = ICON_CLOSE;
    this.$(".full").setAttribute("aria-label", "Close full view");
    this.stage?.setInteractive(true);
    try {
      if (!this.requestFullscreen) throw new Error("no fullscreen");
      await this.requestFullscreen();
    } catch {
      // iOS Safari and sandboxed iframes: a fixed overlay does the same job.
      this.classList.add("sk-overlay");
      this.savedOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = "hidden";
    }
    this.focus();
    requestAnimationFrame(() => this.resize());
  }

  private exitFull(): void {
    this.removeAttribute("data-full");
    if (this.classList.contains("sk-overlay")) {
      this.classList.remove("sk-overlay");
      document.documentElement.style.overflow = this.savedOverflow;
    }
    this.$(".full").innerHTML = ICON_EXPAND;
    this.$(".full").setAttribute("aria-label", "Full view");
    this.stage?.setInteractive(false);
    // The inline preview is the file as the page asked for (all parts or layers, or its `layers` attribute), whatever was switched off in full view.
    this.resetToggles();
    this.$(".layers").classList.remove("open");
    this.$(".layers-btn").setAttribute("aria-expanded", "false");
    this.stage?.fit();
    requestAnimationFrame(() => this.resize());
  }
}

class EmbedError extends Error {
  constructor(message: string, readonly detail: string) {
    super(message);
  }
}
