// Todos os 23 campos nos 3 formatos (MP3 ID3, FLAC Vorbis+picture,
// M4A atomos iTunes), com arquivos sinteticos: gravar, ler de volta,
// audio intacto, desconhecido preservado, remover e backup/undo.
// Rodar: npm test (build + node --test tests/*.test.mjs)
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUDIO_TAG_FIELDS, detectFormat, editTagsFile, readTags,
  restoreTagsFile, writeTags,
} from "../dist/index.js";

const cover = {
  mimeType: "image/png",
  data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
};
const ALL = {
  title: "Música çãõ",
  artist: "Artista",
  albumArtist: "Artista do Álbum",
  composer: "Compositora",
  album: "Álbum",
  year: "2026",
  genre: "Rock",
  trackNumber: "3",
  trackTotal: "12",
  discNumber: "1",
  discTotal: "2",
  cover,
  lyrics: "primeira linha\nsegunda linha",
  comment: "comentário livre",
  bpm: "128",
  musicalKey: "Am",
  publisher: "Editora",
  copyright: "© 2026 Editora",
  isrc: "BRXXX2600001",
  barcode: "7891234567890",
  language: "por",
  rating: "5",
  customFields: [
    { key: "MOOD", value: "calmo" },
    { key: "Catalogo", value: "CAT-42" },
  ],
};
const TEXT_KEYS = Object.keys(ALL).filter(
  (key) => key !== "cover" && key !== "customFields",
);

function assertAllFields(read, format) {
  assert.equal(read.format, format);
  for (const key of TEXT_KEYS) assert.equal(read[key], ALL[key], `${format} ${key}`);
  assert.equal(read.track, "3/12", `${format} track alias`);
  assert.equal(read.disc, "1/2", `${format} disc alias`);
  assert.equal(read.cover.mimeType, "image/png", `${format} cover mime`);
  assert.deepEqual([...read.cover.data], [...cover.data], `${format} cover data`);
  assert.deepEqual(read.customFields, ALL.customFields, `${format} customFields`);
}

// ─── Arquivos sinteticos ────────────────────────────────────────────

function makeMp3() {
  const audio = new Uint8Array(512);
  for (let i = 0; i < audio.length; i += 4) audio.set([0xff, 0xfb, 0x90, 0x00], i);
  // Tag ID3v2.3 com um frame desconhecido PRIV para preservar.
  const privBody = new Uint8Array([9, 9, 9]);
  const frame = new Uint8Array(10 + privBody.length);
  frame.set([0x50, 0x52, 0x49, 0x56, 0, 0, 0, 3, 0, 0], 0); // "PRIV"
  frame.set(privBody, 10);
  const header = new Uint8Array(10);
  header.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, frame.length], 0); // "ID3" v2.3
  return { bytes: cat(header, frame, audio), audio, unknown: frame };
}

function makeFlac() {
  const streaminfo = new Uint8Array(34); streaminfo[0] = 0x10;
  const padding = new Uint8Array(16);
  const audio = new Uint8Array(256).map((_, i) => i % 251);
  const block = (type, body, last) => {
    const h = new Uint8Array(4);
    h[0] = (last ? 0x80 : 0) | type;
    h[1] = body.length >> 16; h[2] = body.length >> 8; h[3] = body.length;
    return [h, body];
  };
  const bytes = cat(
    new TextEncoder().encode("fLaC"),
    ...block(0, streaminfo, false), ...block(1, padding, true), audio,
  );
  return { bytes, audio, unknown: padding };
}

function box(type, body) {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  out.set(body, 8);
  return out;
}
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

function makeM4a() {
  const ftyp = box("ftyp", cat(
    new TextEncoder().encode("M4A "), new Uint8Array(4),
    new TextEncoder().encode("M4A mp42"),
  ));
  const audio = new Uint8Array(300).map((_, i) => (i * 7) % 253);
  const stcoBody = new Uint8Array(12); // version/flags + count=1 + offset
  new DataView(stcoBody.buffer).setUint32(4, 1);
  const trak = box("trak", box("mdia", box("minf", box("stbl", box("stco", stcoBody)))));
  // Item desconhecido (encoder) + freeform de outro fornecedor.
  const unknown = box("\xa9too", box("data", cat(
    new Uint8Array(8), new TextEncoder().encode("encoder-x"),
  )));
  const foreign = box("----", cat(
    box("mean", cat(new Uint8Array(4), new TextEncoder().encode("com.example.other"))),
    box("name", cat(new Uint8Array(4), new TextEncoder().encode("MOOD"))),
    box("data", cat(new Uint8Array(8), new TextEncoder().encode("estrangeiro"))),
  ));
  const ilst = box("ilst", cat(unknown, foreign));
  const meta = box("meta", cat(new Uint8Array(4), box("hdlr", new Uint8Array(24)), ilst));
  const moov = box("moov", cat(box("mvhd", new Uint8Array(32)), trak, box("udta", meta)));
  const bytes = cat(ftyp, moov, box("mdat", audio));
  const mdatPayload = ftyp.length + moov.length + 8;
  const idx = Buffer.from(bytes).indexOf(Buffer.from("stco"));
  new DataView(bytes.buffer, bytes.byteOffset).setUint32(idx + 4 + 8, mdatPayload);
  return { bytes, audio, unknown: new TextEncoder().encode("encoder-x") };
}

