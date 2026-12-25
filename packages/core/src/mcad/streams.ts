/**
 * The named streams of a SolidWorks or Inventor file, whichever of the two
 * envelopes it uses.
 *
 * SolidWorks 2015+ writes its own block envelope: ZIP local file headers with
 * a per-file signature token and nibble-swapped entry names, raw DEFLATE
 * payloads. Layout taken from cadmpeg's published SLDPRT specification
 * (github.com/cadmpeg/cadmpeg, docs/formats/sldprt.md, CC BY 4.0).
 */
import { inflate, inflateRaw } from "../pdf/inflate";
import { isCfb, readCfb, type CfbStream } from "./cfb";

const MAX_ENTRY = 256 * 1024 * 1024;
const MAX_TOTAL = 768 * 1024 * 1024;

/** version-needed 20, flags 6, method 8 — sits 4 bytes after the substituted signature. */
const MARKER = [0x14, 0x00, 0x06, 0x00, 0x08, 0x00];

export function readSwBlocks(bytes: Uint8Array): CfbStream[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: CfbStream[] = [];
  let total = 0;
  for (let at = bytes.indexOf(MARKER[0], 4); at >= 0; at = bytes.indexOf(MARKER[0], at + 1)) {
    if (!MARKER.every((v, i) => bytes[at + i] === v)) continue;
    const head = at - 4;
    if (head + 30 > bytes.length) break;
    const compSize = view.getUint32(head + 18, true);
    const size = view.getUint32(head + 22, true);
    const nameLen = view.getUint16(head + 26, true);
    const data = head + 30 + nameLen + view.getUint16(head + 28, true);
    if (nameLen === 0 || nameLen > 512 || size > MAX_ENTRY || data + compSize > bytes.length) continue;
    let path = "";
    for (let i = 0; i < nameLen; i++) {
      const c = bytes[head + 30 + i];
      path += String.fromCharCode(((c << 4) | (c >> 4)) & 0xff);
    }
    total += size;
    if (total > MAX_TOTAL) break;
    out.push({ path, size, read: () => inflateRaw(bytes.subarray(data, data + compSize), size) });
    at = data + compSize - 1;
  }
  return out;
}

export function readStreams(bytes: Uint8Array): CfbStream[] {
  return isCfb(bytes) ? readCfb(bytes) : readSwBlocks(bytes);
}

/** 16-byte magic of the zlib wrapper on `…__ZLB` compound streams. */
const ZLB = [0x23, 0x1d, 0xd5, 0x71, 0xda, 0x81, 0x48, 0xa2, 0xa8, 0x58, 0x98, 0xb2, 0x1b, 0x89, 0xef, 0x99];

/** A stream's content with the `__ZLB` wrapper removed; empty when unreadable. */
export function contentOf(s: CfbStream): Uint8Array {
  try {
    const raw = s.read();
    if (raw.length < 24 || !ZLB.every((v, i) => raw[i] === v)) return raw;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const size = view.getUint32(16, true);
    const packed = view.getUint32(20, true);
    if (size > MAX_ENTRY || packed === 0) return new Uint8Array();
    return inflate(raw.subarray(24, 24 + packed), size);
  } catch {
    return new Uint8Array();
  }
}
