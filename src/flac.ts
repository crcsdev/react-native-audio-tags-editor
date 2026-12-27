// FLAC codec: Vorbis comment (metadata block 4) + picture (block 6).
//
// Field map (Vorbis keys, written in this order):
//   TITLE ARTIST ALBUMARTIST COMPOSER ALBUM DATE(=year) GENRE
//   TRACKNUMBER TRACKTOTAL DISCNUMBER DISCTOTAL LYRICS COMMENT
//   BPM KEY(=musicalKey) PUBLISHER COPYRIGHT ISRC BARCODE LANGUAGE
//   RATING, cover as picture block, custom fields as KEY=value.
// Reading also accepts the common aliases YEAR, "ALBUM ARTIST",
// TOTALTRACKS, TOTALDISCS, DESCRIPTION(=comment) and INITIALKEY.
// Unknown metadata blocks (STREAMINFO, padding, ...) and Vorbis
// entries without "=" are preserved; audio is copied untouched.
import {
  ascii, be32bytes, concat, decoder, encoder, le32, le32bytes, u32,
} from "./bytes";
import {
  resolveTags, splitNumberPair, withCombinedAliases,
} from "./fields";
import type {
  AudioTags, AudioTagsReadResult, AudioTagsWriteResult,
  CustomTagField, TagCover, TagTextFieldKey,
} from "./types";

const VENDOR = "react-native-audio-tags-editor";

/** Vorbis key written per field, in write order. */
const KEY_FOR: [string, TagTextFieldKey][] = [
  ["TITLE", "title"],
  ["ARTIST", "artist"],
  ["ALBUMARTIST", "albumArtist"],
  ["COMPOSER", "composer"],
  ["ALBUM", "album"],
  ["DATE", "year"],
  ["GENRE", "genre"],
  ["TRACKNUMBER", "trackNumber"],
  ["TRACKTOTAL", "trackTotal"],
  ["DISCNUMBER", "discNumber"],
  ["DISCTOTAL", "discTotal"],
  ["LYRICS", "lyrics"],
  ["COMMENT", "comment"],
  ["BPM", "bpm"],
  ["KEY", "musicalKey"],
  ["PUBLISHER", "publisher"],
  ["COPYRIGHT", "copyright"],
  ["ISRC", "isrc"],
  ["BARCODE", "barcode"],
  ["LANGUAGE", "language"],
  ["RATING", "rating"],
];
/** Vorbis key (upper-case) -> field, including read aliases. */
const FIELD_FOR_KEY: Record<string, TagTextFieldKey> = {
  ...Object.fromEntries(KEY_FOR.map(([key, field]) => [key, field])),
  YEAR: "year",
  "ALBUM ARTIST": "albumArtist",
  TOTALTRACKS: "trackTotal",
  TOTALDISCS: "discTotal",
  DESCRIPTION: "comment",
  INITIALKEY: "musicalKey",
};

interface FlacBlock { type: number; body: Uint8Array }

function parseFlac(
  bytes: Uint8Array,
): { blocks: FlacBlock[]; audioOffset: number } | null {
  if (bytes.length < 4 || ascii(bytes, 0, 4) !== "fLaC") return null;
  const blocks: FlacBlock[] = [];
  let offset = 4;
  while (offset + 4 <= bytes.length) {
    const last = (bytes[offset] & 0x80) !== 0;
    const type = bytes[offset] & 0x7f;
    const length = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (offset + 4 + length > bytes.length) return null;
    blocks.push({ type, body: bytes.slice(offset + 4, offset + 4 + length) });
    offset += 4 + length;
    if (last) break;
  }
  if (!blocks.length || blocks[0].type !== 0) return null;
  return { blocks, audioOffset: offset };
}

function parseVorbis(body: Uint8Array): { vendor: string; entries: string[] } {
  let offset = 0;
  const vendorLength = le32(body, offset); offset += 4;
  const vendor = decoder.decode(body.subarray(offset, offset + vendorLength));
  offset += vendorLength;
  const count = le32(body, offset); offset += 4;
  const entries: string[] = [];
  for (let i = 0; i < count && offset + 4 <= body.length; i += 1) {
    const length = le32(body, offset); offset += 4;
    entries.push(decoder.decode(body.subarray(offset, offset + length)));
    offset += length;
  }
  return { vendor, entries };
}

function buildVorbis(vendor: string, entries: string[]): Uint8Array {
  const vendorBytes = encoder.encode(vendor || VENDOR);
  const parts: Uint8Array[] = [
    le32bytes(vendorBytes.length), vendorBytes, le32bytes(entries.length),
  ];
  for (const entry of entries) {
    const entryBytes = encoder.encode(entry);
    parts.push(le32bytes(entryBytes.length), entryBytes);
  }
  return concat(parts);
}

const entryParts = (entry: string): { key: string; value: string } | null => {
  const equals = entry.indexOf("=");
  if (equals < 1) return null;
  return { key: entry.slice(0, equals), value: entry.slice(equals + 1) };
};

function parsePicture(body: Uint8Array): TagCover | undefined {
  try {
    let offset = 0;
    const pictureType = u32(body, offset); offset += 4;
    const mimeLength = u32(body, offset); offset += 4;
    const mimeType = ascii(body, offset, mimeLength) || "image/jpeg";
    offset += mimeLength;
    const descriptionLength = u32(body, offset); offset += 4;
    const description = decoder.decode(
      body.subarray(offset, offset + descriptionLength),
    );
    offset += descriptionLength + 16; // width, height, depth, colors
    const dataLength = u32(body, offset); offset += 4;
    if (offset + dataLength > body.length) return undefined;
    return {
      mimeType, data: body.slice(offset, offset + dataLength),
      pictureType, description,
    };
  } catch {
    return undefined;
  }
}

