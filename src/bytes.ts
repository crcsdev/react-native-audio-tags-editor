// Small byte helpers shared by the MP3, FLAC and M4A codecs.
import type { AudioFormat } from "./types";

export const encoder = new TextEncoder();
export const decoder = new TextDecoder();

export const ascii = (b: Uint8Array, o: number, n: number): string => {
  let s = "";
  for (let i = 0; i < n; i += 1) s += String.fromCharCode(b[o + i]);
  return s;
};

/** Big-endian unsigned 32-bit at `o`. */
export const u32 = (b: Uint8Array, o: number): number =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** Little-endian unsigned 32-bit at `o` (Vorbis comment). */
export const le32 = (b: Uint8Array, o: number): number =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** ID3 syncsafe integer (7 bits per byte) at `o`. */
export const syncsafe = (b: Uint8Array, o: number): number =>
  ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) |
  ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

export const be32bytes = (n: number): Uint8Array =>
  new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);

export const le32bytes = (n: number): Uint8Array =>
  new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);

export const syncsafeBytes = (n: number): Uint8Array =>
  new Uint8Array([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

export const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

/** Detects MP3 / FLAC / M4A from the file magic bytes. */
export function detectFormat(bytes: Uint8Array): AudioFormat {
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "fLaC") return "flac";
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp") return "m4a";
  if (bytes.length >= 3 && ascii(bytes, 0, 3) === "ID3") return "mp3";
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "mp3";
  return "unknown";
}
