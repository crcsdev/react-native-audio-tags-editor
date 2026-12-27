// M4A codec: iTunes atoms (moov > udta > meta > ilst).
//
// Field map (© is byte 0xA9 in atom names):
//   title ©nam · artist ©ART · albumArtist aART · composer ©wrt
//   album ©alb · year ©day · genre ©gen · trackNumber/trackTotal trkn
//   discNumber/discTotal disk · cover covr · lyrics ©lyr
//   comment ©cmt · bpm tmpo (number) · publisher ©pub · copyright cprt
//   musicalKey/isrc/barcode/language/rating and custom fields have no
//   standard atom: they go as freeform ----:com.apple.iTunes:<NAME>
//   (MUSICAL_KEY, ISRC, BARCODE, LANGUAGE, RATING, <custom key>).
// Unknown ilst items (and freeform items from other vendors) are
// preserved; when moov sits before mdat and changes size, stco/co64
// chunk offsets are adjusted so the audio stays reachable.
import { ascii, be32bytes, concat, decoder, encoder, u32 } from "./bytes";
import { resolveTags, withCombinedAliases } from "./fields";
import type {
  AudioTags, AudioTagsReadResult, AudioTagsWriteResult,
  CustomTagField, TagTextFieldKey,
} from "./types";

const TEXT_ATOM_FOR: Partial<Record<TagTextFieldKey, string>> = {
  title: "\xa9nam",
  artist: "\xa9ART",
  albumArtist: "aART",
  composer: "\xa9wrt",
  album: "\xa9alb",
  year: "\xa9day",
  genre: "\xa9gen",
  lyrics: "\xa9lyr",
  comment: "\xa9cmt",
  publisher: "\xa9pub",
  copyright: "cprt",
};
const FIELD_FOR_TEXT_ATOM = new Map(
  Object.entries(TEXT_ATOM_FOR).map(([field, atom]) => [atom, field as TagTextFieldKey]),
);
const FREEFORM_NAME_FOR: Partial<Record<TagTextFieldKey, string>> = {
  musicalKey: "MUSICAL_KEY",
  isrc: "ISRC",
  barcode: "BARCODE",
  language: "LANGUAGE",
  rating: "RATING",
};
const FIELD_FOR_FREEFORM_NAME = new Map(
  Object.entries(FREEFORM_NAME_FOR).map(
    ([field, name]) => [name, field as TagTextFieldKey],
  ),
);
const FREEFORM_VENDOR = "com.apple.iTunes";

interface Box { type: string; start: number; size: number; header: number }

