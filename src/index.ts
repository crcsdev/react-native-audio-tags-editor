// react-native-audio-tags-editor — read and write music tags in
// MP3 (ID3v2), FLAC (Vorbis comment + picture block) and M4A
// (iTunes atoms) bytes. Pure TypeScript, zero dependencies: works
// in React Native, Expo, web/PWA and Node.
//
// All 23 fields are editable in every format: title, artist,
// albumArtist, composer, album, year, genre, trackNumber,
// trackTotal, discNumber, discTotal, cover, lyrics, comment, bpm,
// musicalKey, publisher, copyright, isrc, barcode, language,
// rating and customFields. The audio is never touched: writing
// rebuilds only the tag/metadata area, unknown frames/blocks/atoms
// are preserved, and the result carries the original bytes as
// `backup` so callers can undo.
//
// Layout: types.ts (public types), fields.ts (field list + write
// semantics), bytes.ts (shared helpers) and one codec per format
// (mp3.ts, flac.ts, m4a.ts). This file is the public API surface.
import { detectFormat } from "./bytes";
import { readFlac, writeFlac } from "./flac";
import { readM4a, writeM4a } from "./m4a";
import { readMp3, writeMp3 } from "./mp3";
import type {
  AudioFileAdapter, AudioTags, AudioTagsReadResult, AudioTagsWriteResult,
} from "./types";

export { detectFormat } from "./bytes";
export {
  AUDIO_TAG_FIELDS, TAG_TEXT_FIELDS,
  joinNumberPair, normalizeCustomFields, splitNumberPair,
} from "./fields";
export type {
  AudioFileAdapter, AudioFormat, AudioTags, AudioTagsReadResult,
  AudioTagsWriteResult, CustomTagField, TagCover, TagTextFieldKey,
  // Back-compatible names from react-native-id3-editor (<= 0.2.0).
  Id3Cover, Id3FileAdapter, Id3ReadResult, Id3Tags, Id3WriteResult,
} from "./types";

/**
 * Reads tags from MP3, FLAC or M4A bytes (format detected from the
 * magic bytes). Never throws; untagged or unknown input reads as
 * empty with `customFields: []`.
 */
export function readTags(bytes: Uint8Array): AudioTagsReadResult {
  const format = detectFormat(bytes);
  if (format === "flac") return readFlac(bytes);
  if (format === "m4a") return readM4a(bytes);
  const result = readMp3(bytes);
  result.format = format; // "mp3" or "unknown"
  return result;
}

/**
 * Writes tags into MP3, FLAC or M4A bytes. Fields left undefined
 * keep their current value; "" (or cover: null, customFields: [])
 * removes the field. Unknown frames/blocks/atoms are preserved and
 * the audio bytes are copied untouched. Returns the new bytes plus
 * the original bytes as `backup`, so undoing is writing it back.
 * Bytes with no recognized format are treated as untagged MP3
 * audio and get a fresh ID3v2.3 tag.
 */
export function writeTags(
  bytes: Uint8Array,
  tags: AudioTags,
): AudioTagsWriteResult {
  const format = detectFormat(bytes);
  if (format === "flac") return writeFlac(bytes, tags);
  if (format === "m4a") return writeM4a(bytes, tags);
  return writeMp3(bytes, tags);
}

/** Reads tags from a file through a storage adapter. */
export async function readTagsFile(
  uri: string,
  fs: AudioFileAdapter,
): Promise<AudioTagsReadResult> {
  return readTags(await fs.read(uri));
}

/**
 * Edits a file in place through a storage adapter. When
 * `backupUri` is given, the original bytes are written there
 * first (undo = restoreTagsFile); if writing the edited file
 * fails, the original bytes are restored and the error rethrown.
 * Returns the tags as read back from the written bytes.
 */
export async function editTagsFile(
  uri: string,
  tags: AudioTags,
  fs: AudioFileAdapter,
  options?: { backupUri?: string },
): Promise<AudioTagsReadResult> {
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

/** Restores a file from a backup written by editTagsFile (undo). */
export async function restoreTagsFile(
  uri: string,
  backupUri: string,
  fs: AudioFileAdapter,
): Promise<AudioTagsReadResult> {
  const backup = await fs.read(backupUri);
  await fs.write(uri, backup);
  return readTags(backup);
}

// ─── Back-compatible aliases (react-native-id3-editor <= 0.2.0) ─────
// The old ID3 names keep working and cover MP3, FLAC and M4A.

export function readId3(bytes: Uint8Array): AudioTagsReadResult {
  return readTags(bytes);
}

export function writeId3(
  bytes: Uint8Array,
  tags: AudioTags,
): AudioTagsWriteResult {
  return writeTags(bytes, tags);
}

export async function readId3File(
  uri: string,
  fs: AudioFileAdapter,
): Promise<AudioTagsReadResult> {
  return readTagsFile(uri, fs);
}

export async function editId3File(
  uri: string,
  tags: AudioTags,
  fs: AudioFileAdapter,
  options?: { backupUri?: string },
): Promise<AudioTagsReadResult> {
  return editTagsFile(uri, tags, fs, options);
}
