import type { Order } from "@sketchor/plugin-truck-nesting";
import { parsePalletPlan } from "./validate";

export type PalletStop = Omit<Order, "pallets">;

/** Map in dispatch load order. Each job needs exactly one explicit stop mapping. */
export function toTruckOrders(rawPlan: unknown, stops: readonly PalletStop[]): Order[] {
  const plan = parsePalletPlan(rawPlan);
  if (plan.review !== "confirmed") throw new Error("Confirm the pallet plan before preparing truck orders.");
  const ids = new Set<string>();
  const byJob = new Map<string, Order>();
  const orders: Order[] = [];
  for (const stop of stops) {
    if (!stop.id || !stop.jobNumber || ids.has(stop.id) || byJob.has(stop.jobNumber)) {
      throw new Error("Truck stops need unique IDs and one mapping per job.");
    }
    const order: Order = { ...stop, pallets: [] };
    orders.push(order);
    byJob.set(stop.jobNumber, order);
    ids.add(stop.id);
  }
  for (const pallet of plan.pallets) {
    const order = byJob.get(pallet.jobId);
    if (!order) throw new Error(`Assign job ${pallet.jobId} to a truck stop first.`);
    order.pallets.push({
      id: pallet.id,
      name: pallet.baseName || pallet.id,
      length: pallet.loadedFootprint.lengthMm,
      width: pallet.loadedFootprint.widthMm,
      qty: 1,
      shape: "rect",
      tag: pallet.tag ?? "Fork entry on the length side",
      orientation: pallet.truckOrientation,
    });
  }
  return orders.filter(order => order.pallets.length);
}

export interface LoadHandoff {
  orders: Order[];
  /** Jobs that became a new drop, and jobs whose drop was already in the load. */
  added: number;
  updated: number;
  pallets: number;
  /** Pallets that were typed into the updated drops by hand; they stay, and the user has to know. */
  kept: number;
}

const SENT = "plan:";

/** An order nobody has filled in: what the load planner opens with. */
const untouched = (order: Order) => !order.jobNumber.trim() && !order.city.trim() && !order.state.trim()
  && order.pallets.every(pallet => (pallet.qty ?? 1) === 1 && !pallet.tag);

/**
 * Put a confirmed plan into the load being planned. A job that already has a
 * drop keeps its place, destination and colour and only gets its pallets; a
 * new job goes to the end, to be dragged into load order and given a city.
 * Sending a changed plan again replaces what the earlier one sent, including
 * jobs it no longer has, and never a pallet entered by hand.
 */
export function addPalletPlanToLoad(rawPlan: unknown, current: readonly Order[], colorFor: (used: string[]) => string): LoadHandoff {
  const plan = parsePalletPlan(rawPlan);
  const mark = `${SENT}${plan.id}:`;
  const load = current.length === 1 && untouched(current[0]) ? [] : [...current];
  const dropOf = (jobId: string) => load.find(order => order.jobNumber.trim() === jobId.trim());
  const jobs = [...new Set(plan.pallets.map(pallet => pallet.jobId))];
  const colors = load.map(order => order.color);
  const stops = jobs.map((jobId): PalletStop => {
    const { pallets: _, ...stop } = dropOf(jobId) ?? { id: `${mark}${jobId}`, city: "", state: "", color: colorFor(colors), pallets: [] };
    colors.push(stop.color);
    return { ...stop, jobNumber: jobId };
  });
  const sent = toTruckOrders(plan, stops);
  const orders: Order[] = [];
  let updated = 0, kept = 0;
  for (const order of load) {
    const own = order.pallets.filter(pallet => !pallet.id.startsWith(mark));
    const next = sent.find(candidate => candidate.id === order.id);
    if (next) {
      updated += 1;
      kept += own.length;
      orders.push({ ...order, pallets: [...own, ...next.pallets.map(pallet => ({ ...pallet, id: mark + pallet.id }))] });
    } else if (own.length || !order.pallets.length) {
      orders.push({ ...order, pallets: own });
    }
  }
  const added = sent.filter(order => !load.some(candidate => candidate.id === order.id));
  orders.push(...added.map(order => ({ ...order, pallets: order.pallets.map(pallet => ({ ...pallet, id: mark + pallet.id })) })));
  return { orders, added: added.length, updated, pallets: plan.pallets.length, kept };
}
