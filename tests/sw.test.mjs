/*
 * Confere se o cache offline (ASSETS em sw.js) tem todos os arquivos do app: os módulos de js/, o que o
 * js/main.js importa e o que o index.html carrega. Esquecer um deles faria o app não abrir sem internet.
 * Confere também se o app.js continua servindo ao index.html antigo. Rodar com `node --test`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
/** Lista ASSETS lida do texto do sw.js (ele não é um módulo, então não dá para importar). */
const assets = JSON.parse(read('sw.js').match(/const ASSETS = (\[[^\]]*\])/)[1].replaceAll("'", '"'));

test('sw.js: todos os módulos de js/ estão no cache offline', () => {
  for (const file of readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js'))) {
    assert.ok(assets.includes(`js/${file}`), `js/${file} falta em ASSETS`);
  }
});

test('sw.js: os módulos importados pelo js/main.js estão no cache offline', () => {
  const imports = [...read('js/main.js').matchAll(/from '\.\/([^']+)'/g)].map((m) => `js/${m[1]}`);
  assert.ok(imports.length >= 2);
  for (const file of imports) assert.ok(assets.includes(file), `${file} falta em ASSETS`);
});

test('sw.js: os arquivos locais citados no index.html estão no cache offline', () => {
  const refs = [...read('index.html').matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]);
  assert.ok(refs.includes('js/main.js'));
  for (const file of refs) assert.ok(assets.includes(file), `${file} falta em ASSETS`);
});

test('app.js: continua válido como script clássico e carrega o js/main.js', () => {
  // Um index.html antigo, ainda no cache offline, carrega o app.js sem type="module"; import estático o quebraria
  assert.doesNotThrow(() => new vm.Script(read('app.js')));
  assert.match(read('app.js'), /^import\('\.\/js\/main\.js'\);/m);
});

test('sw.js: todo arquivo de ASSETS existe', () => {
  for (const file of assets.filter((f) => f !== './')) assert.doesNotThrow(() => readFileSync(new URL(file, root)), `${file} não existe`);
});
