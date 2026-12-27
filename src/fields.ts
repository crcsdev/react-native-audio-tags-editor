// Field list and write-semantics resolution shared by all formats.
//
// Each codec reads the current tags, calls resolveTags() with the
// caller's partial input, then writes exactly the resolved values:
// a field the caller left undefined keeps its current value, "" (or
// cover: null, customFields: []) removes it. Codecs only know how
// their container stores each field; the semantics live here once.
import type {
  AudioTags,
  AudioTagsReadResult,
  CustomTagField,
  TagCover,
  TagTextFieldKey,
} from "./types";

/** The 21 text fields, in a stable order for writing. */
export const TAG_TEXT_FIELDS: readonly TagTextFieldKey[] = [
  "title", "artist", "albumArtist", "composer", "album", "year",
  "genre", "trackNumber", "trackTotal", "discNumber", "discTotal",
  "lyrics", "comment", "bpm", "musicalKey", "publisher", "copyright",
  "isrc", "barcode", "language", "rating",
];

/** All 23 editable fields: text fields, cover and custom fields. */
export const AUDIO_TAG_FIELDS: readonly (TagTextFieldKey | "cover" | "customFields")[] = [
  ...TAG_TEXT_FIELDS, "cover", "customFields",
];

/** "2/9" -> { number: "2", total: "9" }; "2" -> total "". */
export function splitNumberPair(value: string | undefined): {
  number: string;
  total: string;
} {
  const [number = "", total = ""] = (value ?? "").split("/");
  return { number: number.trim(), total: total.trim() };
}

/** { number: "2", total: "9" } -> "2/9"; no total -> "2"; no number -> "". */
export function joinNumberPair(
  number: string | undefined,
  total: string | undefined,
): string {
  const n = (number ?? "").trim();
  const t = (total ?? "").trim();
  if (!n) return "";
  return t ? `${n}/${t}` : n;
}

/**
 * Cleans custom fields for writing: trims key/value, drops empty
 * keys, strips "=" from keys (Vorbis comment separator) and keeps
 * only the first of each key, compared case-insensitively.
 */
export function normalizeCustomFields(
  fields: CustomTagField[] | undefined,
): CustomTagField[] {
  const seen = new Set<string>();
  const clean: CustomTagField[] = [];
  for (const field of fields ?? []) {
    const key = field.key.trim().replace(/=/g, "");
    const value = field.value.trim();
    if (!key || seen.has(key.toUpperCase())) continue;
    seen.add(key.toUpperCase());
    clean.push({ key, value });
  }
  return clean;
}

/** Fully resolved values a codec writes: text always present. */
export interface ResolvedTags {
  values: Record<TagTextFieldKey, string>;
  cover: TagCover | null;
  customFields: CustomTagField[];
}

/**
 * Applies the write semantics: `undefined` keeps the current value,
 * "" removes, the legacy `track`/`disc` combined aliases feed the
 * split number/total fields (explicit split fields win), and a
 * total without its number is dropped.
 */
export function resolveTags(
  current: AudioTagsReadResult,
  input: AudioTags,
): ResolvedTags {
  const values = {} as Record<TagTextFieldKey, string>;
  for (const key of TAG_TEXT_FIELDS) {
    values[key] = (input[key] === undefined ? current[key] ?? "" : input[key]).trim();
  }
  const applyPair = (
    combined: string | undefined,
    numberKey: TagTextFieldKey,
    totalKey: TagTextFieldKey,
  ) => {
    if (combined !== undefined) {
      const pair = splitNumberPair(combined);
      if (input[numberKey] === undefined) values[numberKey] = pair.number;
      if (input[totalKey] === undefined) values[totalKey] = pair.total;
    }
    if (!values[numberKey]) values[totalKey] = "";
  };
  applyPair(input.track, "trackNumber", "trackTotal");
  applyPair(input.disc, "discNumber", "discTotal");
  return {
    values,
    cover: input.cover === undefined ? current.cover ?? null : input.cover,
    customFields: normalizeCustomFields(
      input.customFields === undefined ? current.customFields : input.customFields,
    ),
  };
}

/**
 * Sets the legacy combined `track`/`disc` aliases on a read result
 * from the split fields, so old code reading `tags.track` keeps
 * working. Returns the same object for chaining.
 */
export function withCombinedAliases(
  result: AudioTagsReadResult,
): AudioTagsReadResult {
  const track = joinNumberPair(result.trackNumber, result.trackTotal);
  if (track) result.track = track;
  const disc = joinNumberPair(result.discNumber, result.discTotal);
  if (disc) result.disc = disc;
  return result;
}
