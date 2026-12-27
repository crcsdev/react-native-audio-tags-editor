// react-native-id3-editor — read and write music tags in MP3 (ID3v2),
// FLAC (Vorbis comment + picture block) and M4A (iTunes atoms) bytes.
// Pure TypeScript, zero dependencies: works in React Native, Expo,
// web/PWA and Node. The audio is never touched: writing rebuilds only
// the tag/metadata area and keeps every audio byte exactly as it was.
// Unknown frames/blocks/atoms are preserved.

export interface Id3Cover {
  mimeType: string; // "image/jpeg" | "image/png" | ...
  data: Uint8Array;
  pictureType?: number; // ID3 APIC type, 3 = front cover (default)
  description?: string;
}

export interface Id3Tags {
  title?: string;
  artist?: string;
  album?: string;
  year?: string; // "2026" (TYER/TDRC)
  genre?: string; // TCON, free text
  track?: string; // TRCK, "3" or "3/12"
  cover?: Id3Cover | null; // null removes the cover
}

export type AudioFormat = "mp3" | "flac" | "m4a" | "unknown";

export interface Id3ReadResult extends Id3Tags {
  /** Detected container format. */
  format?: AudioFormat;
  /** ID3v2 major version found (3 or 4), undefined when untagged. */
  version?: number;
  /** Offset where the audio starts (end of the tag). */
  audioOffset: number;
}

export interface Id3WriteResult {
  bytes: Uint8Array;
  /** Original bytes, to restore/undo. Always returned. */
  backup: Uint8Array;
}

const TEXT_FRAMES: Record<string, keyof Id3Tags> = {
  TIT2: "title",
  TPE1: "artist",
  TALB: "album",
  TYER: "year",
  TDRC: "year",
  TCON: "genre",
  TRCK: "track",
};
const FRAME_FOR: Partial<Record<keyof Id3Tags, string>> = {
  title: "TIT2",
  artist: "TPE1",
  album: "TALB",
  year: "TYER",
  genre: "TCON",
  track: "TRCK",
};
const MANAGED = new Set([...Object.keys(TEXT_FRAMES), "APIC"]);

const ascii = (b: Uint8Array, o: number, n: number): string => {
  let s = "";
  for (let i = 0; i < n; i += 1) s += String.fromCharCode(b[o + i]);
  return s;
};
const u32 = (b: Uint8Array, o: number): number =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const syncsafe = (b: Uint8Array, o: number): number =>
  ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) |
  ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

interface RawFrame { id: string; body: Uint8Array }

function parseHeader(bytes: Uint8Array): { version: number; tagEnd: number } | null {
  if (bytes.length < 10 || ascii(bytes, 0, 3) !== "ID3") return null;
  const version = bytes[3];
  if (version !== 3 && version !== 4) return null;
  const size = syncsafe(bytes, 6);
  const tagEnd = Math.min(bytes.length, 10 + size);
  return { version, tagEnd };
}

