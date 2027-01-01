import * as THREE from "three";
import { orbit, pan, type Pose, zoomAbout } from "./viewPose";

/**
 * Mouse, wheel and fingers for the 3D view, as movements of its pose. Left drag orbits round the surface point under the
 * cursor, right and middle drag pan (Ctrl, Shift or Cmd swaps the two), the wheel zooms toward that point. One finger
 * orbits, two pan and pinch.
 */
export interface ViewControlsHost {
  pose(): Pose;
  /** A movement made by the user's hand. */
  move(pose: Pose): void;
  keepUp(): boolean;
  /** The visible surface under a client position. */
  surface(x: number, y: number): THREE.Vector3 | null;
  /** The point under a client position at the target's depth. */
  onTargetPlane(x: number, y: number): THREE.Vector3;
  /** Puts the target at the depth of a point the user took hold of, without moving the picture. */
  holdDepth(at: THREE.Vector3): void;
  /** `factor` held within how near and far this model may be looked at. */
  limit(factor: number, at: THREE.Vector3): number;
}

type Drag = { kind: "orbit"; pivot: THREE.Vector3 } | { kind: "pan" };

export function attachViewControls(canvas: HTMLElement, host: ViewControlsHost): () => void {
  const pointers = new Map<number, { x: number; y: number }>();
  let drag: Drag | null = null;

  const startOrbit = (x: number, y: number): Drag => {
    const hit = host.surface(x, y);
    if (hit) host.holdDepth(hit);
    return { kind: "orbit", pivot: hit ?? host.pose().target.clone() };
  };

  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== "touch" && pointers.size > 0 && !pointers.has(e.pointerId)) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* a synthetic event has no pointer to capture */
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (e.pointerType === "touch") {
      drag = pointers.size === 1 ? startOrbit(e.clientX, e.clientY) : null;
      return;
    }
    const swap = e.ctrlKey || e.shiftKey || e.metaKey;
    drag = e.button > 2 ? null : (e.button === 0) !== swap ? startOrbit(e.clientX, e.clientY) : { kind: "pan" };
  };

  const onMove = (e: PointerEvent) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const now = { x: e.clientX, y: e.clientY };
    if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
      pointers.set(e.pointerId, now);
      host.move(pan(host.pose(), (now.x - last.x) / 2, (now.y - last.y) / 2, canvas.clientHeight));
      const [was, is] = [last, now].map((p) => Math.hypot(p.x - other.x, p.y - other.y));
      if (was < 1 || is < 1) return;
      const at = host.onTargetPlane((now.x + other.x) / 2, (now.y + other.y) / 2);
      host.move(zoomAbout(host.pose(), host.limit(was / is, at), at));
      return;
    }
    pointers.set(e.pointerId, now);
    const [dx, dy] = [now.x - last.x, now.y - last.y];
    if (!drag || (dx === 0 && dy === 0)) return;
    host.move(
      drag.kind === "pan"
        ? pan(host.pose(), dx, dy, canvas.clientHeight)
        : orbit(host.pose(), dx, dy, canvas.clientHeight, drag.pivot, host.keepUp()),
    );
  };

  const onUp = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return;
    // The finger that stays after a pinch goes on turning the model.
    const [rest] = pointers.values();
    drag = pointers.size === 1 ? startOrbit(rest.x, rest.y) : null;
  };

  // A wheel or trackpad sends many events per frame, and each zoom step raycasts the model for the
  // surface under the cursor; on a big assembly doing that per event let the work queue up behind the
  // user's hand. The steps are summed and applied once per frame instead.
  let wheelDy = 0;
  let wheelAt = { x: 0, y: 0 };
  let wheelFrame = 0;
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
    wheelDy += Math.max(-240, Math.min(240, e.deltaY * unit));
    wheelAt = { x: e.clientX, y: e.clientY };
    if (wheelFrame) return;
    wheelFrame = requestAnimationFrame(() => {
      wheelFrame = 0;
      const dy = Math.max(-720, Math.min(720, wheelDy));
      wheelDy = 0;
      const at = host.surface(wheelAt.x, wheelAt.y) ?? host.onTargetPlane(wheelAt.x, wheelAt.y);
      host.move(zoomAbout(host.pose(), host.limit(Math.exp(dy * 0.0012), at), at));
    });
  };

  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    cancelAnimationFrame(wheelFrame);
    canvas.removeEventListener("pointerdown", onDown);
    canvas.removeEventListener("pointermove", onMove);
    canvas.removeEventListener("pointerup", onUp);
    canvas.removeEventListener("pointercancel", onUp);
    canvas.removeEventListener("wheel", onWheel);
  };
}
