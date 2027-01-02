// @vitest-environment jsdom
/**
 * Save and open. A wrong target overwrites somebody's file with another drawing, a wrong format turns an R12 file for
 * a laser shop into one its software cannot read, and a save that fails in silence is found out when the file is
 * needed. The file system here is a set of fake handles that remember what was written to them.
 */
import { parseDxf, type Entity } from "@sketchor/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { beginBlockEdit, bus, closeTab, doc, getActiveSession, getSessions, newTab, useApp } from "../state/store";
import { activeSaveTarget, bindDxfVersion, bindSaveHandle, bindSavePath, loadDrawingFile, openDrawing, saveCurrent, saveDrawing } from "./drawingFile";

type Handle = Parameters<typeof bindSaveHandle>[0];
interface Fake extends Handle {
  content: string | Uint8Array | null;
  aborted: number;
}

/** A file: writes land only on close, as in the browser. `fail` breaks the step of that name; `during` runs while writing. */
function fakeFile(name: string, opts: { fail?: "open" | "write" | "close"; during?: () => void; content?: string } = {}): Fake {
  const no = () => Promise.reject(new DOMException("gone", "NotFoundError"));
  const file: Fake = {
    name,
    content: opts.content ?? null,
    aborted: 0,
    getFile: async () => new File([(file.content ?? "") as string], name),
    createWritable: async () => {
      if (opts.fail === "open") return no();
      let staged: string | Uint8Array | null = null;
      return {
        write: async (data) => {
          opts.during?.();
          if (opts.fail === "write") return no();
          staged = data;
        },
        close: async () => {
          if (opts.fail === "close") return no();
          file.content = staged;
        },
        abort: async () => void file.aborted++,
      };
    },
  };
  return file;
}

const w = window as unknown as { showSaveFilePicker?: unknown; showOpenFilePicker?: unknown };
const picker = (file: Fake | "cancel") => {
  const f = vi.fn(async (_: { suggestedName: string }) => {
    if (file === "cancel") throw new DOMException("no", "AbortError");
    return file;
  });
  w.showSaveFilePicker = f;
  return f;
};
const line = (id: string): Entity => ({ id, type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } });
const draw = (id: string) => bus.execute({ type: "add-entity", entity: line(id) });
const notice = () => useApp.getState().saveNotice;
const versionOf = (f: Fake) => /\$ACADVER\s+1\s+(AC\d+)/.exec(String(f.content))?.[1];
/** The text of a DXF with `n` lines, as another program would have written it. */
const dxfText = async (n: number, format: "dxf" | "dxf-r12" = "dxf"): Promise<string> => {
  newTab();
  for (let i = 0; i < n; i++) draw(`t${i}`);
  const f = fakeFile("t.dxf");
  picker(f);
  await saveDrawing(format, undefined, "save-as");
  closeTab(getActiveSession().id);
  return String(f.content);
};
const openFile = async (f: Fake) => {
  w.showOpenFilePicker = async () => [f];
  await openDrawing();
};

beforeEach(() => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  while (getSessions().length > 1) closeTab(getSessions()[0].id);
  const last = getSessions()[0].id;
  newTab();
  closeTab(last);
  useApp.setState({ saveNotice: null, fileWarnings: [], displayUnit: "mm" });
  picker("cancel");
});

