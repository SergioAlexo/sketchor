import { create } from "zustand";

/** How the 3D viewer shows and turns every model. Kept between launches; the view cube's menu and two keys change it. */
const KEY = "sketchor.view3d.v1";

interface Saved {
  /** Far parts look smaller. Off = the flat view, where parallel edges stay parallel. */
  perspective: boolean;
  /** Dragging keeps Z pointing up. Off = free rotation. */
  keepUp: boolean;
}

function load(): Saved {
  let p: Partial<Saved> = {};
  try {
    p = (JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}) as Partial<Saved>;
  } catch {
    /* storage unavailable or damaged */
  }
  return { perspective: p.perspective !== false, keepUp: p.keepUp !== false };
}

interface ViewPrefs3d extends Saved {
  toggle(which: keyof Saved): void;
}

export const useViewPrefs3d = create<ViewPrefs3d>((set, get) => ({
  ...load(),
  toggle: (which) => {
    const { perspective, keepUp } = get();
    const next = { perspective, keepUp, [which]: !get()[which] };
    set(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable: it lasts until the app is closed */
    }
  },
}));
