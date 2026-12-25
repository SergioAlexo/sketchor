import { defineConfig } from "vite";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** E-03: a hash of everything the parsers are built from, so a build with a changed importer ignores what older ones cached. */
function sourceHash(): string {
  const h = createHash("sha256");
  for (const dir of ["./src", "../core/src"]) {
    const root = fileURLToPath(new URL(dir, import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    for (const f of files.map((f) => f.replace(/\\/g, "/")).sort()) h.update(f).update(readFileSync(join(root, f), "utf8").replace(/\r\n/g, "\n"));
  }
  return h.digest("hex").slice(0, 10);
}

/**
 * E-01/E-08: one ES module (`dist/sketchor-embed.js`) that defines
 * `<sketchor-view>`. three.js, the mesh parsers and the shared renderer are a
 * lazy chunk (`dist/chunks/`) fetched only when an element actually loads a
 * file, so a page with previews below the fold pays a few kB up front.
 * Chunks are imported relative to the entry, so the whole `dist/` folder can
 * be self-hosted anywhere (the "site mirror" case).
 */
export default defineConfig(({ command }) => ({
  // In the dev server every page load is its own "build", so an edited parser is never hidden behind the cache.
  define: { __EMBED_BUILD__: command === "build" ? JSON.stringify(sourceHash()) : "performance.timeOrigin" },
  resolve: {
    alias: {
      "@sketchor/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    // public/ only holds local demo models for the dev page; never ship them.
    copyPublicDir: false,
    lib: {
      entry: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "sketchor-embed.js",
    },
    rollupOptions: {
      // Shared code (theme tokens) stays in the entry instead of a facade + extra chunk request.
      preserveEntrySignatures: "allow-extension",
      output: { chunkFileNames: "chunks/[name]-[hash].js" },
    },
  },
}));
