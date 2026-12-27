import assert from "node:assert/strict";
import { test } from "node:test";
import { editId3File, readId3, writeId3 } from "../dist/index.js";

// MP3 sintetico: frames de audio falsos (sync 0xFFFB), sem tag.
const audio = new Uint8Array(512);
for (let i = 0; i < audio.length; i += 4) {
  audio.set([0xff, 0xfb, 0x90, 0x00], i);
}
const cover = {
  mimeType: "image/png",
  data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
};

test("ler arquivo sem tag devolve vazio", () => {
  const tags = readId3(audio);
  assert.equal(tags.title, undefined);
  assert.equal(tags.audioOffset, 0);
});

test("gravar e ler titulo/artista/album/ano/genero/faixa/capa", () => {
  const { bytes } = writeId3(audio, {
    title: "Música çãõ",
    artist: "Artista",
    album: "Álbum",
    year: "2026",
    genre: "Rock",
    track: "3/12",
    cover,
  });
  const tags = readId3(bytes);
  assert.equal(tags.title, "Música çãõ");
  assert.equal(tags.artist, "Artista");
  assert.equal(tags.album, "Álbum");
  assert.equal(tags.year, "2026");
  assert.equal(tags.genre, "Rock");
  assert.equal(tags.track, "3/12");
  assert.equal(tags.cover.mimeType, "image/png");
  assert.deepEqual([...tags.cover.data], [...cover.data]);
});

test("audio intacto apos gravar e editar de novo", () => {
  const first = writeId3(audio, { title: "Um" }).bytes;
  const second = writeId3(first, { title: "Dois", artist: "Alguém" }).bytes;
  assert.deepEqual(second.subarray(readId3(second).audioOffset), audio);
  assert.equal(readId3(second).title, "Dois");
  assert.equal(readId3(second).artist, "Alguém");
});

test("campo vazio remove, undefined mantem, backup desfaz", () => {
  const tagged = writeId3(audio, { title: "X", artist: "Y", cover }).bytes;
  const { bytes, backup } = writeId3(tagged, { artist: "", cover: null });
  const tags = readId3(bytes);
  assert.equal(tags.title, "X");
  assert.equal(tags.artist, undefined);
  assert.equal(tags.cover, undefined);
  assert.deepEqual(backup, tagged);
});

test("frame desconhecido e preservado", () => {
  const tagged = writeId3(audio, { title: "X" }).bytes;
  // Insere frame PRIV manualmente antes do audio.
  const priv = new Uint8Array(10 + 3);
  priv.set([0x50, 0x52, 0x49, 0x56, 0, 0, 0, 3, 0, 0, 9, 9, 9]);
  const offset = readId3(tagged).audioOffset;
  const withPriv = new Uint8Array(tagged.length + priv.length);
  withPriv.set(tagged.subarray(0, offset), 0);
  withPriv.set(priv, offset);
  withPriv.set(tagged.subarray(offset), offset + priv.length);
  // Corrige o tamanho syncsafe do cabecalho.
  const body = offset - 10 + priv.length;
  withPriv[6] = (body >> 21) & 0x7f;
  withPriv[7] = (body >> 14) & 0x7f;
  withPriv[8] = (body >> 7) & 0x7f;
  withPriv[9] = body & 0x7f;
  const edited = writeId3(withPriv, { title: "Z" }).bytes;
  assert.ok(Buffer.from(edited).includes(Buffer.from(priv)));
  assert.equal(readId3(edited).title, "Z");
});

test("editId3File grava backup e restaura em falha", async () => {
  const files = new Map([["a.mp3", audio.slice()]]);
  const fs = {
    read: async (uri) => files.get(uri),
    write: async (uri, bytes) => files.set(uri, bytes),
  };
  const tags = await editId3File("a.mp3", { title: "Novo" }, fs, {
    backupUri: "a.mp3.bak",
  });
  assert.equal(tags.title, "Novo");
  assert.deepEqual(files.get("a.mp3.bak"), audio);

  const failing = {
    read: async () => files.get("a.mp3"),
    write: async () => { throw new Error("disco cheio"); },
  };
  await assert.rejects(editId3File("a.mp3", { title: "Q" }, failing));
});