function parseFrames(bytes: Uint8Array, version: number, tagEnd: number): RawFrame[] {
  const frames: RawFrame[] = [];
  let offset = 10;
  while (offset + 10 <= tagEnd) {
    const id = ascii(bytes, offset, 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = version >= 4 ? syncsafe(bytes, offset + 4) : u32(bytes, offset + 4);
    const start = offset + 10;
    if (size < 0 || start + size > tagEnd) break;
    frames.push({ id, body: bytes.slice(start, start + size) });
    offset = start + size;
  }
  return frames;
}

function decodeText(body: Uint8Array): string {
  if (!body.length) return "";
  const enc = body[0];
  const rest = body.subarray(1);
  const dec = (label: string) =>
    new TextDecoder(label).decode(rest).replace(/\0+$/, "").trim();
  if (enc === 1 || enc === 2) return dec("utf-16");
  if (enc === 3) return dec("utf-8");
  return dec("iso-8859-1");
}

function decodeCover(body: Uint8Array): Id3Cover | undefined {
  if (body.length < 4) return undefined;
  const enc = body[0];
  let p = 1;
  while (p < body.length && body[p] !== 0) p += 1;
  const mimeType = ascii(body, 1, p - 1) || "image/jpeg";
  p += 1;
  const pictureType = body[p];
  p += 1;
  let description = "";
  if (enc === 1 || enc === 2) {
    const start = p;
    while (p + 1 < body.length && (body[p] !== 0 || body[p + 1] !== 0)) p += 2;
    description = new TextDecoder("utf-16").decode(body.subarray(start, p)).replace(/\0+$/, "");
    p += 2;
  } else {
    const start = p;
    while (p < body.length && body[p] !== 0) p += 1;
    description = new TextDecoder(enc === 3 ? "utf-8" : "iso-8859-1")
      .decode(body.subarray(start, p));
    p += 1;
  }
  if (p >= body.length) return undefined;
  return { mimeType, data: body.slice(p), pictureType, description };
}

/** Reads the ID3v2 tags of an MP3. Never throws; untagged = {}. */
function readMp3(bytes: Uint8Array): Id3ReadResult {
  try {
    const header = parseHeader(bytes);
    if (!header) return { audioOffset: 0 };
    const result: Id3ReadResult = {
      version: header.version,
      audioOffset: header.tagEnd,
    };
    for (const frame of parseFrames(bytes, header.version, header.tagEnd)) {
      const key = TEXT_FRAMES[frame.id];
      if (key && result[key] === undefined) {
        const value = decodeText(frame.body);
        if (value) (result as unknown as Record<string, unknown>)[key] = value;
      } else if (frame.id === "APIC" && !result.cover) {
        result.cover = decodeCover(frame.body);
      }
    }
    return result;
  } catch {
    return { audioOffset: 0 };
  }
}

function encodeTextFrame(id: string, value: string): RawFrame {
  const utf8 = new TextEncoder().encode(value);
  const body = new Uint8Array(1 + utf8.length);
  body[0] = 3; // UTF-8
  body.set(utf8, 1);
  return { id, body };
}

function encodeCoverFrame(cover: Id3Cover): RawFrame {
  const mime = new TextEncoder().encode(cover.mimeType || "image/jpeg");
  const desc = new TextEncoder().encode(cover.description ?? "");
  const body = new Uint8Array(1 + mime.length + 1 + 1 + desc.length + 1 + cover.data.length);
  let p = 0;
  body[p++] = 3;
  body.set(mime, p); p += mime.length;
  body[p++] = 0;
  body[p++] = cover.pictureType ?? 3;
  body.set(desc, p); p += desc.length;
  body[p++] = 0;
  body.set(cover.data, p);
  return { id: "APIC", body };
}

function buildTag(frames: RawFrame[], version: number): Uint8Array {
  const bodySize = frames.reduce((sum, f) => sum + 10 + f.body.length, 0);
  const out = new Uint8Array(10 + bodySize);
  out.set([0x49, 0x44, 0x33, version, 0, 0]); // "ID3", version, flags
  out[6] = (bodySize >> 21) & 0x7f;
  out[7] = (bodySize >> 14) & 0x7f;
  out[8] = (bodySize >> 7) & 0x7f;
  out[9] = bodySize & 0x7f;
  let p = 10;
  for (const frame of frames) {
    for (let i = 0; i < 4; i += 1) out[p + i] = frame.id.charCodeAt(i);
    const size = frame.body.length;
    if (version >= 4) {
      out[p + 4] = (size >> 21) & 0x7f;
      out[p + 5] = (size >> 14) & 0x7f;
      out[p + 6] = (size >> 7) & 0x7f;
      out[p + 7] = size & 0x7f;
    } else {
      out[p + 4] = (size >> 24) & 0xff;
      out[p + 5] = (size >> 16) & 0xff;
      out[p + 6] = (size >> 8) & 0xff;
      out[p + 7] = size & 0xff;
    }
    out.set(frame.body, p + 10);
    p += 10 + size;
  }
  return out;
}

/**
 * Writes tags into MP3 bytes. Fields left undefined keep their
 * current value; empty string (or cover: null) removes the field.
 * Unknown frames are preserved and the audio bytes after the tag
 * are copied untouched. Returns the new bytes plus the original
 * bytes as `backup`, so callers can undo.
 */
function writeMp3(bytes: Uint8Array, tags: Id3Tags): Id3WriteResult {
  const header = parseHeader(bytes);
  const version = header?.version ?? 3;
  const audio = header ? bytes.subarray(header.tagEnd) : bytes;
  const kept = header
    ? parseFrames(bytes, header.version, header.tagEnd).filter((f) => !MANAGED.has(f.id))
    : [];
  const current = readMp3(bytes);
  const frames: RawFrame[] = [...kept];
  for (const key of Object.keys(FRAME_FOR) as (keyof Id3Tags)[]) {
    const value = tags[key] === undefined ? current[key] : tags[key];
    if (typeof value === "string" && value.trim()) {
      frames.push(encodeTextFrame(FRAME_FOR[key]!, value.trim()));
    }
  }
  const cover = tags.cover === undefined ? current.cover : tags.cover;
  if (cover && cover.data.length) frames.push(encodeCoverFrame(cover));
  const tag = buildTag(frames, version);
  const out = new Uint8Array(tag.length + audio.length);
  out.set(tag, 0);
  out.set(audio, tag.length);
  return { bytes: out, backup: bytes.slice() };
}

/** Minimal file adapter, so any storage layer can be plugged in
 *  (expo-file-system, react-native-fs, Node fs, IndexedDB...). */
export interface Id3FileAdapter {
  read(uri: string): Promise<Uint8Array>;
  write(uri: string, bytes: Uint8Array): Promise<void>;
}

export async function readId3File(
  uri: string,
  fs: Id3FileAdapter,
): Promise<Id3ReadResult> {
  return readTags(await fs.read(uri));
}

/**
 * Edits a file in place. When `backupUri` is given, the original
 * bytes are written there first; on any failure the original file
 * is restored from memory and the error is rethrown.
 */
export async function editId3File(
  uri: string,
  tags: Id3Tags,
  fs: Id3FileAdapter,
  options?: { backupUri?: string },
): Promise<Id3ReadResult> {
  const original = await fs.read(uri);
  const { bytes, backup } = writeTags(original, tags);
  if (options?.backupUri) await fs.write(options.backupUri, backup);
  try {
    await fs.write(uri, bytes);
  } catch (error) {
    await fs.write(uri, backup).catch(() => {});
    throw error;
  }
  return readTags(bytes);
}

// ─── Format detection ────────────────────────────────────────────────

/** Detects MP3 / FLAC / M4A from the file magic bytes. */
export function detectFormat(bytes: Uint8Array): AudioFormat {
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "fLaC") return "flac";
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp") return "m4a";
  if (bytes.length >= 3 && ascii(bytes, 0, 3) === "ID3") return "mp3";
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "mp3";
  return "unknown";
}

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const be32bytes = (n: number): Uint8Array =>
  new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
