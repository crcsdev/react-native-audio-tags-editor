// Public types for react-native-audio-tags-editor.
//
// Every editable field is text (numbers included, e.g. bpm "128",
// rating "5"), because that is how MP3, FLAC and M4A store them and
// how a form edits them. Writing semantics, same in all formats:
//   undefined        -> keep the value already in the file
//   ""               -> remove the field
//   cover: null      -> remove the cover
//   customFields: [] -> remove every custom field

export type AudioFormat = "mp3" | "flac" | "m4a" | "unknown";

/** Cover art. `pictureType` is the ID3 APIC type; 3 = front cover. */
export interface TagCover {
  mimeType: string; // "image/jpeg" | "image/png" | ...
  data: Uint8Array;
  pictureType?: number; // default 3 (front cover)
  description?: string;
}

/** Free-form key/value field, e.g. { key: "MOOD", value: "calm" }. */
export interface CustomTagField {
  key: string;
  value: string;
}

/**
 * All editable music tags (23 fields): 21 text fields, the cover and
 * custom fields. `track`/`disc` are legacy combined aliases
 * ("3/12", "1/2"); the split `trackNumber`/`trackTotal` and
 * `discNumber`/`discTotal` win when both are given.
 */
export interface AudioTags {
  title?: string;
  artist?: string;
  albumArtist?: string;
  composer?: string;
  album?: string;
  year?: string; // "2026"
  genre?: string;
  trackNumber?: string;
  trackTotal?: string;
  /** Legacy alias: "3" or "3/12" (trackNumber/trackTotal). */
  track?: string;
  discNumber?: string;
  discTotal?: string;
  /** Combined alias: "1" or "1/2" (discNumber/discTotal). */
  disc?: string;
  cover?: TagCover | null; // null removes the cover
  lyrics?: string;
  comment?: string;
  bpm?: string; // "128" (M4A stores it as a number: tmpo)
  musicalKey?: string; // "Am", "8A", ...
  publisher?: string;
  copyright?: string;
  isrc?: string;
  barcode?: string;
  language?: string; // "por", "eng", ...
  rating?: string; // "5"
  customFields?: CustomTagField[];
}

/** The 21 text field names of {@link AudioTags}. */
export type TagTextFieldKey =
  | "title" | "artist" | "albumArtist" | "composer" | "album"
  | "year" | "genre" | "trackNumber" | "trackTotal"
  | "discNumber" | "discTotal" | "lyrics" | "comment" | "bpm"
  | "musicalKey" | "publisher" | "copyright" | "isrc" | "barcode"
  | "language" | "rating";

/** Result of reading tags. Absent fields are `undefined`. */
export interface AudioTagsReadResult extends AudioTags {
  /** Detected container format. */
  format: AudioFormat;
  /** ID3v2 major version found in an MP3 (3 or 4), else undefined. */
  version?: number;
  /** Offset where the audio starts (end of the tag/metadata area). */
  audioOffset: number;
  /** Custom fields found in the file; always an array (maybe empty). */
  customFields: CustomTagField[];
}

export interface AudioTagsWriteResult {
  bytes: Uint8Array;
  /** Original bytes, to restore/undo. Always returned. */
  backup: Uint8Array;
}

/**
 * Minimal file adapter, so any storage layer can be plugged in
 * (expo-file-system, react-native-fs, Node fs, IndexedDB...).
 */
export interface AudioFileAdapter {
  read(uri: string): Promise<Uint8Array>;
  write(uri: string, bytes: Uint8Array): Promise<void>;
}

// ─── Back-compatible names from react-native-id3-editor (<= 0.2.0) ──
export type Id3Cover = TagCover;
export type Id3Tags = AudioTags;
export type Id3ReadResult = AudioTagsReadResult;
export type Id3WriteResult = AudioTagsWriteResult;
export type Id3FileAdapter = AudioFileAdapter;