function stcoValue(bytes) {
  const idx = Buffer.from(bytes).indexOf(Buffer.from("stco"));
  return new DataView(bytes.buffer, bytes.byteOffset).getUint32(idx + 4 + 8);
}

const FORMATS = [
  ["mp3", makeMp3],
  ["flac", makeFlac],
  ["m4a", makeM4a],
];

// ─── Testes ─────────────────────────────────────────────────────────

test("AUDIO_TAG_FIELDS lista os 23 campos", () => {
  assert.equal(AUDIO_TAG_FIELDS.length, 23);
  for (const key of [...TEXT_KEYS, "cover", "customFields"]) {
    assert.ok(AUDIO_TAG_FIELDS.includes(key), key);
  }
});

for (const [format, make] of FORMATS) {
  test(`${format}: gravar e ler todos os 23 campos`, () => {
    const { bytes } = make();
    assert.equal(detectFormat(bytes), format);
    const { bytes: written, backup } = writeTags(bytes, ALL);
    assert.deepEqual(backup, bytes);
    assertAllFields(readTags(written), format);
  });

  test(`${format}: audio intacto e desconhecido preservado`, () => {
    const { bytes, audio, unknown } = make();
    const { bytes: written } = writeTags(bytes, ALL);
    if (format === "m4a") {
      const offset = stcoValue(written); // stco acompanha o moov
      assert.deepEqual(written.subarray(offset, offset + audio.length), audio);
      assert.ok(Buffer.from(written).includes(Buffer.from("com.example.other")));
    } else {
      assert.deepEqual(written.subarray(readTags(written).audioOffset), audio);
    }
    assert.ok(Buffer.from(written).includes(Buffer.from(unknown)));
    // Editar de novo nao corrompe o audio.
    const again = writeTags(written, { title: "Outro" }).bytes;
    assert.equal(readTags(again).title, "Outro");
    assert.equal(readTags(again).artist, ALL.artist);
    if (format !== "m4a") {
      assert.deepEqual(again.subarray(readTags(again).audioOffset), audio);
    }
  });

  test(`${format}: undefined mantem, ""/null/[] removem, par parcial`, () => {
    const { bytes } = make();
    const written = writeTags(bytes, ALL).bytes;
    // So o total da faixa muda; o numero e o resto ficam.
    const partial = writeTags(written, { trackTotal: "9" }).bytes;
    assert.equal(readTags(partial).trackNumber, "3");
    assert.equal(readTags(partial).trackTotal, "9");
    assert.equal(readTags(partial).lyrics, ALL.lyrics);
    const removed = writeTags(written, {
      artist: "", lyrics: "", rating: "", cover: null, customFields: [],
    }).bytes;
    const read = readTags(removed);
    assert.equal(read.artist, undefined);
    assert.equal(read.lyrics, undefined);
    assert.equal(read.rating, undefined);
    assert.equal(read.cover, undefined);
    assert.deepEqual(read.customFields, []);
    assert.equal(read.title, ALL.title);
    assert.equal(read.albumArtist, ALL.albumArtist);
    // Remover o numero remove o total junto.
    const noTrack = writeTags(written, { trackNumber: "" }).bytes;
    assert.equal(readTags(noTrack).trackNumber, undefined);
    assert.equal(readTags(noTrack).trackTotal, undefined);
    assert.equal(readTags(noTrack).track, undefined);
  });

  test(`${format}: alias legado track/disc e personalizados limpos`, () => {
    const { bytes } = make();
    const written = writeTags(bytes, {
      track: "7/10",
      disc: "2",
      customFields: [
        { key: " MOOD ", value: " calmo " },
        { key: "mood", value: "duplicado" }, // duplicado: vale o primeiro
        { key: "BARCODE", value: "reservado" }, // campo conhecido, nao duplica
        { key: "", value: "sem chave" },
      ],
      barcode: ALL.barcode,
    }).bytes;
    const read = readTags(written);
    assert.equal(read.trackNumber, "7");
    assert.equal(read.trackTotal, "10");
    assert.equal(read.discNumber, "2");
    assert.equal(read.discTotal, undefined);
    assert.equal(read.barcode, ALL.barcode);
    assert.deepEqual(read.customFields, [{ key: "MOOD", value: "calmo" }]);
  });
}