const le32bytes = (n: number): Uint8Array =>
  new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
const le32 = (b: Uint8Array, o: number): number =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

// ─── FLAC: Vorbis comment (block 4) + picture (block 6) ─────────────

const FLAC_KEYS: Record<string, keyof Id3Tags> = {
  TITLE: "title", ARTIST: "artist", ALBUM: "album",
  DATE: "year", YEAR: "year", GENRE: "genre", TRACKNUMBER: "track",
};
const FLAC_KEY_FOR: Partial<Record<keyof Id3Tags, string>> = {
  title: "TITLE", artist: "ARTIST", album: "ALBUM",
  year: "DATE", genre: "GENRE", track: "TRACKNUMBER",
};

interface FlacBlock { type: number; body: Uint8Array }

function parseFlac(bytes: Uint8Array): { blocks: FlacBlock[]; audioOffset: number } | null {
  if (detectFormat(bytes) !== "flac") return null;
  const blocks: FlacBlock[] = [];
  let o = 4;
  while (o + 4 <= bytes.length) {
    const last = (bytes[o] & 0x80) !== 0;
    const type = bytes[o] & 0x7f;
    const len = (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3];
    if (o + 4 + len > bytes.length) return null;
    blocks.push({ type, body: bytes.slice(o + 4, o + 4 + len) });
    o += 4 + len;
    if (last) break;
  }
  if (!blocks.length || blocks[0].type !== 0) return null;
  return { blocks, audioOffset: o };
}

