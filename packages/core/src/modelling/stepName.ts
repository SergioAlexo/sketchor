/** A string inside a STEP file (ISO 10303-21): quotes and backslashes doubled, anything beyond ASCII as UTF-16 numbers. */
export function stepString(text: string): string {
  const plain = [...text].map((c) => (c < " " || c === "\x7f" ? " " : c)).join("");
  return plain
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "''")
    .replace(/[^\x20-\x7e]+/g, (run) => `\\X2\\${Array.from({ length: run.length }, (_, i) => run.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")).join("")}\\X0\\`);
}

/**
 * OpenCascade names every product "Open CASCADE STEP translator 7.6 1", and other CAD programs show that as the part's name.
 * Several parts get numbers after the name.
 */
export function nameStepParts(step: string, name: string): string {
  const numbers = new Map<string, number>();
  const wanted = /'Open CASCADE STEP translator [\d.]+ ([\d.]+)'/g;
  for (const m of step.matchAll(wanted)) if (!numbers.has(m[1])) numbers.set(m[1], numbers.size);
  return step
    .replace(wanted, (_, n: string) => `'${stepString(numbers.get(n) ? `${name} ${numbers.get(n)}` : name)}'`)
    .replace("FILE_NAME('Open CASCADE Shape Model'", () => `FILE_NAME('${stepString(name)}'`)
    .replace("('Author')", "('')")
    .replace("'Open CASCADE'),'Open CASCADE STEP", "''),'Open CASCADE STEP");
}