test("editTagsFile + restoreTagsFile desfazem (backup/undo)", async () => {
  for (const [format, make] of FORMATS) {
    const { bytes } = make();
    const name = `musica.${format}`;
    const files = new Map([[name, bytes.slice()]]);
    const fs = {
      read: async (uri) => files.get(uri),
      write: async (uri, data) => files.set(uri, data),
    };
    const edited = await editTagsFile(name, ALL, fs, { backupUri: `${name}.bak` });
    assertAllFields(edited, format);
    assert.deepEqual(files.get(`${name}.bak`), bytes);
    const restored = await restoreTagsFile(name, `${name}.bak`, fs);
    assert.equal(restored.title, undefined);
    assert.deepEqual(files.get(name), bytes);
  }
});

test("mp3 ID3v2.4: mantem a versao e grava ano em TDRC", () => {
  const { audio } = makeMp3();
  const body = cat(new Uint8Array([3]), new TextEncoder().encode("Velho"));
  const frame = new Uint8Array(10 + body.length);
  frame.set([0x54, 0x49, 0x54, 0x32, 0, 0, 0, body.length, 0, 0], 0); // TIT2 syncsafe
  frame.set(body, 10);
  const header = new Uint8Array(10);
  header.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, frame.length], 0); // "ID3" v2.4
  const bytes = cat(header, frame, audio);
  assert.equal(readTags(bytes).title, "Velho");
  const written = writeTags(bytes, { year: "2026", title: "Novo" }).bytes;
  const read = readTags(written);
  assert.equal(read.version, 4);
  assert.equal(read.year, "2026");
  assert.equal(read.title, "Novo");
  assert.ok(Buffer.from(written).includes(Buffer.from("TDRC")));
  assert.ok(!Buffer.from(written).includes(Buffer.from("TYER")));
  assert.deepEqual(written.subarray(read.audioOffset), audio);
});

test("m4a sem udta/meta: cria a arvore de metadados", () => {
  const ftyp = box("ftyp", cat(
    new TextEncoder().encode("M4A "), new Uint8Array(4),
    new TextEncoder().encode("M4A mp42"),
  ));
  const audio = new Uint8Array(64).map((_, i) => i);
  const bytes = cat(ftyp, box("moov", box("mvhd", new Uint8Array(32))), box("mdat", audio));
  const written = writeTags(bytes, ALL).bytes;
  assertAllFields(readTags(written), "m4a");
  assert.ok(Buffer.from(written).includes(Buffer.from(audio)));
});

test("flac: apelidos Vorbis comuns sao lidos", () => {
  const entries = [
    "YEAR=1999", "ALBUM ARTIST=Alguem", "DESCRIPTION=oi",
    "INITIALKEY=8A", "TRACKNUMBER=4/9", "MOOD=calmo",
  ];
  const le32 = (n) => new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]);
  const vendor = new TextEncoder().encode("outro-editor");
  const parts = [le32(vendor.length), vendor, le32(entries.length)];
  for (const entry of entries) {
    const encoded = new TextEncoder().encode(entry);
    parts.push(le32(encoded.length), encoded);
  }
  const vorbis = cat(...parts);
  const streaminfo = new Uint8Array(34);
  const block = (type, body, last) => {
    const h = new Uint8Array(4);
    h[0] = (last ? 0x80 : 0) | type;
    h[1] = body.length >> 16; h[2] = body.length >> 8; h[3] = body.length;
    return [h, body];
  };
  const audio = new Uint8Array(32).map((_, i) => 255 - i);
  const bytes = cat(
    new TextEncoder().encode("fLaC"),
    ...block(0, streaminfo, false), ...block(4, vorbis, true), audio,
  );
  const read = readTags(bytes);
  assert.equal(read.year, "1999");
  assert.equal(read.albumArtist, "Alguem");
  assert.equal(read.comment, "oi");
  assert.equal(read.musicalKey, "8A");
  assert.equal(read.trackNumber, "4");
  assert.equal(read.trackTotal, "9");
  assert.deepEqual(read.customFields, [{ key: "MOOD", value: "calmo" }]);
  // Editar preserva o vendor original e o audio.
  const written = writeTags(bytes, { title: "Novo" }).bytes;
  assert.ok(Buffer.from(written).includes(Buffer.from("outro-editor")));
  assert.equal(readTags(written).albumArtist, "Alguem");
  assert.deepEqual(written.subarray(readTags(written).audioOffset), audio);
});
