import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

// Minimal PNG decoder for tests: 8-bit, non-interlaced grey, grey+alpha, RGB
// or RGBA. Returns RGBA bytes so it matches canvas ImageData.

export type DecodedPng = { width: number; height: number; data: Uint8Array };

export function decodePng(file: string): DecodedPng {
  const buf = readFileSync(file);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colourType = 0;
  const idat: Buffer[] = [];
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const body = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[12] !== 0) throw new Error("only 8-bit non-interlaced PNGs");
      colourType = body[9] as number;
    } else if (type === "IDAT") {
      idat.push(body);
    }
    offset += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colourType as 0 | 2 | 4 | 6];
  if (!channels) throw new Error(`unsupported colour type ${colourType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number;
    for (let x = 0; x < stride; x++) {
      const src = raw[y * (stride + 1) + 1 + x] as number;
      const a = x >= channels ? (pixels[y * stride + x - channels] as number) : 0;
      const b = y > 0 ? (pixels[(y - 1) * stride + x] as number) : 0;
      const c = x >= channels && y > 0 ? (pixels[(y - 1) * stride + x - channels] as number) : 0;
      let value: number;
      switch (filter) {
        case 0:
          value = src;
          break;
        case 1:
          value = src + a;
          break;
        case 2:
          value = src + b;
          break;
        case 3:
          value = src + Math.floor((a + b) / 2);
          break;
        default: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          value = src + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
      }
      pixels[y * stride + x] = value & 255;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * channels;
    if (channels <= 2) {
      const g = pixels[p] as number;
      data.set([g, g, g, channels === 2 ? (pixels[p + 1] as number) : 255], i * 4);
    } else {
      data.set(
        [
          pixels[p] as number,
          pixels[p + 1] as number,
          pixels[p + 2] as number,
          channels === 4 ? (pixels[p + 3] as number) : 255,
        ],
        i * 4,
      );
    }
  }
  return { width, height, data };
}
