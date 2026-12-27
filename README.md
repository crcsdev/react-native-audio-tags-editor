# react-native-id3-editor

Biblioteca da **CRCS Std.** (CRCS Studio) · A **CRCS Std.** (CRCS Studio) library.

Ler e gravar metatags em arquivos **MP3** (ID3v2), **FLAC** (Vorbis
comment + bloco de capa) e **M4A** (átomos iTunes): título, artista,
álbum, ano, gênero, faixa e capa. TypeScript puro, zero dependências,
funciona em React Native, Expo, web/PWA e Node. O áudio nunca é
alterado: só a área de metadados é reconstruída, frames/blocos/átomos
desconhecidos são preservados (no M4A os offsets `stco`/`co64` são
ajustados quando o `moov` muda de tamanho) e o resultado traz os bytes
originais como backup para desfazer.

Read and write music tags in **MP3** (ID3v2), **FLAC** (Vorbis comment
+ picture block) and **M4A** (iTunes atoms) files: title, artist,
album, year, genre, track and cover art. Pure TypeScript, zero
dependencies, works in React Native, Expo, web/PWA and Node. Audio is
never touched.

## Install

```sh
npm install react-native-id3-editor
```

## Usage

```ts
import { detectFormat, readTags, writeTags, editTagsFile } from "react-native-id3-editor";

// Bytes (any platform) — format is detected from the magic bytes
detectFormat(bytes); // "mp3" | "flac" | "m4a" | "unknown"
const tags = readTags(bytes);
const { bytes: next, backup } = writeTags(bytes, {
  title: "New title",
  artist: "Artist",
  album: "Album",
  year: "2026",
  genre: "Rock",
  track: "3/12",
  cover: { mimeType: "image/jpeg", data: jpegBytes },
});
// Fields left undefined keep their value; "" or cover: null removes.
// `backup` holds the original bytes, so undoing is just writing it back.

// File (plug in your storage: expo-file-system, react-native-fs, fs...)
await editTagsFile(uri, { title: "New title" }, {
  read: async (u) => new Uint8Array(await new File(u).arrayBuffer()),
  write: async (u, b) => { /* write bytes */ },
}, { backupUri: uri + ".bak" });
```

The original ID3 names keep working and now cover all three formats:
`readId3`, `writeId3`, `readId3File`, `editId3File`.

## API

- `detectFormat(bytes)` → `"mp3" | "flac" | "m4a" | "unknown"`
- `readTags(bytes)` → `{ format, title, artist, album, year, genre, track, cover, version?, audioOffset }`
- `writeTags(bytes, tags)` → `{ bytes, backup }`
- `readTagsFile(uri, fs)` / `editTagsFile(uri, tags, fs, { backupUri })`
  with a two-method adapter `{ read, write }`.

ID3v2.3 and ID3v2.4 are read; writing keeps the file's version
(untagged MP3 files get ID3v2.3). Text is written as UTF-8.

## License

MIT