describe("saving", () => {
  it("asks for a place the first time and overwrites that file from then on", async () => {
    draw("a");
    const f = fakeFile("part.dxf");
    const ask = picker(f);
    await saveCurrent();
    expect(parseDxf(String(f.content)).entities).toHaveLength(1);
    expect([getActiveSession().name, getActiveSession().dirty]).toEqual(["part.dxf", false]);
    draw("b");
    await saveCurrent();
    expect(ask).toHaveBeenCalledOnce();
    expect(parseDxf(String(f.content)).entities).toHaveLength(2);
  });

  it("a dismissed dialog changes nothing", async () => {
    draw("a");
    await saveCurrent();
    expect([getActiveSession().dirty, activeSaveTarget(), notice()]).toEqual([true, null, null]);
  });

  it.each(["open", "write", "close"] as const)("says so when the file cannot be written (%s), and the drawing stays unsaved", async (fail) => {
    draw("a");
    const f = fakeFile("part.dxf", { fail, content: "old" });
    picker(f);
    await saveCurrent();
    expect(notice()?.kind).toBe("error");
    expect(notice()?.message).toContain("part.dxf");
    expect(getActiveSession().dirty).toBe(true);
    expect(activeSaveTarget()).toBeNull();
    expect([f.content, f.aborted]).toEqual(["old", fail === "open" ? 0 : 1]);
  });

  it("asks for another place when the tab's own file is gone, and moves the tab there", async () => {
    draw("a");
    bindSaveHandle(fakeFile("old.dxf", { fail: "open" }));
    const next = fakeFile("new.dxf");
    const ask = picker(next);
    await saveCurrent();
    expect(ask.mock.calls[0][0].suggestedName).toBe("old.dxf");
    expect([activeSaveTarget()?.name, getActiveSession().dirty]).toEqual(["new.dxf", false]);
    expect(next.content).toContain("LINE");
  });

  it("a line drawn while the file is being written is still unsaved afterwards", async () => {
    draw("a");
    picker(fakeFile("part.dxf", { during: () => draw("late") }));
    await saveCurrent();
    expect([getActiveSession().dirty, doc.all().length]).toEqual([true, 2]);
  });

  it("a copy leaves the tab with its own file, name and unsaved changes", async () => {
    draw("a");
    const own = fakeFile("own.dxf");
    picker(own);
    await saveCurrent();
    draw("b");
    const copy = fakeFile("copy.svg");
    picker(copy);
    await saveDrawing("svg", undefined, "save-copy");
    expect(copy.content).toContain("<svg");
    expect([activeSaveTarget()?.name, getActiveSession().name, getActiveSession().dirty]).toEqual(["own.dxf", "own.dxf", true]);
    await saveCurrent();
    expect(parseDxf(String(own.content)).entities).toHaveLength(2);
  });

  it("the file for a block is a copy: the block itself is still unsaved", async () => {
    draw("a");
    bus.execute({ type: "define-block", name: "B", basePoint: { x: 0, y: 0 }, ids: ["a"], insertId: "i" });
    beginBlockEdit("B");
    draw("n");
    const f = fakeFile("b.dxf");
    picker(f);
    await saveDrawing("dxf", undefined, "save-as");
    expect(f.content).toContain("LINE");
    expect([getActiveSession().dirty, getActiveSession().named, activeSaveTarget()]).toEqual([true, false, null]);
    await saveCurrent(); // Ctrl+S in the editor saves into the drawing, not to a file
    expect([getSessions().length, getActiveSession().blockEdit, getActiveSession().dirty]).toEqual([1, undefined, true]);
  });

  it("without a file dialog the drawing is downloaded under its own name", async () => {
    delete w.showSaveFilePicker;
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    draw("a");
    await saveDrawing("eps", undefined, "save-as");
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("drawing.eps");
    expect(getActiveSession().dirty).toBe(false);
    click.mockRestore();
  });
});

describe("the format of a plain save", () => {
  it("is DXF 2018 for a new drawing and stays R12 for a file opened as R12", async () => {
    const r12 = await dxfText(1, "dxf-r12");
    const f = fakeFile("laser.dxf", { content: r12 });
    await openFile(f);
    draw("n");
    await saveCurrent();
    expect(versionOf(f)).toBe("AC1009");
    expect(parseDxf(String(f.content)).entities).toHaveLength(2);

    newTab();
    draw("a");
    const fresh = fakeFile("new.dxf");
    picker(fresh);
    await saveCurrent();
    expect(versionOf(fresh)).toBe("AC1032");
  });

  it("follows the version of the file in the tab now, not one that was there before", async () => {
    draw("a");
    bindDxfVersion("0\nSECTION\n9\n$ACADVER\n1\nAC1009\n");
    bindDxfVersion("0\nSECTION\n9\n$ACADVER\n1\nAC1027\n");
    const f = fakeFile("a.dxf");
    picker(f);
    await saveCurrent();
    expect(versionOf(f)).toBe("AC1032");
  });

  it("is the one chosen last in Save As, and the suggested name keeps the drawing's own", async () => {
    draw("a");
    bindSavePath("C:\\jobs\\plate.v2.dxf");
    const f = fakeFile("plate.v2.svg");
    const ask = picker(f);
    await saveDrawing("svg", undefined, "save-as");
    expect(ask.mock.calls[0][0].suggestedName).toBe("plate.v2.svg");
    f.content = null;
    await saveCurrent();
    expect(f.content).toContain("<svg");
  });
});

