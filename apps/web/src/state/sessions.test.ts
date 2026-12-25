// @vitest-environment jsdom
/**
 * The open tabs of `store.ts`: which tab a file lands in, when a tab counts as unsaved, and what happens to a block
 * being edited in a tab of its own. Everything here can lose work without a word - a dirty flag that is not set means
 * no question on closing, no crash snapshot and an update that restarts the app over it.
 */
import { getBlock, type Entity } from "@sketchor/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recoverableTabs } from "../io/recoverableTabs";
import {
  beginBlockEdit,
  bus,
  closeTab,
  discardBlockEdit,
  doc,
  finishSessionSave,
  getActiveSession,
  getSessions,
  importEntities,
  newTab,
  openIntoSession,
  restoreRecoveredTab,
  saveBlockEdit,
  setBlockEditAttributes,
  setBlockEditBase,
  switchToSession,
  toggleEditLock,
  useApp,
} from "./store";

const line = (id: string, x = 0): Entity => ({ id, type: "line", a: { x, y: 0 }, b: { x, y: 10 } });
const draw = (id: string, x = 0) => bus.execute({ type: "add-entity", entity: line(id, x) });
const open = (name: string, ...ids: string[]) => openIntoSession(name, () => importEntities(ids.map((id) => line(id)), []));
const ids = (d = doc) => d.all().map((e) => e.id).sort();
const answer = (yes: boolean) => vi.spyOn(window, "confirm").mockReset().mockReturnValue(yes);

beforeEach(() => {
  answer(true);
  while (getSessions().length > 1) closeTab(getSessions()[0].id);
  const last = getSessions()[0].id;
  newTab();
  closeTab(last);
  answer(true);
});

describe("opening a file into a tab", () => {
  it("uses the blank tab, and a tab of its own beside a drawing with work in it", () => {
    const blank = getActiveSession().id;
    open("a.dxf", "a1");
    expect(getActiveSession().id).toBe(blank);
    open("b.dxf", "b1");
    expect(getSessions()).toHaveLength(2);
    expect(getSessions().every((s) => !s.dirty && s.named)).toBe(true);
  });

  it("reloads an unchanged tab of that name instead of opening it twice", () => {
    open("a.dxf", "a1");
    const first = getActiveSession().id;
    newTab();
    open("a.dxf", "a2");
    expect(getActiveSession().id).toBe(first);
    expect(ids()).toEqual(["a2"]);
  });

  it("never replaces unsaved changes: the file gets a second tab", () => {
    open("a.dxf", "a1");
    const mine = getActiveSession();
    draw("work");
    open("a.dxf", "other");
    expect(getActiveSession()).not.toBe(mine);
    expect(ids()).toEqual(["other"]);
    expect(ids(mine.doc)).toEqual(["a1", "work"]);
    expect(mine.dirty).toBe(true);
  });

  it("a file that fails to load leaves every other drawing as it was", () => {
    open("a.dxf", "a1");
    const mine = getActiveSession();
    draw("work");
    expect(() => openIntoSession("bad.dxf", () => { throw new Error("no"); })).toThrow("no");
    expect(ids(mine.doc)).toEqual(["a1", "work"]);
    expect(mine.dirty).toBe(true);
  });
});

describe("unsaved changes", () => {
  it("an edit marks only the active tab, and saving clears it", () => {
    open("a.dxf", "a1");
    const a = getActiveSession();
    open("b.dxf", "b1");
    const b = getActiveSession();
    draw("n");
    expect([a.dirty, b.dirty]).toEqual([false, true]);
    finishSessionSave("c.dxf", b.id, b.doc.revision);
    expect([b.name, b.named, b.dirty]).toEqual(["c.dxf", true, false]);
  });

  it("what was drawn while the file was being written stays unsaved", () => {
    draw("n");
    const s = getActiveSession();
    const written = s.doc.revision;
    draw("later");
    finishSessionSave("a.dxf", s.id, written);
    expect(s.dirty).toBe(true);
  });

  it("a save that ends after a switch of tab marks the tab that was saved", () => {
    draw("n");
    const saved = getActiveSession();
    newTab();
    const other = getActiveSession();
    draw("m");
    finishSessionSave("a.dxf", saved.id, saved.doc.revision);
    expect([saved.dirty, saved.name]).toEqual([false, "a.dxf"]);
    expect([other.dirty, other.named]).toEqual([true, false]);
  });

  it("closing asks first, and no keeps the tab", () => {
    draw("n");
    const s = getActiveSession();
    const confirm = answer(false);
    closeTab(s.id);
    expect(confirm).toHaveBeenCalledOnce();
    expect(getSessions()).toContain(s);
    expect(ids()).toEqual(["n"]);
  });

  it("an unchanged tab closes without a question, and one tab always remains", () => {
    open("a.dxf", "a1");
    const confirm = answer(false);
    closeTab(getActiveSession().id);
    expect(confirm).not.toHaveBeenCalled();
    expect(getSessions()).toHaveLength(1);
    expect(ids()).toEqual([]);
  });

  it("a recovered drawing opens as an unsaved tab; text that is no drawing opens nothing", () => {
    draw("n");
    const json = JSON.stringify(doc.toJSON());
    expect(restoreRecoveredTab("a (recovered)", json)).toBe(true);
    expect([ids(), getActiveSession().dirty, getActiveSession().named]).toEqual([["n"], true, false]);
    const count = getSessions().length;
    expect(restoreRecoveredTab("x", "{broken")).toBe(false);
    expect(getSessions()).toHaveLength(count);
  });

  it("each tab keeps its own undo history and selection", () => {
    draw("a");
    useApp.setState({ selection: ["a"] });
    const a = getActiveSession().id;
    newTab();
    draw("b");
    bus.undo();
    expect(ids()).toEqual([]);
    switchToSession(a);
    expect([ids(), useApp.getState().selection]).toEqual([["a"], ["a"]]);
  });
});