function parseBoxes(bytes: Uint8Array, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = u32(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    let header = 8;
    if (size === 1) { // 64-bit size (high word assumed 0 for our files)
      size = u32(bytes, offset + 12);
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    boxes.push({ type, start: offset, size, header });
    offset += size;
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
const dataAtom = (payload: Uint8Array, dataType: number): Uint8Array =>
  box("data", concat([be32bytes(dataType), be32bytes(0), payload]));
const textItem = (type: string, value: string): Uint8Array =>
  box(type, dataAtom(encoder.encode(value), 1)); // data type 1 = UTF-8
const freeformItem = (name: string, value: string): Uint8Array =>
  box("----", concat([
    box("mean", concat([be32bytes(0), encoder.encode(FREEFORM_VENDOR)])),
    box("name", concat([be32bytes(0), encoder.encode(name)])),
    dataAtom(encoder.encode(value), 1),
  ]));
const pairItem = (type: string, number: string, total: string): Uint8Array | null => {
  const n = parseInt(number, 10) || 0;
  if (!n) return null;
  const t = parseInt(total, 10) || 0;
  const payload = new Uint8Array(8);
  payload[2] = (n >> 8) & 0xff; payload[3] = n & 0xff;
  payload[4] = (t >> 8) & 0xff; payload[5] = t & 0xff;
  return box(type, dataAtom(payload, 0));
};

/** Locates moov and, when present, udta/meta/ilst inside it. */
function locate(bytes: Uint8Array): {
  top: Box[]; moov?: Box; udta?: Box; meta?: Box; ilst?: Box;
} {
  const top = parseBoxes(bytes, 0, bytes.length);
  const moov = top.find((b) => b.type === "moov");
  if (!moov) return { top };
  const children = (parent: Box, extra = 0) =>
    parseBoxes(bytes, parent.start + parent.header + extra, parent.start + parent.size);
  const udta = children(moov).find((b) => b.type === "udta");
  const meta = udta ? children(udta).find((b) => b.type === "meta") : undefined;
  // meta is a full box: 4 bytes of version/flags before its children.
  const ilst = meta ? children(meta, 4).find((b) => b.type === "ilst") : undefined;
  return { top, moov, udta, meta, ilst };
}

const childBoxes = (bytes: Uint8Array, parent: Box, extra = 0): Box[] =>
  parseBoxes(bytes, parent.start + parent.header + extra, parent.start + parent.size);

/** data-atom payload and type of an ilst item, when it has one. */
function itemData(
  bytes: Uint8Array,
  item: Box,
): { payload: Uint8Array; dataType: number } | null {
  const data = childBoxes(bytes, item).find((b) => b.type === "data");
  if (!data) return null;
  return {
    payload: bytes.subarray(data.start + data.header + 8, data.start + data.size),
    dataType: u32(bytes, data.start + data.header),
  };
}

/** Freeform vendor/name of a ---- item ("" when absent). */
function freeformParts(
  bytes: Uint8Array,
  item: Box,
): { vendor: string; name: string } {
  const read = (type: string): string => {
    const child = childBoxes(bytes, item).find((b) => b.type === type);
    if (!child) return "";
    return decoder
      .decode(bytes.subarray(child.start + child.header + 4, child.start + child.size))
      .trim();
  };
  return { vendor: read("mean"), name: read("name") };
}

const isManagedItem = (bytes: Uint8Array, item: Box, genreKept: boolean): boolean => {
  if (FIELD_FOR_TEXT_ATOM.has(item.type)) return true;
  if (item.type === "trkn" || item.type === "disk" || item.type === "tmpo") return true;
  // Numeric genre id: dropped when a text genre replaces it, kept
  // untouched when no genre is set (this codec does not decode it).
  if (item.type === "gnre") return !genreKept;
  if (item.type === "----") {
    // Only our vendor's freeform items are rewritten; other
    // vendors' items are unknown metadata and stay byte for byte.
    return freeformParts(bytes, item).vendor === FREEFORM_VENDOR;
  }
  return false;
};

/** Reads M4A tags. Never throws; missing metadata = empty. */
export function readM4a(bytes: Uint8Array): AudioTagsReadResult {
  const result: AudioTagsReadResult = {
    format: "m4a", audioOffset: 0, customFields: [],
  };
  try {
    const { top, ilst } = locate(bytes);
    const mdat = top.find((b) => b.type === "mdat");
    if (mdat) result.audioOffset = mdat.start + mdat.header;
    if (!ilst) return result;
    const customFields: CustomTagField[] = [];
    const setText = (field: TagTextFieldKey, value: string) => {
      if (value && result[field] === undefined) result[field] = value;
    };
    for (const item of childBoxes(bytes, ilst)) {
      const data = itemData(bytes, item);
      if (!data) continue;
      const { payload, dataType } = data;
      const text = decoder.decode(payload).trim();
      const textField = FIELD_FOR_TEXT_ATOM.get(item.type);
      if (textField) {
        setText(textField, textField === "year" ? text.slice(0, 4) : text);
      } else if ((item.type === "trkn" || item.type === "disk") && payload.length >= 6) {
        const number = (payload[2] << 8) | payload[3];
        const total = (payload[4] << 8) | payload[5];
        const [numberKey, totalKey] = item.type === "trkn"
          ? ["trackNumber", "trackTotal"] as const
          : ["discNumber", "discTotal"] as const;
        if (number) setText(numberKey, String(number));
        if (total) setText(totalKey, String(total));
      } else if (item.type === "tmpo" && payload.length >= 2) {
        const bpm = payload.length >= 4
          ? u32(payload, payload.length - 4)
          : (payload[0] << 8) | payload[1];
        if (bpm) setText("bpm", String(bpm));
      } else if (item.type === "covr" && !result.cover && payload.length) {
        result.cover = {
          mimeType: dataType === 14 ? "image/png" : "image/jpeg",
          data: payload.slice(),
          pictureType: 3,
        };
      } else if (item.type === "----") {
        const { vendor, name } = freeformParts(bytes, item);
        if (vendor !== FREEFORM_VENDOR || !name) continue;
        const known = FIELD_FOR_FREEFORM_NAME.get(name.toUpperCase());
        if (known) setText(known, text);
        else customFields.push({ key: name, value: text });
      }
    }
    result.customFields = customFields;
  } catch {
    // Keep whatever was read before the malformed atom.
  }
  return withCombinedAliases(result);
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
        let offset = b.start + b.header + 8;
        for (let i = 0; i < count && offset + entrySize <= b.start + b.size; i += 1) {
          if (entrySize === 4) {
            out.set(be32bytes((u32(out, offset) + delta) >>> 0), offset);
          } else {
            const low = u32(out, offset + 4) + delta;
            out.set(be32bytes(u32(out, offset) + Math.floor(low / 0x100000000)), offset);
            out.set(be32bytes(low >>> 0), offset + 4);
          }
          offset += entrySize;
        }
      } else if (["trak", "mdia", "minf", "stbl", "edts", "dinf"].includes(b.type)) {
        walk(b.start + b.header, b.start + b.size);
      }
    }
  };
  walk(8, out.length);
  return out;
}

