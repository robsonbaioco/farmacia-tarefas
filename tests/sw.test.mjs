/*
 * Confere se o cache offline (ASSETS em sw.js) tem todos os arquivos do app: os módulos de js/, o app.js e
 * o que o index.html carrega. Esquecer um deles faria o app não abrir sem internet. Rodar com `node --test`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
/** Lista ASSETS lida do texto do sw.js (ele não é um módulo, então não dá para importar). */
const assets = JSON.parse(read('sw.js').match(/const ASSETS = (\[[^\]]*\])/)[1].replaceAll("'", '"'));

test('sw.js: todos os módulos de js/ estão no cache offline', () => {
  for (const file of readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js'))) {
    assert.ok(assets.includes(`js/${file}`), `js/${file} falta em ASSETS`);
  }
});

test('sw.js: os módulos importados pelo app.js estão no cache offline', () => {
  const imports = [...read('app.js').matchAll(/from '\.\/([^']+)'/g)].map((m) => m[1]);
  assert.ok(imports.length >= 2);
  for (const file of imports) assert.ok(assets.includes(file), `${file} falta em ASSETS`);
});

test('sw.js: os arquivos locais citados no index.html estão no cache offline', () => {
  const refs = [...read('index.html').matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]);
  assert.ok(refs.includes('app.js'));
  for (const file of refs) assert.ok(assets.includes(file), `${file} falta em ASSETS`);
});

test('sw.js: todo arquivo de ASSETS existe', () => {
  for (const file of assets.filter((f) => f !== './')) assert.doesNotThrow(() => readFileSync(new URL(file, root)), `${file} não existe`);
});
