// MP3 codec: ID3v2.3 / ID3v2.4 frames.
//
// Field map (text frames are written as UTF-8):
//   title TIT2 · artist TPE1 · albumArtist TPE2 · composer TCOM
//   album TALB · year TYER (v2.3) / TDRC (v2.4) · genre TCON
//   trackNumber/trackTotal TRCK "n/total" · discNumber/discTotal TPOS
//   lyrics USLT · comment COMM · bpm TBPM · musicalKey TKEY
//   publisher TPUB · copyright TCOP · isrc TSRC · language TLAN
//   barcode TXXX:BARCODE · rating TXXX:RATING
//   cover APIC · custom fields TXXX:<key>
// Unknown frames are preserved byte for byte; the audio after the
// tag is copied untouched. Writing keeps the file's ID3 version
// (untagged MP3 files get ID3v2.3).
import {
  ascii, concat, encoder, syncsafe, syncsafeBytes, u32, be32bytes,
} from "./bytes";
import {
  joinNumberPair, resolveTags, splitNumberPair, withCombinedAliases,
} from "./fields";
import type {
  AudioTags, AudioTagsReadResult, AudioTagsWriteResult,
  CustomTagField, TagCover, TagTextFieldKey,
} from "./types";

/** Plain text frame per field (pairs and described frames are special). */
const TEXT_FRAME_FOR: Partial<Record<TagTextFieldKey, string>> = {
  title: "TIT2",
  artist: "TPE1",
  albumArtist: "TPE2",
  composer: "TCOM",
  album: "TALB",
  genre: "TCON",
  bpm: "TBPM",
  musicalKey: "TKEY",
  publisher: "TPUB",
  copyright: "TCOP",
  isrc: "TSRC",
  language: "TLAN",
};
const FIELD_FOR_TEXT_FRAME = new Map(
  Object.entries(TEXT_FRAME_FOR).map(([field, frame]) => [frame, field as TagTextFieldKey]),
);
/** Fields stored as TXXX with a fixed description. */
const TXXX_DESCRIPTION_FOR: Partial<Record<TagTextFieldKey, string>> = {
  barcode: "BARCODE",
  rating: "RATING",
};
const FIELD_FOR_TXXX_DESCRIPTION = new Map(
  Object.entries(TXXX_DESCRIPTION_FOR).map(
    ([field, description]) => [description, field as TagTextFieldKey],
  ),
);
/** Frames this codec rewrites; everything else is preserved as-is. */
const MANAGED_FRAMES = new Set([
  ...Object.values(TEXT_FRAME_FOR),
  "TYER", "TDRC", "TRCK", "TPOS", "USLT", "COMM", "TXXX",
]);

interface RawFrame { id: string; body: Uint8Array }

