// Regressao de marca (2026-12-27): o desenvolvedor/marca e a
// CRCS Std. (CRCS Studio); crcs.dev fica apenas como identidade
// pessoal/contato e o username do GitHub (crcsdev) nao muda.
// Rodar: node --test tests/brand.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) =>
  readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const FILES = ['README.md', 'LICENSE', 'package.json'];
// crcs.dev como marca/desenvolvedor (nao como contato pessoal):
const BRAND_AS_PERSON = new RegExp([
  'aplicativos (de )?crcs\\.dev', 'aplicativo crcs\\.dev',
  'aplicaciones (de )?crcs\\.dev', 'applicazioni di crcs\\.dev',
  'app crcs\\.dev', 'crcs\\.dev apps', 'crcs\\.dev app\\b',
  'crcs\\.dev-Apps', 'crcs\\.dev project',
  'content="crcs\\.dev"', '"name": "crcs\\.dev"',
  "name: \"crcs\\.dev\"", "name: 'crcs\\.dev'",
  'Feito por mim, crcs', 'Made by me, crcs',
  'Modified Tags by crcs', 'Copyright \\(c\\) 2026 crcs',
  'publisher crcs\\.dev', 'Organization crcs\\.dev',
  '\\u05d0\\u05e4\\u05dc\\u05d9\\u05e7\\u05e6\\u05d9\\u05d5\\u05ea crcs\\.dev',
  'crcs\\.dev ?\\u30a2\\u30d7\\u30ea',
].join('|'));

test('marca CRCS Std. presente e crcs.dev nao e mais a marca', () => {
  assert.ok(read('package.json').includes('CRCS Std.'), 'CRCS Std. presente');
  for (const file of FILES) {
    assert.ok(!BRAND_AS_PERSON.test(read(file)),
      file + ': crcs.dev ainda como marca');
  }
});

// Regressao de renomeacao (2026-12-27): o pacote virou
// react-native-audio-tags-editor 0.3.0 (todos os campos); o nome
// antigo so aparece como nota de migracao/alias no README.
test('pacote renomeado para react-native-audio-tags-editor 0.3.0', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'react-native-audio-tags-editor');
  assert.equal(pkg.version, '0.3.0');
  assert.ok(pkg.repository.url.includes('crcsdev/react-native-audio-tags-editor'));
  assert.ok(read('README.md').includes('npm install react-native-audio-tags-editor'));
  assert.ok(!read('README.md').includes('npm install react-native-id3-editor'));
});
