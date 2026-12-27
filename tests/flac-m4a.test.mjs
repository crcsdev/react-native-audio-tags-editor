import assert from "node:assert/strict";
import { test } from "node:test";
import { detectFormat, readTags, writeTags, editTagsFile } from "../dist/index.js";

const cover = { mimeType: "image/png", data: new Uint8Array([0x89,0x50,0x4e,0x47,9,8,7]) };
const tags = { title:"Música çãõ", artist:"Artista", album:"Álbum", year:"2026", genre:"Rock", track:"3/12", cover };

// FLAC sintetico: fLaC + STREAMINFO (34) + PADDING + audio falso
function makeFlac() {
  const streaminfo = new Uint8Array(34); streaminfo[0]=0x10;
  const padding = new Uint8Array(16);
  const audio = new Uint8Array(256).map((_,i)=>i%251);
  const block=(type,body,last)=>{const h=new Uint8Array(4);h[0]=(last?0x80:0)|type;h[1]=body.length>>16;h[2]=body.length>>8;h[3]=body.length;return [h,body];};
  const parts=[new TextEncoder().encode("fLaC"),...block(0,streaminfo,false),...block(1,padding,true),audio];
  const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let o=0;
  for(const p of parts){out.set(p,o);o+=p.length;}
  return {bytes:out,audio};
}

test("flac: detectar, gravar e ler metatags e capa",()=>{
  const {bytes}=makeFlac();
  assert.equal(detectFormat(bytes),"flac");
  const written=writeTags(bytes,tags).bytes;
  const read=readTags(written);
  assert.equal(read.format,"flac");
  assert.equal(read.title,tags.title);assert.equal(read.artist,tags.artist);
  assert.equal(read.album,tags.album);assert.equal(read.year,"2026");
  assert.equal(read.genre,"Rock");assert.equal(read.track,"3/12");
  assert.equal(read.cover.mimeType,"image/png");
  assert.deepEqual([...read.cover.data],[...cover.data]);
});

test("flac: audio intacto, campo vazio remove, backup desfaz, bloco desconhecido preservado",()=>{
  const {bytes,audio}=makeFlac();
  const written=writeTags(bytes,tags);
  assert.deepEqual(written.bytes.subarray(readTags(written.bytes).audioOffset),audio);
  assert.deepEqual(written.backup,bytes);
  // padding (bloco tipo 1, 16 zeros) continua la
  assert.ok(Buffer.from(written.bytes).includes(Buffer.alloc(16)));
  const edited=writeTags(written.bytes,{artist:"",cover:null,title:"Novo"}).bytes;
  const read=readTags(edited);
  assert.equal(read.title,"Novo");assert.equal(read.artist,undefined);
  assert.equal(read.cover,undefined);assert.equal(read.album,tags.album);
  assert.deepEqual(edited.subarray(read.audioOffset),audio);
});

// M4A sintetico: ftyp + moov(mvhd, trak...stco, udta/meta/ilst com item desconhecido) + mdat
function box(type,body){const out=new Uint8Array(8+body.length);const dv=new DataView(out.buffer);dv.setUint32(0,out.length);for(let i=0;i<4;i++)out[4+i]=type.charCodeAt(i)&0xff;out.set(body,8);return out;}
const cat=(...ps)=>{const out=new Uint8Array(ps.reduce((n,p)=>n+p.length,0));let o=0;for(const p of ps){out.set(p,o);o+=p.length;}return out;};
function makeM4a(){
  const ftyp=box("ftyp",cat(new TextEncoder().encode("M4A "),new Uint8Array(4),new TextEncoder().encode("M4A mp42")));
  const audio=new Uint8Array(300).map((_,i)=>(i*7)%253);
  // stco placeholder, corrigido abaixo com offset real do mdat payload
  const stcoBody=new Uint8Array(12); // version/flags + count=1 + offset
  new DataView(stcoBody.buffer).setUint32(4,1);
  const stbl=box("stbl",box("stco",stcoBody));
  const trak=box("trak",box("mdia",box("minf",stbl)));
  const unknown=box("\xa9too",box("data",cat(new Uint8Array(8),new TextEncoder().encode("encoder-x"))));
  const ilst=box("ilst",unknown);
  const hdlr=box("hdlr",new Uint8Array(24));
  const meta=box("meta",cat(new Uint8Array(4),hdlr,ilst));
  const moov=box("moov",cat(box("mvhd",new Uint8Array(32)),trak,box("udta",meta)));
  const mdat=box("mdat",audio);
  const bytes=cat(ftyp,moov,mdat);
  const mdatPayload=ftyp.length+moov.length+8;
  // escreve o offset no stco
  const idx=Buffer.from(bytes).indexOf(Buffer.from("stco"));
  new DataView(bytes.buffer,bytes.byteOffset).setUint32(idx+4+8,mdatPayload);
  return {bytes,audio,mdatPayload};
}
function stcoValue(bytes){const idx=Buffer.from(bytes).indexOf(Buffer.from("stco"));return new DataView(bytes.buffer,bytes.byteOffset).getUint32(idx+4+8);}

test("m4a: detectar, gravar e ler metatags e capa",()=>{
  const {bytes}=makeM4a();
  assert.equal(detectFormat(bytes),"m4a");
  const written=writeTags(bytes,tags).bytes;
  const read=readTags(written);
  assert.equal(read.format,"m4a");
  assert.equal(read.title,tags.title);assert.equal(read.artist,tags.artist);
  assert.equal(read.album,tags.album);assert.equal(read.year,"2026");
  assert.equal(read.genre,"Rock");assert.equal(read.track,"3/12");
  assert.equal(read.cover.mimeType,"image/png");
  assert.deepEqual([...read.cover.data],[...cover.data]);
});

test("m4a: audio intacto, stco ajustado, item desconhecido preservado, remover e backup",()=>{
  const {bytes,audio}=makeM4a();
  const written=writeTags(bytes,tags);
  assert.deepEqual(written.backup,bytes);
  // mdat payload continua igual e stco aponta para ele
  const off=stcoValue(written.bytes);
  assert.deepEqual(written.bytes.subarray(off,off+audio.length),audio);
  assert.ok(Buffer.from(written.bytes).includes(Buffer.from("encoder-x")));
  const edited=writeTags(written.bytes,{genre:"",cover:null,title:"Novo"}).bytes;
  const read=readTags(edited);
  assert.equal(read.title,"Novo");assert.equal(read.genre,undefined);
  assert.equal(read.cover,undefined);assert.equal(read.artist,tags.artist);
  const off2=stcoValue(edited);
  assert.deepEqual(edited.subarray(off2,off2+audio.length),audio);
});

test("editTagsFile funciona em flac e m4a com backup",async()=>{
  for(const [name,make] of [["a.flac",makeFlac],["a.m4a",makeM4a]]){
    const {bytes}=make();
    const files=new Map([[name,bytes.slice()]]);
    const fs={read:async(u)=>files.get(u),write:async(u,b)=>files.set(u,b)};
    const read=await editTagsFile(name,{title:"Via arquivo"},fs,{backupUri:name+".bak"});
    assert.equal(read.title,"Via arquivo");
    assert.deepEqual(files.get(name+".bak"),bytes);
  }
});
