/** PDF files for the tests, built inline (never customer files). */

export const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
export const cat = (...p: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(p.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of p) {
    out.set(b, o);
    o += b.length;
  }
  return out;
};

export type Obj = string | { dict: string; data: Uint8Array | string; raw?: boolean };

/** Builds a classic-xref PDF. `objs[n]` is object n+1; object 1 must be the catalog. */
export function buildPdf(objs: Obj[], opts: { brokenXref?: boolean; trailerExtra?: string; noStartxref?: boolean } = {}): Uint8Array {
  const parts: Uint8Array[] = [enc("%PDF-1.7\n")];
  let off = parts[0].length;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(off);
    let b: Uint8Array;
    if (typeof o === "string") b = enc(`${i + 1} 0 obj\n${o}\nendobj\n`);
    else {
      const d = typeof o.data === "string" ? enc(o.data) : o.data;
      b = cat(enc(`${i + 1} 0 obj\n<< ${o.dict} /Length ${d.length} >>\nstream\n`), d, enc("\nendstream\nendobj\n"));
    }
    parts.push(b);
    off += b.length;
  });
  const xrefAt = opts.brokenXref ? off + 12345 : off;
  let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) x += `${String(o).padStart(10, "0")} 00000 n \n`;
  x += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R ${opts.trailerExtra ?? ""}>>\n`;
  if (!opts.noStartxref) x += `startxref\n${xrefAt}\n%%EOF\n`;
  parts.push(enc(x));
  return cat(...parts);
}

/** Single-page document around a content stream. */
export function pageDoc(content: string, extra = "", opts: { compress?: Uint8Array; mediaBox?: string; pageExtra?: string; extraObjs?: Obj[] } = {}): Uint8Array {
  const data = opts.compress ?? enc(content);
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox ${opts.mediaBox ?? "[0 0 200 100]"} /Contents 4 0 R /Resources << ${extra} >> ${opts.pageExtra ?? ""}>>`,
    { dict: opts.compress ? "/Filter /FlateDecode" : "", data },
    ...(opts.extraObjs ?? []),
  ]);
}