describe("a block being edited in its own tab", () => {
  const bodyOf = (d = doc) => getBlock(d, "B")!.entities.map((e) => e.id).sort();
  const start = () => {
    open("host.dxf", "h1");
    bus.execute({ type: "define-block", name: "B", basePoint: { x: 0, y: 0 }, ids: ["h1"], insertId: "i1" });
    const host = getActiveSession();
    finishSessionSave("host.dxf", host.id, host.doc.revision);
    expect(beginBlockEdit("B")).toBeNull();
    return { host, editor: getActiveSession() };
  };

  it("shows changes in the drawing at once and saves them as one undo step", () => {
    const { host } = start();
    draw("n1");
    draw("n2");
    expect(bodyOf(host.doc)).toEqual(["h1", "n1", "n2"]);
    expect(saveBlockEdit()).toBeNull();
    expect(getActiveSession()).toBe(host);
    expect([host.dirty, getSessions().length]).toEqual([true, 1]);
    bus.undo();
    expect(bodyOf()).toEqual(["h1"]);
    bus.redo();
    expect(bodyOf()).toEqual(["h1", "n1", "n2"]);
  });

  it("discard puts the old block back", () => {
    const { host } = start();
    draw("n1");
    discardBlockEdit();
    expect([getActiveSession(), bodyOf(), host.dirty]).toEqual([host, ["h1"], false]);
  });

  it("a block renamed or deleted in the drawing meanwhile does not come back under its old name", () => {
    for (const command of [{ type: "rename-block", from: "B", to: "C" }, { type: "delete-block", name: "B", purge: true }] as const) {
      const { host, editor } = start();
      host.bus.execute(command);
      draw("n1");
      expect(saveBlockEdit()).not.toBeNull(); // told, and the editor stays open with the work in it
      expect(getActiveSession()).toBe(editor);
      discardBlockEdit();
      expect(getBlock(host.doc, "B")).toBeFalsy();
    }
  });

  it("a new base point or attribute counts as unsaved like any drawn line", () => {
    const { editor } = start();
    expect(editor.dirty).toBe(false);
    setBlockEditBase({ x: 5, y: 0 });
    expect(editor.dirty).toBe(true);
    discardBlockEdit();
    beginBlockEdit("B");
    setBlockEditAttributes([{ tag: "NO", prompt: "", default: "1", at: { x: 0, y: 0 }, height: 3 } as never]);
    expect(getActiveSession().dirty).toBe(true);
    const confirm = answer(false);
    closeTab(getActiveSession().id);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("closing the drawing asks about the block, then closes both; no keeps both", () => {
    const { host, editor } = start();
    draw("n1");
    const confirm = answer(false);
    closeTab(host.id);
    expect(confirm).toHaveBeenCalledOnce();
    expect(getSessions()).toEqual(expect.arrayContaining([host, editor]));
    answer(true);
    closeTab(host.id);
    expect(getSessions().some((s) => s === host || s === editor)).toBe(false);
    expect(getSessions()).toHaveLength(1);
    expect(getActiveSession()).toBe(getSessions()[0]);
  });

  it("opening the same file again does not pull the drawing from under the editor", () => {
    const { host } = start();
    draw("n1");
    open("host.dxf", "other");
    expect(bodyOf(host.doc)).toEqual(["h1", "n1"]);
    expect(getActiveSession()).not.toBe(host);
  });

  it("a drawing switched to view-only refuses the save and keeps the edit", () => {
    const { host, editor } = start();
    draw("n1");
    switchToSession(host.id);
    toggleEditLock();
    switchToSession(editor.id);
    expect(saveBlockEdit()).toMatch(/view-only/i);
    expect([getActiveSession(), ids(editor.doc)]).toEqual([editor, ["h1", "n1"]]);
    host.bus.locked = false;
    expect(saveBlockEdit()).toBeNull();
    expect(bodyOf()).toEqual(["h1", "n1"]);
  });

  it("the crash snapshot of the drawing holds the block edit, and is taken because of it", () => {
    const { host, editor } = start();
    expect(recoverableTabs().find((r) => r.id === host.id)!.dirty).toBe(false);
    draw("n1");
    const tab = recoverableTabs().find((r) => r.id === host.id)!;
    expect([tab.dirty, tab.skip]).toEqual([true, false]);
    expect(JSON.stringify(tab.toJSON())).toContain('"n1"');
    expect(recoverableTabs().find((r) => r.id === editor.id)!.skip).toBe(true);
  });
});
