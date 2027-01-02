import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** The shipped OpenCascade module, for tests. */
export async function testEngine<T>(): Promise<T> {
  const file = fileURLToPath(new URL("../../vendor/occt-import-js/occt-import-js.mjs", import.meta.url));
  // The glue takes node for a CommonJS host.
  Object.assign(globalThis, { require: createRequire(import.meta.url), __dirname: dirname(file) });
  const factory = (await import("../../vendor/occt-import-js/occt-import-js.mjs")).default as unknown as (o: object) => Promise<T>;
  return factory({ wasmBinary: readFileSync(file.replace(/\.mjs$/, ".wasm")) });
}