function parseVorbis(body: Uint8Array): { vendor: string; entries: string[] } {
  let o = 0;
  const vendorLen = le32(body, o); o += 4;
  const vendor = new TextDecoder().decode(body.subarray(o, o + vendorLen)); o += vendorLen;
  const count = le32(body, o); o += 4;
  const entries: string[] = [];
  for (let i = 0; i < count && o + 4 <= body.length; i += 1) {
    const len = le32(body, o); o += 4;
    entries.push(new TextDecoder().decode(body.subarray(o, o + len)));
    o += len;
  }
  return { vendor, entries };
}

function buildVorbis(vendor: string, entries: string[]): Uint8Array {
  const enc = new TextEncoder();
  const v = enc.encode(vendor || "react-native-id3-editor");
  const parts: Uint8Array[] = [le32bytes(v.length), v, le32bytes(entries.length)];
  for (const e of entries) {
    const b = enc.encode(e);
    parts.push(le32bytes(b.length), b);
  }
  return concat(parts);
}

function parseFlacPicture(body: Uint8Array): Id3Cover | undefined {
  try {
    let o = 0;
    const pictureType = u32(body, o); o += 4;
    const mimeLen = u32(body, o); o += 4;
    const mimeType = ascii(body, o, mimeLen) || "image/jpeg"; o += mimeLen;
    const descLen = u32(body, o); o += 4;
    const description = new TextDecoder().decode(body.subarray(o, o + descLen)); o += descLen;
    o += 16; // width, height, depth, colors
    const dataLen = u32(body, o); o += 4;
    if (o + dataLen > body.length) return undefined;
    return { mimeType, data: body.slice(o, o + dataLen), pictureType, description };
  } catch { return undefined; }
}

function buildFlacPicture(cover: Id3Cover): Uint8Array {
  const enc = new TextEncoder();
  const mime = enc.encode(cover.mimeType || "image/jpeg");
  const desc = enc.encode(cover.description ?? "");
  return concat([
    be32bytes(cover.pictureType ?? 3),
    be32bytes(mime.length), mime,
    be32bytes(desc.length), desc,
    be32bytes(0), be32bytes(0), be32bytes(0), be32bytes(0),
    be32bytes(cover.data.length), cover.data,
  ]);
}

function readFlac(bytes: Uint8Array): Id3ReadResult {
  const parsed = parseFlac(bytes);
  if (!parsed) return { format: "flac", audioOffset: 0 };
  const result: Id3ReadResult = { format: "flac", audioOffset: parsed.audioOffset };
  for (const block of parsed.blocks) {
    if (block.type === 4) {
      for (const entry of parseVorbis(block.body).entries) {
        const eq = entry.indexOf("=");
        if (eq < 1) continue;
        const key = FLAC_KEYS[entry.slice(0, eq).toUpperCase()];
        const value = entry.slice(eq + 1).trim();
        if (key && value && result[key] === undefined) {
          (result as unknown as Record<string, unknown>)[key] =
            key === "year" ? value.slice(0, 4) : value;
        }
      }
    } else if (block.type === 6 && !result.cover) {
      result.cover = parseFlacPicture(block.body);
    }
  }
  return result;
}

