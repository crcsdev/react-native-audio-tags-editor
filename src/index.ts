// react-native-id3-editor — read and write ID3v2 tags in MP3 bytes.
// Pure TypeScript, zero dependencies: works in React Native, Expo,
// web/PWA and Node. The audio frames are never touched: writing
// rebuilds only the ID3v2 header at the start of the file and keeps
// every byte after it exactly as it was. Unknown frames are kept.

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

export interface Id3ReadResult extends Id3Tags {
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
export function readId3(bytes: Uint8Array): Id3ReadResult {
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
export function writeId3(bytes: Uint8Array, tags: Id3Tags): Id3WriteResult {
  const header = parseHeader(bytes);
  const version = header?.version ?? 3;
  const audio = header ? bytes.subarray(header.tagEnd) : bytes;
  const kept = header
    ? parseFrames(bytes, header.version, header.tagEnd).filter((f) => !MANAGED.has(f.id))
    : [];
  const current = readId3(bytes);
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
  return readId3(await fs.read(uri));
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
  const { bytes, backup } = writeId3(original, tags);
  if (options?.backupUri) await fs.write(options.backupUri, backup);
  try {
    await fs.write(uri, bytes);
  } catch (error) {
    await fs.write(uri, backup).catch(() => {});
    throw error;
  }
  return readId3(bytes);
}