function parseHeader(bytes: Uint8Array): { version: number; tagEnd: number } | null {
  if (bytes.length < 10 || ascii(bytes, 0, 3) !== "ID3") return null;
  const version = bytes[3];
  if (version !== 3 && version !== 4) return null;
  const tagEnd = Math.min(bytes.length, 10 + syncsafe(bytes, 6));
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

/**
 * Decodes ID3 text starting at `start`, honoring the encoding byte
 * at body[0] (0 Latin-1, 1/2 UTF-16, 3 UTF-8). Trailing NULs are
 * dropped; inner NULs (multi-value frames) become "; ".
 */
function decodeText(body: Uint8Array, start = 1): string {
  if (body.length <= start) return "";
  const encoding = body[0];
  const label = encoding === 1 || encoding === 2
    ? "utf-16"
    : encoding === 3 ? "utf-8" : "iso-8859-1";
  return new TextDecoder(label)
    .decode(body.subarray(start))
    .replace(/\0+$/, "")
    .split("\0")
    .filter(Boolean)
    .join("; ")
    .trim();
}

/** Splits "description\0value" (TXXX, start 1) and the USLT/COMM
 *  variant with a 3-byte language before the description (start 4). */
function splitDescription(
  body: Uint8Array,
  start: number,
): { description: string; value: string } {
  const wide = body[0] === 1 || body[0] === 2;
  let end = start;
  if (wide) {
    while (end + 1 < body.length && (body[end] !== 0 || body[end + 1] !== 0)) end += 2;
  } else {
    while (end < body.length && body[end] !== 0) end += 1;
  }
  const description = decodeText(body.subarray(0, end), start);
  const valueStart = Math.min(body.length, end + (wide ? 2 : 1));
  return { description, value: decodeText(body, valueStart) };
}

function decodeCover(body: Uint8Array): TagCover | undefined {
  if (body.length < 4) return undefined;
  const encoding = body[0];
  let p = 1;
  while (p < body.length && body[p] !== 0) p += 1;
  const mimeType = ascii(body, 1, p - 1) || "image/jpeg";
  p += 1;
  const pictureType = body[p];
  p += 1;
  let description = "";
  if (encoding === 1 || encoding === 2) {
    const start = p;
    while (p + 1 < body.length && (body[p] !== 0 || body[p + 1] !== 0)) p += 2;
    description = new TextDecoder("utf-16")
      .decode(body.subarray(start, p)).replace(/\0+$/, "");
    p += 2;
  } else {
    const start = p;
    while (p < body.length && body[p] !== 0) p += 1;
    description = new TextDecoder(encoding === 3 ? "utf-8" : "iso-8859-1")
      .decode(body.subarray(start, p));
    p += 1;
  }
  if (p >= body.length) return undefined;
  return { mimeType, data: body.slice(p), pictureType, description };
}

/** APIC picture type without decoding the whole frame. */
function apicPictureType(body: Uint8Array): number {
  let p = 1;
  while (p < body.length && body[p] !== 0) p += 1;
  return body[p + 1] ?? 3;
}

/** Reads the ID3v2 tags of an MP3. Never throws; untagged = empty. */
export function readMp3(bytes: Uint8Array): AudioTagsReadResult {
  const result: AudioTagsReadResult = {
    format: "mp3", audioOffset: 0, customFields: [],
  };
  try {
    const header = parseHeader(bytes);
    if (!header) return result;
    result.version = header.version;
    result.audioOffset = header.tagEnd;
    const customFields: CustomTagField[] = [];
    let fallbackCover: TagCover | undefined;
    const setText = (field: TagTextFieldKey, value: string) => {
      if (value && result[field] === undefined) result[field] = value;
    };
    for (const frame of parseFrames(bytes, header.version, header.tagEnd)) {
      const textField = FIELD_FOR_TEXT_FRAME.get(frame.id);
      if (textField) {
        setText(textField, decodeText(frame.body));
      } else if (frame.id === "TYER" || frame.id === "TDRC") {
        setText("year", decodeText(frame.body));
      } else if (frame.id === "TRCK" || frame.id === "TPOS") {
        const pair = splitNumberPair(decodeText(frame.body));
        const [numberKey, totalKey] = frame.id === "TRCK"
          ? ["trackNumber", "trackTotal"] as const
          : ["discNumber", "discTotal"] as const;
        setText(numberKey, pair.number);
        setText(totalKey, pair.total);
      } else if (frame.id === "USLT" || frame.id === "COMM") {
        setText(
          frame.id === "USLT" ? "lyrics" : "comment",
          splitDescription(frame.body, 4).value,
        );
      } else if (frame.id === "TXXX") {
        const { description, value } = splitDescription(frame.body, 1);
        const known = FIELD_FOR_TXXX_DESCRIPTION.get(description.toUpperCase());
        if (known) setText(known, value);
        else if (description) customFields.push({ key: description, value });
      } else if (frame.id === "APIC") {
        const cover = decodeCover(frame.body);
        if (cover?.pictureType === 3 && !result.cover) result.cover = cover;
        else if (cover && !fallbackCover) fallbackCover = cover;
      }
    }
    if (!result.cover) result.cover = fallbackCover;
    result.customFields = customFields;
  } catch {
    // Keep whatever was read before the malformed frame.
  }
  return withCombinedAliases(result);
}

const textFrame = (id: string, value: string): RawFrame => ({
  id,
  body: concat([new Uint8Array([3]), encoder.encode(value)]), // UTF-8
});
const describedFrame = (id: string, description: string, value: string): RawFrame => ({
  id,
  body: concat([
    new Uint8Array([3]), encoder.encode(description),
    new Uint8Array([0]), encoder.encode(value),
  ]),
});
const languageFrame = (id: string, value: string): RawFrame => ({
  id,
  // UTF-8 + language "und" (undetermined) + empty description.
  body: concat([
    new Uint8Array([3]), encoder.encode("und"),
    new Uint8Array([0]), encoder.encode(value),
  ]),
});

function coverFrame(cover: TagCover): RawFrame {
  const mime = encoder.encode(cover.mimeType || "image/jpeg");
  const description = encoder.encode(cover.description ?? "");
  return {
    id: "APIC",
    body: concat([
      new Uint8Array([3]), mime, new Uint8Array([0, cover.pictureType ?? 3]),
      description, new Uint8Array([0]), cover.data,
    ]),
  };
}

function buildTag(frames: RawFrame[], version: number): Uint8Array {
  const bodySize = frames.reduce((sum, f) => sum + 10 + f.body.length, 0);
  const parts: Uint8Array[] = [
    concat([
      new Uint8Array([0x49, 0x44, 0x33, version, 0, 0]), // "ID3"
      syncsafeBytes(bodySize),
    ]),
  ];
  for (const frame of frames) {
    const header = new Uint8Array(10);
    for (let i = 0; i < 4; i += 1) header[i] = frame.id.charCodeAt(i);
    header.set(
      version >= 4 ? syncsafeBytes(frame.body.length) : be32bytes(frame.body.length),
      4,
    );
    parts.push(header, frame.body);
  }
  return concat(parts);
}

/**
 * Writes tags into MP3 bytes. Unknown frames are preserved; APIC
 * frames of other picture types (e.g. back cover) are kept, and
 * cover: null removes every APIC. Audio bytes are copied untouched.
 */
export function writeMp3(bytes: Uint8Array, tags: AudioTags): AudioTagsWriteResult {
  const header = parseHeader(bytes);
  const version = header?.version ?? 3;
  const audio = header ? bytes.subarray(header.tagEnd) : bytes;
  const resolved = resolveTags(readMp3(bytes), tags);
  const { values, cover } = resolved;
  const coverType = cover?.pictureType ?? 3;
  const kept = header
    ? parseFrames(bytes, header.version, header.tagEnd).filter((frame) => {
        if (MANAGED_FRAMES.has(frame.id)) return false;
        if (frame.id === "APIC") {
          // Keep other picture types; removing the cover removes all.
          return cover !== null && apicPictureType(frame.body) !== coverType;
        }
        return true;
      })
    : [];
  const frames: RawFrame[] = [...kept];
  for (const [field, frameId] of Object.entries(TEXT_FRAME_FOR)) {
    const value = values[field as TagTextFieldKey];
    if (value) frames.push(textFrame(frameId, value));
  }
  if (values.year) {
    frames.push(textFrame(version >= 4 ? "TDRC" : "TYER", values.year));
  }
  const track = joinNumberPair(values.trackNumber, values.trackTotal);
  if (track) frames.push(textFrame("TRCK", track));
  const disc = joinNumberPair(values.discNumber, values.discTotal);
  if (disc) frames.push(textFrame("TPOS", disc));
  if (values.lyrics) frames.push(languageFrame("USLT", values.lyrics));
  if (values.comment) frames.push(languageFrame("COMM", values.comment));
  for (const [field, description] of Object.entries(TXXX_DESCRIPTION_FOR)) {
    const value = values[field as TagTextFieldKey];
    if (value) frames.push(describedFrame("TXXX", description, value));
  }
  const reserved = new Set(Object.values(TXXX_DESCRIPTION_FOR));
  for (const field of resolved.customFields) {
    if (reserved.has(field.key.toUpperCase())) continue;
    frames.push(describedFrame("TXXX", field.key, field.value));
  }
  if (cover && cover.data.length) frames.push(coverFrame(cover));
  return {
    bytes: concat([buildTag(frames, version), audio]),
    backup: bytes.slice(),
  };
}