function writeFlac(bytes: Uint8Array, tags: Id3Tags): Id3WriteResult {
  const parsed = parseFlac(bytes);
  if (!parsed) throw new Error("invalid FLAC file");
  const current = readFlac(bytes);
  const oldVorbis = parsed.blocks.find((b) => b.type === 4);
  const { vendor, entries } = oldVorbis
    ? parseVorbis(oldVorbis.body)
    : { vendor: "react-native-id3-editor", entries: [] as string[] };
  const managed = new Set(Object.keys(FLAC_KEYS));
  const kept = entries.filter((e) => {
    const eq = e.indexOf("=");
    return eq < 1 || !managed.has(e.slice(0, eq).toUpperCase());
  });
  for (const key of Object.keys(FLAC_KEY_FOR) as (keyof Id3Tags)[]) {
    const value = tags[key] === undefined ? current[key] : tags[key];
    if (typeof value === "string" && value.trim()) {
      kept.push(`${FLAC_KEY_FOR[key]}=${value.trim()}`);
    }
  }
  const cover = tags.cover === undefined ? current.cover : tags.cover;
  const blocks: FlacBlock[] = [];
  let vorbisDone = false;
  let pictureDone = false;
  for (const block of parsed.blocks) {
    if (block.type === 4) {
      if (!vorbisDone) { blocks.push({ type: 4, body: buildVorbis(vendor, kept) }); vorbisDone = true; }
    } else if (block.type === 6) {
      if (cover && cover.data.length && !pictureDone) {
        blocks.push({ type: 6, body: buildFlacPicture(cover) }); pictureDone = true;
      }
      // cover: null drops every picture block
    } else {
      blocks.push(block); // STREAMINFO, padding, unknown: preserved
    }
  }
  if (!vorbisDone) blocks.push({ type: 4, body: buildVorbis(vendor, kept) });
  if (cover && cover.data.length && !pictureDone) {
    blocks.push({ type: 6, body: buildFlacPicture(cover) });
  }
  const parts: Uint8Array[] = [new TextEncoder().encode("fLaC")];
  blocks.forEach((block, i) => {
    const header = new Uint8Array(4);
    header[0] = (i === blocks.length - 1 ? 0x80 : 0) | block.type;
    header[1] = (block.body.length >> 16) & 0xff;
    header[2] = (block.body.length >> 8) & 0xff;
    header[3] = block.body.length & 0xff;
    parts.push(header, block.body);
  });
  parts.push(bytes.subarray(parsed.audioOffset)); // audio untouched
  return { bytes: concat(parts), backup: bytes.slice() };
}

// ─── M4A: iTunes atoms (moov > udta > meta > ilst) ──────────────────

interface Box { type: string; start: number; size: number; header: number }

function parseBoxes(bytes: Uint8Array, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let o = start;
  while (o + 8 <= end) {
    let size = u32(bytes, o);
    const type = ascii(bytes, o + 4, 4);
    let header = 8;
    if (size === 1) { // 64-bit size (high word assumed 0 for our files)
      size = u32(bytes, o + 12);
      header = 16;
    } else if (size === 0) {
      size = end - o;
    }
    if (size < header || o + size > end) break;
    boxes.push({ type, start: o, size, header });
    o += size;
  }
  return boxes;
}

const box = (type: string, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(8 + body.length);
  out.set(be32bytes(out.length), 0);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i) & 0xff;
  out.set(body, 8);
  return out;
};

// © is 0xA9 in the atom name bytes.
const M4A_ITEMS: Record<string, keyof Id3Tags> = {
  "\xa9nam": "title", "\xa9ART": "artist", "aART": "artist",
  "\xa9alb": "album", "\xa9day": "year", "\xa9gen": "genre",
};
const M4A_ITEM_FOR: Partial<Record<keyof Id3Tags, string>> = {
  title: "\xa9nam", artist: "\xa9ART", album: "\xa9alb",
  year: "\xa9day", genre: "\xa9gen",
};
const M4A_MANAGED = new Set([...Object.keys(M4A_ITEMS), "gnre", "trkn", "covr"]);

function dataAtom(payload: Uint8Array, dataType: number): Uint8Array {
  return box("data", concat([be32bytes(dataType), be32bytes(0), payload]));
}

function readM4a(bytes: Uint8Array): Id3ReadResult {
  const result: Id3ReadResult = { format: "m4a", audioOffset: 0 };
  try {
    const top = parseBoxes(bytes, 0, bytes.length);
    const mdat = top.find((b) => b.type === "mdat");
    if (mdat) result.audioOffset = mdat.start + mdat.header;
    const moov = top.find((b) => b.type === "moov");
    if (!moov) return result;
    const udta = parseBoxes(bytes, moov.start + moov.header, moov.start + moov.size)
      .find((b) => b.type === "udta");
    if (!udta) return result;
    const meta = parseBoxes(bytes, udta.start + udta.header, udta.start + udta.size)
      .find((b) => b.type === "meta");
    if (!meta) return result;
    const ilst = parseBoxes(bytes, meta.start + meta.header + 4, meta.start + meta.size)
      .find((b) => b.type === "ilst");
    if (!ilst) return result;
    for (const item of parseBoxes(bytes, ilst.start + ilst.header, ilst.start + ilst.size)) {
      const data = parseBoxes(bytes, item.start + item.header, item.start + item.size)
        .find((b) => b.type === "data");
      if (!data) continue;
      const payloadStart = data.start + data.header + 8;
      const payload = bytes.subarray(payloadStart, data.start + data.size);
      const dataType = u32(bytes, data.start + data.header);
      const key = M4A_ITEMS[item.type];
      if (key && result[key] === undefined) {
        const value = new TextDecoder().decode(payload).trim();
        if (value) {
          (result as unknown as Record<string, unknown>)[key] =
            key === "year" ? value.slice(0, 4) : value;
        }
      } else if (item.type === "trkn" && payload.length >= 6 && !result.track) {
        const n = (payload[2] << 8) | payload[3];
        const total = (payload[4] << 8) | payload[5];
        if (n) result.track = total ? `${n}/${total}` : `${n}`;
      } else if (item.type === "covr" && !result.cover && payload.length) {
        result.cover = {
          mimeType: dataType === 14 ? "image/png" : "image/jpeg",
          data: payload.slice(),
          pictureType: 3,
        };
      }
    }
  } catch { /* keep partial result */ }
  return result;
}

