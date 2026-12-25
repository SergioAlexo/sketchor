import { FLAG_AREA, STROKE_WORDS, type StrokeBuffers } from "./index";

/** Stroke buffers as one list in paint order, whatever blocks they are in: what the tests compare and read. */
export interface Flat {
  data: Uint32Array;
  count: number;
  entity: number[];
  part: number[];
  stage: number[];
  /** Per instance: the edge record of an area, as text; "" for the rest. */
  area: string[];
}

export function flatten(b: StrokeBuffers): Flat {
  const data = new Uint32Array(b.count * STROKE_WORDS);
  const out: Flat = { data, count: b.count, entity: [], part: [], stage: [], area: [] };
  let at = 0;
  for (let stage = 0; stage < b.stages.length; stage++) {
    for (const { geo, start } of b.blocks) {
      const f = new Float32Array(geo.data.buffer);
      for (const c of geo.chunks) {
        if (c.stage !== stage) continue;
        for (let k = c.first; k < c.first + c.count; k++) {
          const words = geo.data.slice(k * STROKE_WORDS, (k + 1) * STROKE_WORDS);
          let area = "";
          if (words[7] & FLAG_AREA) {
            const r = f[k * STROKE_WORDS + 6] * 4;
            area = geo.edges.subarray(r, r + 4 + geo.edges[r] * 4).join();
            words[6] = 0;
          }
          data.set(words, at++ * STROKE_WORDS);
          out.entity.push(start + geo.entity[k]);
          out.part.push(geo.part[k]);
          out.stage.push(stage);
          out.area.push(area);
        }
      }
    }
  }
  return out;
}
