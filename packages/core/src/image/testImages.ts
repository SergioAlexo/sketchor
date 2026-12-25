/** A syntactically valid JPEG header with no picture behind it: enough for everything here, which never decodes one. */
export function fakeJpeg(width: number, height: number, components: number): Uint8Array {
  const sof = [8, height >> 8, height & 255, width >> 8, width & 255, components, ...Array.from({ length: components }, (_, i) => [i + 1, 0x11, 0]).flat()];
  const sos = [components, ...Array.from({ length: components }, (_, i) => [i + 1, 0]).flat(), 0, 63, 0];
  const seg = (m: number, d: number[]) => [0xff, m, (d.length + 2) >> 8, (d.length + 2) & 255, ...d];
  return Uint8Array.from([0xff, 0xd8, ...seg(0xc0, sof), ...seg(0xda, sos), 1, 2, 3, 0xff, 0xd9]);
}
