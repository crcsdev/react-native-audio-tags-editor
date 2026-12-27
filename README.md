# react-native-id3-editor

Ler e gravar metatags ID3v2 em arquivos MP3: título, artista, álbum,
ano, gênero, faixa e capa. TypeScript puro, zero dependências, funciona
em React Native, Expo, web/PWA e Node. O áudio nunca é alterado: só o
cabeçalho ID3 é reconstruído, frames desconhecidos são preservados e o
resultado traz os bytes originais como backup para desfazer.

Read and write ID3v2 tags in MP3 files: title, artist, album, year,
genre, track and cover art. Pure TypeScript, zero dependencies, works in
React Native, Expo, web/PWA and Node. Audio frames are never touched.

## Install

```sh
npm install react-native-id3-editor
```

## Usage

```ts
import { readId3, writeId3, editId3File } from "react-native-id3-editor";

// Bytes (any platform)
const tags = readId3(mp3Bytes);
const { bytes, backup } = writeId3(mp3Bytes, {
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
await editId3File(uri, { title: "New title" }, {
  read: async (u) => new Uint8Array(await new File(u).arrayBuffer()),
  write: async (u, b) => { /* write bytes */ },
}, { backupUri: uri + ".bak" });
```

## API

- `readId3(bytes)` → `{ title, artist, album, year, genre, track, cover, version, audioOffset }`
- `writeId3(bytes, tags)` → `{ bytes, backup }`
- `readId3File(uri, fs)` / `editId3File(uri, tags, fs, { backupUri })`
  with a two-method adapter `{ read, write }`.

ID3v2.3 and ID3v2.4 are read; writing keeps the file's version
(untagged files get ID3v2.3). Text is written as UTF-8.

## License

MIT
