/** The little XML reading both FreeCAD importers need: start tags in order, no tree. */

export type Attrs = Record<string, string>;

const unescape = (s: string): string =>
  s.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (all, name: string, dec?: string, hex?: string) => {
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
    if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    return { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[name.toLowerCase()] ?? all;
  });

/** Every start tag, in order, with its attributes. FreeCAD writes well-formed XML with double quotes. */
export function* tags(xml: string): Generator<{ name: string; attrs: Attrs }> {
  for (const m of xml.matchAll(/<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+="[^"]*")*)\s*\/?>/g)) {
    const attrs: Attrs = {};
    for (const a of m[2].matchAll(/([\w.:-]+)="([^"]*)"/g)) attrs[a[1]] = unescape(a[2]);
    yield { name: m[1], attrs };
  }
}