/**
 * Writes tags into M4A bytes, creating udta/meta/ilst when absent.
 * Unknown atoms are preserved and chunk offsets follow the moov
 * size change; the mdat audio is copied untouched.
 */
export function writeM4a(bytes: Uint8Array, tags: AudioTags): AudioTagsWriteResult {
  const { top, moov, udta, meta, ilst } = locate(bytes);
  if (!moov) throw new Error("invalid M4A file: no moov");
  const resolved = resolveTags(readM4a(bytes), tags);
  const { values, cover } = resolved;

  const items: Uint8Array[] = [];
  let coverDone = false;
  if (ilst) {
    for (const item of childBoxes(bytes, ilst)) {
      if (item.type === "covr") {
        if (cover && !coverDone) coverDone = true; // replaced below
        else if (cover) items.push(bytes.slice(item.start, item.start + item.size));
        // cover: null drops every covr
      } else if (!isManagedItem(bytes, item, !values.genre)) {
        items.push(bytes.slice(item.start, item.start + item.size));
      }
    }
  }
  for (const [field, atom] of Object.entries(TEXT_ATOM_FOR)) {
    const value = values[field as TagTextFieldKey];
    if (value) items.push(textItem(atom, value));
  }
  const track = pairItem("trkn", values.trackNumber, values.trackTotal);
  if (track) items.push(track);
  const disc = pairItem("disk", values.discNumber, values.discTotal);
  if (disc) items.push(disc);
  const bpm = Math.round(parseFloat(values.bpm));
  if (bpm > 0) {
    const clamped = Math.min(bpm, 0xffff);
    items.push(box("tmpo", dataAtom(
      new Uint8Array([(clamped >> 8) & 0xff, clamped & 0xff]), 21,
    )));
  }
  for (const [field, name] of Object.entries(FREEFORM_NAME_FOR)) {
    const value = values[field as TagTextFieldKey];
    if (value) items.push(freeformItem(name, value));
  }
  const reserved = new Set(Object.values(FREEFORM_NAME_FOR));
  for (const field of resolved.customFields) {
    if (reserved.has(field.key.toUpperCase())) continue;
    items.push(freeformItem(field.key, field.value));
  }
  if (cover && cover.data.length) {
    items.push(box("covr", dataAtom(
      cover.data, cover.mimeType === "image/png" ? 14 : 13,
    )));
  }
  const newIlst = box("ilst", concat(items));

  // Rebuild meta (keeping hdlr and other children), udta and moov.
  const keptChildren = (parent: Box | undefined, dropType: string, extra = 0) =>
    parent
      ? childBoxes(bytes, parent, extra)
          .filter((b) => b.type !== dropType)
          .map((b) => bytes.slice(b.start, b.start + b.size))
      : [];
  const metaChildren = meta
    ? keptChildren(meta, "ilst", 4)
    : [box("hdlr", concat([
        be32bytes(0), be32bytes(0), encoder.encode("mdir"),
        new Uint8Array(12), new Uint8Array([0]),
      ]))];
  const newMeta = box("meta", concat([new Uint8Array(4), ...metaChildren, newIlst]));
  const newUdta = box("udta", concat([...keptChildren(udta, "meta"), newMeta]));
  let newMoov = box("moov", concat([...keptChildren(moov, "udta"), newUdta]));

  // If moov sits before mdat and changed size, chunk offsets move too.
  const mdat = top.find((b) => b.type === "mdat");
  const delta = newMoov.length - moov.size;
  if (mdat && moov.start < mdat.start && delta) {
    newMoov = adjustChunkOffsets(newMoov, delta);
  }
  const parts = top.map((b) =>
    b === moov ? newMoov : bytes.slice(b.start, b.start + b.size));
  // Bytes after the last top-level box (rare) are preserved as-is.
  const covered = top.length ? top[top.length - 1].start + top[top.length - 1].size : 0;
  if (covered < bytes.length) parts.push(bytes.subarray(covered));
  return { bytes: concat(parts), backup: bytes.slice() };
}
