# react-native-audio-tags-editor

Biblioteca da **CRCS Std.** (CRCS Studio) · A **CRCS Std.** (CRCS Studio) library.

Ler e gravar **todas** as metatags de música em arquivos **MP3**
(ID3v2), **FLAC** (Vorbis comment + bloco de capa) e **M4A** (átomos
iTunes): título, artista, artista do álbum, compositor, álbum, ano,
gênero, faixa/total, disco/total, capa, letra, comentário, BPM, tom
musical, editora, copyright, ISRC, código de barras, idioma,
avaliação e campos personalizados. TypeScript puro, zero
dependências, funciona em React Native, Expo, web/PWA e Node.

Read and write **all** music tags in **MP3** (ID3v2), **FLAC**
(Vorbis comment + picture block) and **M4A** (iTunes atoms) files:
title, artist, album artist, composer, album, year, genre,
track/total, disc/total, cover, lyrics, comment, BPM, musical key,
publisher, copyright, ISRC, barcode, language, rating and custom
fields. Pure TypeScript, zero dependencies, works in React Native,
Expo, web/PWA and Node.

O áudio nunca é alterado: só a área de metadados é reconstruída,
frames/blocos/átomos desconhecidos são preservados (no M4A os
offsets `stco`/`co64` são ajustados quando o `moov` muda de tamanho)
e o resultado traz os bytes originais como `backup`, para desfazer.
Audio is never touched: only the metadata area is rebuilt, unknown
frames/blocks/atoms are preserved, and every write returns the
original bytes as `backup` for undo.

> Renomeado de `react-native-id3-editor` (até a 0.2.0, só campos
> básicos) para `react-native-audio-tags-editor` na 0.3.0. Os nomes
> antigos da API (`readId3`, `writeId3`, `track: "3/12"`, tipos
> `Id3Tags`/`Id3Cover`) continuam funcionando.
> Renamed from `react-native-id3-editor` (up to 0.2.0) in 0.3.0;
> the old API names keep working as aliases.

