/**
 * The Android app's only way to receive and save files. A regression here means
 * "Open with Sketchor" shows an empty drawing, or a save that silently goes nowhere.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { androidSave, openWaitingFiles, pickerAccept, printPage } from "./androidBridge";

afterEach(() => vi.unstubAllGlobals());

describe("androidBridge", () => {
  it("leaves file pickers alone off Android and unfiltered on it", () => {
    expect(pickerAccept(".dxf")).toBe(".dxf");
    vi.stubGlobal("window", { SketchorAndroid: {} });
    expect(pickerAccept(".dxf")).toBe("");
  });

  it("prints through the system dialog on Android, window.print elsewhere", () => {
    const system = vi.fn();
    const browser = vi.fn();
    vi.stubGlobal("window", { print: browser });
    printPage("plan");
    vi.stubGlobal("window", { print: browser, SketchorAndroid: { print: system } });
    printPage("plan");
    expect(browser).toHaveBeenCalledTimes(1);
    expect(system).toHaveBeenCalledWith("plan");
  });

  it("opens each waiting file and reports the ones it cannot", async () => {
    const files = [
      { name: "a.dxf", path: "/c/a.dxf" },
      { name: "notes.zip", path: "/c/notes.zip" },
      { name: "gone.step", path: "/c/gone.step" },
    ];
    vi.stubGlobal("window", { SketchorAndroid: { takeOpenedFiles: () => JSON.stringify(files) } });
    const opened: string[] = [];
    const failed: string[] = [];
    await openWaitingFiles(
      async (path) => {
        if (path.includes("gone")) throw new Error("missing");
        return new ArrayBuffer(3);
      },
      async (name, file) => void opened.push(`${name}:${file.size}`),
      (m) => failed.push(m),
    );
    expect(opened).toEqual(["a.dxf:3"]);
    expect(failed).toHaveLength(2);
  });

  it("sends the exact bytes to the save dialog and resolves with its answer", async () => {
    const win: Record<string, unknown> = {};
    let sent = "";
    win.SketchorAndroid = {
      saveFile: (id: string, _name: string, _mime: string, base64: string) => {
        sent = base64;
        queueMicrotask(() => (win.__sketchorSaved as (i: string, n: string | null) => void)(id, "out.dxf"));
      },
    };
    vi.stubGlobal("window", win);
    await expect(androidSave("out.dxf", new Uint8Array([0, 255, 65]))).resolves.toBe("out.dxf");
    expect([...atob(sent)].map((c) => c.charCodeAt(0))).toEqual([0, 255, 65]);
  });
});
