/**
 * SolidWorks assemblies. Three streams together place the cached meshes:
 *
 * - `swXmlContents/COMPINSTANCETREE`: the models, their component references
 *   and each reference's 4x4 transform (row vectors, translation last, metres).
 * - `FaceTessellations/000-000-NNN`: one record per unique component mesh, in
 *   that component's own coordinates.
 * - `FaceTessellations/Directory`: component path to record, by an 8-byte key.
 *
 * Instances the directory gives no record (pattern copies, repeats) share the
 * mesh of another instance of the same model.
 */
import type { CfbStream } from "./cfb";
import { readDisplayList, type FaceTessellation } from "./displayList";
import { contentOf } from "./streams";

export interface AssemblyNode {
  name: string;
  /** Faces of a component, already placed in assembly space (millimetres); empty on sub-assemblies. */
  faces: FaceTessellation[];
  children: AssemblyNode[];
}

const MAX_INSTANCES = 20_000;
const MAX_DEPTH = 32;
const MAX_VERTICES = 8_000_000;

interface Reference {
  name: string;
  number: string;
  model: string;
  matrix: number[];
  shown: boolean;
}

interface Model {
  name: string;
  refs: Reference[];
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const unescape = (s: string): string =>
  s.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (all, name: string, dec?: string, hex?: string) => {
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
    if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    return { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[name.toLowerCase()] ?? all;
  });

function readTree(xml: string): Map<string, Model> {
  const models = new Map<string, Model>();
  let current: Model | null = null;
  for (const tag of xml.matchAll(/<(swModel|swReference)\s((?:[^>"]|"[^"]*")*)>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of tag[2].matchAll(/([\w:]+)="([^"]*)"/g)) attrs[a[1]] = unescape(a[2]);
    if (tag[1] === "swModel") {
      current = { name: attrs.swName ?? "", refs: [] };
      models.set(attrs.id, current);
    } else if (current) {
      const matrix = (attrs.swTransform ?? "").trim().split(/\s+/).map(Number);
      current.refs.push({
        name: attrs.swName ?? "",
        number: attrs.swReferenceNumber ?? "1",
        model: attrs.swModelRef,
        matrix: matrix.length === 16 && matrix.every(Number.isFinite) ? matrix : IDENTITY,
        shown: attrs.swSuppressed !== "YES" && attrs.swHidden !== "YES",
      });
    }
  }
  return models;
}

/** MFC UTF-16 strings (`FF FE FF length`) with the offsets around them. */
function readStrings(d: Uint8Array): { at: number; end: number; text: string }[] {
  const out: { at: number; end: number; text: string }[] = [];
  for (let at = d.indexOf(0xff); at >= 0 && at + 4 <= d.length; at = d.indexOf(0xff, at + 1)) {
    if (d[at + 1] !== 0xfe || d[at + 2] !== 0xff) continue;
    let length = d[at + 3];
    let from = at + 4;
    if (length === 0xff) {
      length = d[from] | (d[from + 1] << 8);
      from += 2;
    }
    const end = from + length * 2;
    if (end > d.length) continue;
    let text = "";
    for (let i = from; i < end; i += 2) text += String.fromCharCode(d[i] | (d[i + 1] << 8));
    out.push({ at, end, text });
    at = end - 1;
  }
  return out;
}

interface Record_ {
  stream: string;
  key: string;
}

/** Component path (`A-1@Root/B-2@A`) to the record holding its mesh. */
function readDirectory(d: Uint8Array): Map<string, Record_> {
  const out = new Map<string, Record_>();
  const strings = readStrings(d);
  for (let i = 1; i < strings.length; i++) {
    const path = strings[i - 1].text;
    const { at, text: stream } = strings[i];
    if (!path.includes("@") || !/^\d{3}-\d{3}-\d{3}$/.test(stream) || at < 8) continue;
    if (!out.has(path)) out.set(path, { stream, key: String.fromCharCode(...d.subarray(at - 8, at)) });
  }
  return out;
}

/** Faces of each wanted record; a record runs from its key to the next one. */
function readRecords(streams: CfbStream[], wanted: Iterable<Record_>): Map<string, FaceTessellation[]> {
  const byStream = new Map<string, Set<string>>();
  for (const { stream, key } of wanted) byStream.set(stream, (byStream.get(stream) ?? new Set()).add(key));
  const out = new Map<string, FaceTessellation[]>();
  for (const [name, keys] of byStream) {
    const found = streams.find((s) => s.path === `FaceTessellations/${name}`);
    if (!found) continue;
    const data = contentOf(found);
    const starts: { key: string; at: number }[] = [];
    for (const key of keys) {
      const bytes = Array.from(key, (c) => c.charCodeAt(0));
      for (let at = data.indexOf(bytes[0]); at >= 0; at = data.indexOf(bytes[0], at + 1)) {
        if (!bytes.every((v, i) => data[at + i] === v)) continue;
        starts.push({ key, at });
        break;
      }
    }
    starts.sort((a, b) => a.at - b.at);
    starts.forEach((s, i) => out.set(name + s.key, readDisplayList(data.subarray(s.at, starts[i + 1]?.at ?? data.length))));
  }
  return out;
}

/** a then b, for row vectors. */
function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return out;
}

function place(face: FaceTessellation, m: number[]): FaceTessellation {
  const apply = (v: number[], move: number): number[] => {
    const out = new Array<number>(v.length);
    for (let i = 0; i < v.length; i += 3) {
      for (let k = 0; k < 3; k++) out[i + k] = v[i] * m[k] + v[i + 1] * m[4 + k] + v[i + 2] * m[8 + k] + move * m[12 + k] * 1000;
    }
    return out;
  };
  // A mirrored placement turns the triangles inside out.
  const mirrored =
    m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]) < 0;
  let indices = face.indices;
  if (mirrored) {
    indices = indices.slice();
    for (let i = 0; i + 2 < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  }
  return { positions: apply(face.positions, 1), normals: apply(face.normals, 0), indices };
}

/** The placed component tree, or null when the file does not hold what it takes to build one. */
export function readAssemblyStreams(streams: CfbStream[]): AssemblyNode | null {
  const last = (path: string) => {
    for (let i = streams.length - 1; i >= 0; i--) if (streams[i].path === path) return streams[i];
    return undefined;
  };
  const xml = last("swXmlContents/COMPINSTANCETREE");
  const directory = last("FaceTessellations/Directory");
  if (!xml || !directory) return null;
  const models = readTree(new TextDecoder().decode(contentOf(xml)));
  const records = readDirectory(contentOf(directory));
  const roots = new Set([...records.keys()].map((p) => p.split("/")[0].split("@").pop()!));
  const used = new Set([...models.values()].flatMap((m) => m.refs.map((r) => r.model)));
  const top = [...models].filter(([id, m]) => !used.has(id) && m.refs.length);
  const root = (top.find(([, m]) => roots.has(m.name)) ?? top[0])?.[1];
  if (!root) return null;

  // Which record draws each model, learnt from whichever instance has one.
  const recordOf = new Map<string, Record_>();
  let count = 0;
  const walk = (model: Model, path: string, seen: (ref: Reference, path: string) => void, depth: number): void => {
    for (const ref of model.refs) {
      if (++count > MAX_INSTANCES || depth > MAX_DEPTH) return;
      const here = `${path}${path ? "/" : ""}${ref.name}-${ref.number}@${model.name}`;
      seen(ref, here);
      const child = models.get(ref.model);
      if (child?.refs.length) walk(child, here, seen, depth + 1);
    }
  };
  walk(root, "", (ref, path) => {
    const record = records.get(path);
    if (record && !recordOf.has(ref.model)) recordOf.set(ref.model, record);
  }, 0);
  const meshes = readRecords(streams, recordOf.values());

  let vertices = 0;
  let instances = 0;
  let drawn = 0;
  const build = (model: Model, world: number[], depth: number): AssemblyNode[] =>
    model.refs.flatMap((ref) => {
      if (!ref.shown || ++instances > MAX_INSTANCES || depth > MAX_DEPTH) return [];
      const matrix = multiply(ref.matrix, world);
      const node: AssemblyNode = { name: `${ref.name}-${ref.number}`, faces: [], children: [] };
      const child = models.get(ref.model);
      if (child?.refs.length) node.children = build(child, matrix, depth + 1);
      else {
        const record = recordOf.get(ref.model);
        for (const face of (record && meshes.get(record.stream + record.key)) || []) {
          if ((vertices += face.positions.length / 3) > MAX_VERTICES) break;
          node.faces.push(place(face, matrix));
          drawn++;
        }
      }
      return node.faces.length || node.children.length ? [node] : [];
    });
  const children = build(root, IDENTITY, 0);
  return drawn ? { name: root.name, faces: [], children } : null;
}