[Página do projeto](https://crcsdev.github.io/react-native-audio-tags-editor/) · [Project page](https://crcsdev.github.io/react-native-audio-tags-editor/en.html) · [npm](https://www.npmjs.com/package/react-native-audio-tags-editor)

## Install

```sh
npm install react-native-audio-tags-editor
```

## Usage

```ts
import {
  detectFormat, readTags, writeTags, editTagsFile, restoreTagsFile,
} from "react-native-audio-tags-editor";

// Bytes (any platform) — format is detected from the magic bytes
detectFormat(bytes); // "mp3" | "flac" | "m4a" | "unknown"
const tags = readTags(bytes);
const { bytes: next, backup } = writeTags(bytes, {
  title: "New title",
  artist: "Artist",
  albumArtist: "Album artist",
  composer: "Composer",
  album: "Album",
  year: "2026",
  genre: "Rock",
  trackNumber: "3",
  trackTotal: "12",
  discNumber: "1",
  discTotal: "2",
  cover: { mimeType: "image/jpeg", data: jpegBytes },
  lyrics: "First line\nSecond line",
  comment: "A comment",
  bpm: "128",
  musicalKey: "Am",
  publisher: "Publisher",
  copyright: "© 2026 Publisher",
  isrc: "BRXXX2600001",
  barcode: "7891234567890",
  language: "por",
  rating: "5",
  customFields: [{ key: "MOOD", value: "calm" }],
});
// Fields left undefined keep their value; "" removes a field,
// cover: null removes the cover, customFields: [] removes every
// custom field. `backup` holds the original bytes: undoing is
// writing it back.

// File (plug in your storage: expo-file-system, react-native-fs, fs...)
const fs = {
  read: async (uri) => new Uint8Array(await new File(uri).arrayBuffer()),
  write: async (uri, bytes) => { /* write bytes */ },
};
await editTagsFile(uri, { title: "New title" }, fs, { backupUri: uri + ".bak" });
await restoreTagsFile(uri, uri + ".bak", fs); // undo
```

Todos os campos são texto (números inclusive, ex.: `bpm: "128"`),
porque é assim que os formatos guardam e que um formulário edita.
All fields are text (numbers included), matching how the formats
store them.

## Fields / Campos

| Field | MP3 (ID3v2) | FLAC (Vorbis) | M4A (iTunes) |
|---|---|---|---|
| `title` | TIT2 | TITLE | ©nam |
| `artist` | TPE1 | ARTIST | ©ART |
| `albumArtist` | TPE2 | ALBUMARTIST | aART |
| `composer` | TCOM | COMPOSER | ©wrt |
| `album` | TALB | ALBUM | ©alb |
| `year` | TYER (v2.3) / TDRC (v2.4) | DATE | ©day |
| `genre` | TCON | GENRE | ©gen |
| `trackNumber` / `trackTotal` | TRCK `n/total` | TRACKNUMBER / TRACKTOTAL | trkn |
| `discNumber` / `discTotal` | TPOS `n/total` | DISCNUMBER / DISCTOTAL | disk |
| `cover` | APIC | picture block | covr |
| `lyrics` | USLT | LYRICS | ©lyr |
| `comment` | COMM | COMMENT | ©cmt |
| `bpm` | TBPM | BPM | tmpo (number) |
| `musicalKey` | TKEY | KEY | freeform `MUSICAL_KEY` |
| `publisher` | TPUB | PUBLISHER | ©pub |
| `copyright` | TCOP | COPYRIGHT | cprt |
| `isrc` | TSRC | ISRC | freeform `ISRC` |
| `barcode` | TXXX:BARCODE | BARCODE | freeform `BARCODE` |
| `language` | TLAN | LANGUAGE | freeform `LANGUAGE` |
| `rating` | TXXX:RATING | RATING | freeform `RATING` |
| `customFields` | TXXX:`<key>` | `<KEY>=value` | freeform `<key>` |

Freeform = `----:com.apple.iTunes:<NAME>`. Na leitura, apelidos
comuns também são aceitos no FLAC (`YEAR`, `ALBUM ARTIST`,
`TOTALTRACKS`, `TOTALDISCS`, `DESCRIPTION`, `INITIALKEY`) e
`TRACKNUMBER`/`DISCNUMBER` no formato `n/total`. Campos
personalizados com chave de um campo conhecido (ex.: `BARCODE`)
não são duplicados. Common FLAC aliases are also read, and custom
fields never duplicate a known field's key.

## API

- `detectFormat(bytes)` → `"mp3" | "flac" | "m4a" | "unknown"`
- `readTags(bytes)` → `AudioTagsReadResult`: all fields above plus
  `format`, `audioOffset`, `customFields` (always an array),
  `version` (MP3 ID3v2 major), and the legacy combined `track` /
  `disc` strings. Never throws.
- `writeTags(bytes, tags: AudioTags)` → `{ bytes, backup }`
- `readTagsFile(uri, fs)` / `editTagsFile(uri, tags, fs, { backupUri })`
  / `restoreTagsFile(uri, backupUri, fs)` with a two-method adapter
  `{ read, write }` (`AudioFileAdapter`). `editTagsFile` writes the
  backup first and restores the original if the edit write fails.
- `AUDIO_TAG_FIELDS` / `TAG_TEXT_FIELDS`: the 23 / 21 field names.
- `normalizeCustomFields`, `splitNumberPair`, `joinNumberPair`.
- Types: `AudioTags`, `TagCover`, `CustomTagField`,
  `AudioTagsReadResult`, `AudioTagsWriteResult`, `AudioFormat`,
  `TagTextFieldKey`, `AudioFileAdapter`.
- Aliases from `react-native-id3-editor`: `readId3`, `writeId3`,
  `readId3File`, `editId3File`, types `Id3Tags`, `Id3Cover`,
  `Id3ReadResult`, `Id3WriteResult`, `Id3FileAdapter`, and the
  combined `track: "3/12"` / `disc: "1/2"` input fields (the split
  number/total fields win when both are given).

ID3v2.3 and ID3v2.4 are read; writing keeps the file's version
(untagged MP3 files get ID3v2.3). Text is written as UTF-8. In M4A,
`bpm` is stored as a number (`tmpo`), so a non-numeric BPM is not
written there; every other field is text in all three formats.

## License

MIT