describe("the file a save overwrites", () => {
  it("is the one that was opened - unless its format cannot be written back", async () => {
    const f = fakeFile("in.dxf", { content: await dxfText(2) });
    await openFile(f);
    expect(activeSaveTarget()?.name).toBe("in.dxf");
    for (const name of ["a.dwg", "a.pdf", "a.ai", "a.step"]) {
      newTab();
      draw("x");
      bindSavePath(`C:\\${name}`);
      expect(activeSaveTarget(), name).toBeNull();
    }
  });

  it("is not another folder's file of the same name opened into the tab later", async () => {
    const first = fakeFile("part.dxf", { content: await dxfText(1) });
    const before = first.content;
    await openFile(first);
    const tab = getActiveSession();
    // Dropped on the window: Sketchor gets the content but no place to write to.
    await loadDrawingFile("part.dxf", new File([await dxfText(3)], "part.dxf"));
    expect(getActiveSession()).toBe(tab);
    expect(doc.all()).toHaveLength(3);
    expect(activeSaveTarget()).toBeNull();
    await saveCurrent();
    expect(first.content).toBe(before);
  });

  it("is a .sketchor file with everything in it, which Save then overwrites", async () => {
    draw("a");
    bus.execute({ type: "put-param", name: "width", expression: "40 mm" });
    useApp.getState().setDisplayUnit("in");
    const file = fakeFile("plate.sketchor");
    picker(file);
    await saveDrawing("sketchor", undefined, "save-as");
    const saved = doc.toJSON();
    newTab();
    useApp.getState().setDisplayUnit("mm");
    w.showOpenFilePicker = async () => [fakeFile("again.sketchor", { content: String(file.content) })];
    await openDrawing();
    expect({ ...doc.toJSON(), settings: {} }).toEqual({ ...saved, settings: {} });
    expect(useApp.getState().displayUnit).toBe("in");
    expect(activeSaveTarget()).toMatchObject({ name: "again.sketchor", format: "sketchor" });
    expect(getActiveSession().dirty).toBe(false);
    // The opened document is the one being edited, and its undo starts empty.
    bus.undo();
    expect(doc.all()).toHaveLength(1);
    draw("b");
    expect(getActiveSession().dirty).toBe(true);
  });

  it("is not a damaged .sketchor file", async () => {
    const file = fakeFile("torn.sketchor", { content: '{"format":"sketchor","entities":[{"id"' });
    w.showOpenFilePicker = async () => [file];
    await openDrawing();
    expect(activeSaveTarget()).toBeNull();
    expect(useApp.getState().fileWarnings.join()).toContain(".sketchor");
  });

  it("is never one that could not be read", async () => {
    const f = fakeFile("broken.dxf", { content: "this is no drawing" });
    await openFile(f);
    expect(doc.all()).toHaveLength(0);
    await saveCurrent();
    expect([f.content, activeSaveTarget()]).toEqual(["this is no drawing", null]);
  });

  it("keeps two tabs apart when a changed drawing is opened again", async () => {
    const f = fakeFile("part.dxf", { content: await dxfText(1) });
    await openFile(f);
    const mine = getActiveSession();
    draw("work");
    await openFile(f);
    expect(getActiveSession()).not.toBe(mine);
    expect([mine.dirty, mine.doc.all().length, doc.all().length]).toEqual([true, 2, 1]);
  });

  it("on the desktop is written by path, text and binary alike; a refused write is reported", async () => {
    const invoke = vi.fn(async (_cmd: string, _args: Record<string, string>): Promise<void> => undefined);
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
    draw("a");
    bindSavePath("C:\\jobs\\plate.dxf");
    await saveCurrent();
    expect([invoke.mock.calls[0][0], invoke.mock.calls[0][1].path]).toEqual(["write_drawing_file", "C:\\jobs\\plate.dxf"]);
    expect(parseDxf(invoke.mock.calls[0][1].contents).entities).toHaveLength(1);
    expect(getActiveSession().dirty).toBe(false);
    draw("b");
    invoke.mockRejectedValueOnce(new Error("disk full"));
    await saveCurrent(); // the dialog that follows is dismissed
    expect([notice()?.kind, getActiveSession().dirty, activeSaveTarget()?.name]).toEqual(["error", true, "plate.dxf"]);
  });
});

describe("a drawing with 3D features", () => {
  const extrude = () => bus.execute({ type: "add-feature", feature: { name: "Extrude 1", id: "fx", order: 0, type: "extrude", inputs: { regions: "all", depth: 10 } } });

  it("is saved as .sketchor unless it already has a file, and comes back with them", async () => {
    newTab();
    draw("a");
    extrude();
    const f = fakeFile("part.sketchor");
    const ask = picker(f);
    await saveCurrent();
    expect(ask.mock.calls[0][0].suggestedName).toBe("drawing.sketchor");
    expect(useApp.getState().fileWarnings).toEqual([]);
    closeTab(getActiveSession().id);
    await openFile(f);
    expect(doc.records("features").map((r) => r.id)).toEqual(["fx"]);
  });

  it("says that a DXF leaves them out for other programs", async () => {
    newTab();
    draw("a");
    extrude();
    picker(fakeFile("part.dxf"));
    await saveDrawing("dxf", undefined, "save-as");
    expect(useApp.getState().fileWarnings.join()).toMatch(/3D features/);
  });
});
