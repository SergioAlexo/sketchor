// @vitest-environment jsdom
/**
 * Published sheets are printed from their PDF. Printing the page around the viewer instead puts one cut-off sheet with
 * the viewer's toolbar on paper, whatever paper size and however many sheets the user set up.
 */
import { afterEach, expect, it, vi } from "vitest";
import { PDF_FRAME_ID, printHtml } from "./printHtml";

const press = async () => {
  document.querySelector<HTMLButtonElement>("#sketchor-print-go")!.click();
  await new Promise((r) => setTimeout(r, 0));
};
const viewer = (on: boolean) => Object.defineProperty(navigator, "pdfViewerEnabled", { value: on, configurable: true });

afterEach(() => vi.restoreAllMocks());

it("prints the PDF where the browser can show one, and the page where it cannot or there is none", async () => {
  const page = vi.spyOn(window, "print").mockImplementation(() => undefined);
  const body = `<iframe id="${PDF_FRAME_ID}"></iframe>`;
  printHtml(body);
  const pdf = vi.fn();
  document.querySelector<HTMLIFrameElement>(`#${PDF_FRAME_ID}`)!.contentWindow!.print = pdf;
  viewer(true);
  await press();
  expect([pdf.mock.calls.length, page.mock.calls.length]).toEqual([1, 0]);
  viewer(false);
  await press();
  expect([pdf.mock.calls.length, page.mock.calls.length]).toEqual([1, 1]);
  viewer(true);
  printHtml("<p>plan</p>");
  await press();
  expect(page).toHaveBeenCalledTimes(2);
});