/** Adjusts stco/co64 chunk offsets inside a rebuilt moov by `delta`. */
function adjustChunkOffsets(moov: Uint8Array, delta: number): Uint8Array {
  if (!delta) return moov;
  const out = moov.slice();
  const walk = (start: number, end: number) => {
    for (const b of parseBoxes(out, start, end)) {
      if (b.type === "stco" || b.type === "co64") {
        const entrySize = b.type === "stco" ? 4 : 8;
        const count = u32(out, b.start + b.header + 4);
        let o = b.start + b.header + 8;
        for (let i = 0; i < count && o + entrySize <= b.start + b.size; i += 1) {
          if (entrySize === 4) {
            out.set(be32bytes((u32(out, o) + delta) >>> 0), o);
          } else {
            const low = u32(out, o + 4) + delta;
            out.set(be32bytes(u32(out, o) + Math.floor(low / 0x100000000)), o);
            out.set(be32bytes(low >>> 0), o + 4);
          }
          o += entrySize;
        }
      } else if (["trak", "mdia", "minf", "stbl", "edts", "dinf"].includes(b.type)) {
        walk(b.start + b.header, b.start + b.size);
      }
    }
  };
  walk(8, out.length);
  return out;
}

function writeM4a(bytes: Uint8Array, tags: Id3Tags): Id3WriteResult {
  const top = parseBoxes(bytes, 0, bytes.length);
  const moovIndex = top.findIndex((b) => b.type === "moov");
  if (moovIndex < 0) throw new Error("invalid M4A file: no moov");
  const moov = top[moovIndex];
  const current = readM4a(bytes);

  // Build the new ilst, preserving unknown items.
  const moovChildren = parseBoxes(bytes, moov.start + moov.header, moov.start + moov.size);
  const udta = moovChildren.find((b) => b.type === "udta");
  const meta = udta
    ? parseBoxes(bytes, udta.start + udta.header, udta.start + udta.size)
        .find((b) => b.type === "meta")
    : undefined;
  const ilst = meta
    ? parseBoxes(bytes, meta.start + meta.header + 4, meta.start + meta.size)
        .find((b) => b.type === "ilst")
    : undefined;
  const keptItems: Uint8Array[] = ilst
    ? parseBoxes(bytes, ilst.start + ilst.header, ilst.start + ilst.size)
        .filter((b) => !M4A_MANAGED.has(b.type))
        .map((b) => bytes.slice(b.start, b.start + b.size))
    : [];
  const enc = new TextEncoder();
  for (const key of Object.keys(M4A_ITEM_FOR) as (keyof Id3Tags)[]) {
    const value = tags[key] === undefined ? current[key] : tags[key];
    if (typeof value === "string" && value.trim()) {
      keptItems.push(box(M4A_ITEM_FOR[key]!, dataAtom(enc.encode(value.trim()), 1)));
    }
  }
  const trackValue = tags.track === undefined ? current.track : tags.track;
  if (typeof trackValue === "string" && trackValue.trim()) {
    const [n, total] = trackValue.split("/").map((v) => parseInt(v, 10) || 0);
    if (n) {
      const payload = new Uint8Array(8);
      payload[2] = (n >> 8) & 0xff; payload[3] = n & 0xff;
      payload[4] = ((total || 0) >> 8) & 0xff; payload[5] = (total || 0) & 0xff;
      keptItems.push(box("trkn", dataAtom(payload, 0)));
    }
  }
  const cover = tags.cover === undefined ? current.cover : tags.cover;
  if (cover && cover.data.length) {
    keptItems.push(box("covr",
      dataAtom(cover.data, cover.mimeType === "image/png" ? 14 : 13)));
  }
  const newIlst = box("ilst", concat(keptItems));

  // Rebuild meta (keeping hdlr and other children), udta and moov.
  const metaChildren: Uint8Array[] = meta
    ? parseBoxes(bytes, meta.start + meta.header + 4, meta.start + meta.size)
        .filter((b) => b.type !== "ilst")
        .map((b) => bytes.slice(b.start, b.start + b.size))
    : [box("hdlr", concat([be32bytes(0), be32bytes(0), enc.encode("mdir"),
        new Uint8Array(12), new Uint8Array([0])]))];
  const newMeta = box("meta", concat([new Uint8Array(4), ...metaChildren, newIlst]));
  const udtaChildren: Uint8Array[] = udta
    ? parseBoxes(bytes, udta.start + udta.header, udta.start + udta.size)
        .filter((b) => b.type !== "meta")
        .map((b) => bytes.slice(b.start, b.start + b.size))
    : [];
  const newUdta = box("udta", concat([...udtaChildren, newMeta]));
  const newMoovChildren = moovChildren
    .filter((b) => b.type !== "udta")
    .map((b) => bytes.slice(b.start, b.start + b.size));
  let newMoov = box("moov", concat([...newMoovChildren, newUdta]));

  // If moov sits before mdat and changed size, chunk offsets move too.
  const mdat = top.find((b) => b.type === "mdat");
  const delta = newMoov.length - moov.size;
  if (mdat && moov.start < mdat.start && delta) {
    newMoov = adjustChunkOffsets(newMoov, delta);
  }
  const parts = top.map((b, i) =>
    i === moovIndex ? newMoov : bytes.slice(b.start, b.start + b.size));
  // Bytes after the last top-level box (rare) are preserved as-is.
  const covered = top.length ? top[top.length - 1].start + top[top.length - 1].size : 0;
  if (covered < bytes.length) parts.push(bytes.subarray(covered));
  return { bytes: concat(parts), backup: bytes.slice() };
}