function buildPicture(cover: TagCover): Uint8Array {
  const mime = encoder.encode(cover.mimeType || "image/jpeg");
  const description = encoder.encode(cover.description ?? "");
  return concat([
    be32bytes(cover.pictureType ?? 3),
    be32bytes(mime.length), mime,
    be32bytes(description.length), description,
    be32bytes(0), be32bytes(0), be32bytes(0), be32bytes(0),
    be32bytes(cover.data.length), cover.data,
  ]);
}

/** Reads FLAC tags. Never throws; malformed metadata = empty. */
export function readFlac(bytes: Uint8Array): AudioTagsReadResult {
  const result: AudioTagsReadResult = {
    format: "flac", audioOffset: 0, customFields: [],
  };
  const parsed = parseFlac(bytes);
  if (!parsed) return result;
  result.audioOffset = parsed.audioOffset;
  const customFields: CustomTagField[] = [];
  let fallbackCover: TagCover | undefined;
  for (const block of parsed.blocks) {
    if (block.type === 4) {
      for (const entry of parseVorbis(block.body).entries) {
        const parts = entryParts(entry);
        if (!parts) continue;
        const field = FIELD_FOR_KEY[parts.key.toUpperCase()];
        const value = parts.value.trim();
        if (!field) {
          customFields.push({ key: parts.key, value: parts.value });
        } else if (value && result[field] === undefined) {
          if (field === "trackNumber" || field === "discNumber") {
            // Some taggers store "3/12" in TRACKNUMBER/DISCNUMBER.
            const pair = splitNumberPair(value);
            result[field] = pair.number;
            const totalKey = field === "trackNumber" ? "trackTotal" : "discTotal";
            if (pair.total && result[totalKey] === undefined) {
              result[totalKey] = pair.total;
            }
          } else {
            result[field] = field === "year" ? value.slice(0, 4) : value;
          }
        }
      }
    } else if (block.type === 6) {
      const cover = parsePicture(block.body);
      if (cover?.pictureType === 3 && !result.cover) result.cover = cover;
      else if (cover && !fallbackCover) fallbackCover = cover;
    }
  }
  if (!result.cover) result.cover = fallbackCover;
  result.customFields = customFields;
  return withCombinedAliases(result);
}

/**
 * Writes tags into FLAC bytes. Unknown blocks and entries without
 * "=" are preserved; extra picture blocks are kept (cover: null
 * removes every picture). Audio bytes are copied untouched.
 */
export function writeFlac(bytes: Uint8Array, tags: AudioTags): AudioTagsWriteResult {
  const parsed = parseFlac(bytes);
  if (!parsed) throw new Error("invalid FLAC file");
  const resolved = resolveTags(readFlac(bytes), tags);
  const { values, cover } = resolved;
  const oldVorbis = parsed.blocks.find((block) => block.type === 4);
  const { vendor, entries } = oldVorbis
    ? parseVorbis(oldVorbis.body)
    : { vendor: VENDOR, entries: [] as string[] };
  // Keep only entries this codec does not manage (no "=" entries);
  // known fields and custom fields are rewritten from the resolved
  // values, so removing a field really removes it from the file.
  const kept = entries.filter((entry) => !entryParts(entry));
  for (const [key, field] of KEY_FOR) {
    if (values[field]) kept.push(`${key}=${values[field]}`);
  }
  for (const field of resolved.customFields) {
    if (FIELD_FOR_KEY[field.key.toUpperCase()]) continue;
    kept.push(`${field.key}=${field.value}`);
  }
  const blocks: FlacBlock[] = [];
  let vorbisDone = false;
  let pictureDone = false;
  for (const block of parsed.blocks) {
    if (block.type === 4) {
      if (!vorbisDone) {
        blocks.push({ type: 4, body: buildVorbis(vendor, kept) });
        vorbisDone = true;
      }
    } else if (block.type === 6) {
      if (cover && cover.data.length && !pictureDone) {
        blocks.push({ type: 6, body: buildPicture(cover) });
        pictureDone = true;
      } else if (cover) {
        blocks.push(block); // extra pictures (back cover...) stay
      }
      // cover: null drops every picture block
    } else {
      blocks.push(block); // STREAMINFO, padding, unknown: preserved
    }
  }
  if (!vorbisDone) blocks.push({ type: 4, body: buildVorbis(vendor, kept) });
  if (cover && cover.data.length && !pictureDone) {
    blocks.push({ type: 6, body: buildPicture(cover) });
  }
  const parts: Uint8Array[] = [encoder.encode("fLaC")];
  blocks.forEach((block, index) => {
    const header = new Uint8Array(4);
    header[0] = (index === blocks.length - 1 ? 0x80 : 0) | block.type;
    header[1] = (block.body.length >> 16) & 0xff;
    header[2] = (block.body.length >> 8) & 0xff;
    header[3] = block.body.length & 0xff;
    parts.push(header, block.body);
  });
  parts.push(bytes.subarray(parsed.audioOffset)); // audio untouched
  return { bytes: concat(parts), backup: bytes.slice() };
}