// ─── Public API (all formats) ────────────────────────────────────────

/** Reads tags from MP3, FLAC or M4A bytes. Never throws. */
export function readTags(bytes: Uint8Array): Id3ReadResult {
  const format = detectFormat(bytes);
  if (format === "flac") return readFlac(bytes);
  if (format === "m4a") return readM4a(bytes);
  return { ...readMp3(bytes), format: format === "mp3" ? "mp3" : format };
}

/**
 * Writes tags into MP3, FLAC or M4A bytes. Fields left undefined keep
 * their current value; empty string (or cover: null) removes the
 * field. Unknown frames/blocks/atoms are preserved and the audio
 * bytes are copied untouched. Returns the new bytes plus the
 * original bytes as `backup`, so callers can undo.
 */
export function writeTags(bytes: Uint8Array, tags: Id3Tags): Id3WriteResult {
  const format = detectFormat(bytes);
  if (format === "flac") return writeFlac(bytes, tags);
  if (format === "m4a") return writeM4a(bytes, tags);
  return writeMp3(bytes, tags);
}

/** Back-compatible alias: now reads MP3, FLAC and M4A too. */
export function readId3(bytes: Uint8Array): Id3ReadResult {
  return readTags(bytes);
}

/** Back-compatible alias: now writes MP3, FLAC and M4A too. */
export function writeId3(bytes: Uint8Array, tags: Id3Tags): Id3WriteResult {
  return writeTags(bytes, tags);
}

export async function readTagsFile(
  uri: string,
  fs: Id3FileAdapter,
): Promise<Id3ReadResult> {
  return readTags(await fs.read(uri));
}

export async function editTagsFile(
  uri: string,
  tags: Id3Tags,
  fs: Id3FileAdapter,
  options?: { backupUri?: string },
): Promise<Id3ReadResult> {
  return editId3File(uri, tags, fs, options);
}
