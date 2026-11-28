/*
 * Testes de js/storage.js: versão do formato e migrações, leitura sem perda (dados ilegíveis e de versão
 * mais nova), gravação, pedido de armazenamento persistente e lembrete de backup. Rodar com `node --test`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEY, CORRUPT_KEY, SCHEMA_VERSION, MIGRATIONS, BACKUP_REMINDER_DAYS,
  schemaVersionOf, migrate, keepCorrupt, listCorruptKeys, readState, writeState, requestPersistence, backupReminder,
} from '../js/storage.js';
import { MemoryStorage } from './helpers.mjs';

/** Estado no formato original (versão 1, sem schemaVersion), como o de quem já usa o app. */
const legacyV1 = () => ({
  profile: { name: 'Ana Souza', role: 'Balconista', store: 'Centro', shiftStart: '08:00', shiftEnd: '18:00' },
  tasks: [
    { id: 't1', title: 'Abrir caixa e conferir troco', notes: '', date: '2026-10-01', time: '08:00', category: 'caixa', priority: 'normal', done: true, doneAt: '2026-10-01T11:02:03.000Z', createdAt: '2026-10-01T10:00:00.000Z' },
    { id: 't2', title: 'Tarefa própria', notes: 'obs', date: '2026-10-02', time: '', moment: 'fim', category: 'outros', priority: 'alta', done: false, doneAt: null, createdAt: '2026-10-02T10:00:00.000Z' },
  ],
  templates: [{ id: 'm1', title: 'Modelo', notes: '', moment: '', category: 'outros', priority: 'normal', routine: true }],
  settings: { theme: 'dark' },
  onboarded: true,
  createdAt: '2026-10-01T09:00:00.000Z',
});

test('schemaVersionOf: sem o campo ou com valor inválido é a versão 1', () => {
  assert.equal(schemaVersionOf({}), 1);
  assert.equal(schemaVersionOf({ schemaVersion: 'abc' }), 1);
  assert.equal(schemaVersionOf({ schemaVersion: 0 }), 1);
  assert.equal(schemaVersionOf({ schemaVersion: 2 }), 2);
  assert.equal(schemaVersionOf(null), 1);
});

test('a cadeia de migrações é contínua da versão 1 até a atual', () => {
  let version = 1;
  for (const step of MIGRATIONS) {
    assert.equal(step.from, version, 'cada passo começa onde o anterior terminou');
    assert.equal(step.to, version + 1);
    version = step.to;
  }
  assert.equal(version, SCHEMA_VERSION);
});

test('migração 1 → 2: mantém todos os dados e acrescenta versão e controle de backup', () => {
  const before = legacyV1();
  const snapshot = structuredClone(before);
  const after = migrate(before);
  assert.deepEqual(before, snapshot, 'o objeto original não é alterado');
  assert.equal(after.schemaVersion, 2);
  assert.deepEqual(after.backup, { lastAt: null, snoozedAt: null });
  for (const key of Object.keys(snapshot)) assert.deepEqual(after[key], snapshot[key], `campo ${key} preservado`);
});

test('migrate: dados já na versão atual passam sem mudança', () => {
  const data = { ...legacyV1(), schemaVersion: SCHEMA_VERSION, backup: { lastAt: '2026-11-01T00:00:00.000Z', snoozedAt: null } };
  assert.deepEqual(migrate(data), data);
});

test('migrate: recusa versão maior e cadeia com passo faltando', () => {
  assert.throws(() => migrate({ schemaVersion: SCHEMA_VERSION + 1 }), /entende até/);
  assert.throws(() => migrate({}, [], 2), /Falta a migração/);
});

test('migrate: aplica vários passos em ordem', () => {
  const steps = [
    { from: 1, to: 2, up: (d) => ({ ...d, schemaVersion: 2, a: 1 }) },
    { from: 2, to: 3, up: (d) => ({ ...d, schemaVersion: 3, b: d.a + 1 }) },
  ];
  assert.deepEqual(migrate({ x: 'fica' }, steps, 3), { x: 'fica', schemaVersion: 3, a: 1, b: 2 });
});

test('readState: sem dados é "empty"', () => {
  assert.deepEqual(readState(new MemoryStorage()), { status: 'empty' });
  assert.deepEqual(readState(new MemoryStorage({ [STORAGE_KEY]: '' })), { status: 'empty' });
});

test('readState: armazenamento bloqueado é "empty", sem lançar erro', () => {
  const blocked = { getItem() { throw new Error('SecurityError'); } };
  assert.deepEqual(readState(blocked), { status: 'empty' });
});

test('readState: formato antigo é migrado e a leitura não grava nada', () => {
  const raw = JSON.stringify(legacyV1());
  const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
  const result = readState(storage);
  assert.equal(result.status, 'ok');
  assert.equal(result.migratedFrom, 1);
  assert.equal(result.data.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(result.data.tasks, legacyV1().tasks);
  assert.equal(storage.getItem(STORAGE_KEY), raw, 'o texto salvo continua igual');
  assert.equal(storage.length, 1);
});

test('readState: JSON corrompido vai para a chave :corrupt e o texto original não se perde', () => {
  const raw = '{"profile":{"name":"Ana"},"tasks":[{"id":"t1","tit';
  const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
  const result = readState(storage);
  assert.equal(result.status, 'corrupt');
  assert.equal(result.corruptKey, CORRUPT_KEY);
  assert.equal(storage.getItem(CORRUPT_KEY), raw);
});

test('readState: JSON válido que não é um objeto também é tratado como ilegível', () => {
  for (const raw of ['null', '[1,2]', '"texto"', '42']) {
    const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
    assert.equal(readState(storage).status, 'corrupt', raw);
    assert.equal(storage.getItem(CORRUPT_KEY), raw);
  }
});

test('readState: sem conseguir guardar a cópia, fica só de leitura em vez de recomeçar', () => {
  const raw = '{quebrado';
  const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
  storage.failOn(() => true);
  assert.deepEqual(readState(storage), { status: 'readonly', reason: 'no-copy', raw });
  assert.equal(storage.getItem(STORAGE_KEY), raw);
});

test('readState: versão maior que a do app fica só de leitura e nada é alterado', () => {
  const raw = JSON.stringify({ ...legacyV1(), schemaVersion: SCHEMA_VERSION + 1, campoNovo: 'x' });
  const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
  assert.deepEqual(readState(storage), { status: 'readonly', reason: 'newer', version: SCHEMA_VERSION + 1, raw });
  assert.equal(storage.getItem(STORAGE_KEY), raw);
  assert.equal(storage.length, 1, 'nem cópia :corrupt é criada');
});

test('keepCorrupt: uma segunda corrupção não apaga a cópia da primeira', () => {
  const storage = new MemoryStorage();
  assert.equal(keepCorrupt(storage, 'primeira', 1000), CORRUPT_KEY);
  assert.equal(keepCorrupt(storage, 'primeira', 2000), CORRUPT_KEY, 'mesmo conteúdo não duplica');
  assert.equal(keepCorrupt(storage, 'segunda', 3000), `${CORRUPT_KEY}:3000`);
  assert.equal(storage.getItem(CORRUPT_KEY), 'primeira');
  assert.equal(storage.getItem(`${CORRUPT_KEY}:3000`), 'segunda');
  assert.deepEqual(listCorruptKeys(storage), [CORRUPT_KEY, `${CORRUPT_KEY}:3000`]);
});

test('keepCorrupt: retorna null quando o armazenamento recusa', () => {
  const storage = new MemoryStorage();
  storage.failOn(() => true);
  assert.equal(keepCorrupt(storage, 'x'), null);
});

test('listCorruptKeys: ignora as outras chaves', () => {
  const storage = new MemoryStorage({ [STORAGE_KEY]: '{}', 'farmatarefas:log': '', outra: '1' });
  assert.deepEqual(listCorruptKeys(storage), []);
});

test('writeState: grava com a versão atual e o que foi gravado é lido de volta igual', () => {
  const storage = new MemoryStorage();
  const state = migrate(legacyV1());
  assert.deepEqual(writeState(storage, state), { ok: true });
  const result = readState(storage);
  assert.equal(result.status, 'ok');
  assert.equal(result.migratedFrom, SCHEMA_VERSION);
  assert.deepEqual(result.data, state);
});

test('writeState: recusa sobrescrever dados de versão mais nova (gravados por outra aba)', () => {
  const raw = JSON.stringify({ schemaVersion: SCHEMA_VERSION + 3, tasks: [] });
  const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
  assert.deepEqual(writeState(storage, migrate(legacyV1())), { ok: false, reason: 'newer', version: SCHEMA_VERSION + 3 });
  assert.equal(storage.getItem(STORAGE_KEY), raw);
});

test('writeState: avisa quando o navegador recusa a gravação', () => {
  const storage = new MemoryStorage();
  storage.failOn(() => true);
  assert.deepEqual(writeState(storage, migrate(legacyV1())), { ok: false, reason: 'failed' });
});

test('requestPersistence: pede a persistência e devolve a resposta do navegador', async () => {
  let asked = 0;
  const nav = { storage: { persisted: async () => false, persist: async () => { asked++; return true; } } };
  assert.equal(await requestPersistence(nav), true);
  assert.equal(asked, 1);
});

test('requestPersistence: não pede de novo se já está persistente; sem a função, retorna null', async () => {
  let asked = 0;
  const nav = { storage: { persisted: async () => true, persist: async () => { asked++; return true; } } };
  assert.equal(await requestPersistence(nav), true);
  assert.equal(asked, 0);
  assert.equal(await requestPersistence({}), null);
  assert.equal(await requestPersistence(undefined), null);
  assert.equal(await requestPersistence({ storage: { persist: async () => { throw new Error('x'); } } }), null);
});

test('backupReminder: lembra quando o último backup é antigo', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const base = { lastAt: null, snoozedAt: null, createdAt: '2026-10-01T12:00:00.000Z', hasData: true };
  assert.deepEqual(backupReminder(base, now), { days: 57, never: true });
  assert.deepEqual(backupReminder({ ...base, lastAt: '2026-11-17T12:00:00.000Z' }, now), { days: 10, never: false });
  assert.equal(backupReminder({ ...base, lastAt: '2026-11-25T12:00:00.000Z' }, now), null, 'backup recente');
  assert.equal(backupReminder({ ...base, hasData: false }, now), null, 'sem tarefas não há o que lembrar');
  assert.equal(backupReminder({ ...base, createdAt: '2026-11-26T12:00:00.000Z' }, now), null, 'app recém-instalado');
});

test('backupReminder: "Agora não" adia pelo mesmo prazo e depois volta', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const base = { lastAt: '2026-10-01T12:00:00.000Z', createdAt: '2026-09-01T12:00:00.000Z', hasData: true };
  assert.equal(backupReminder({ ...base, snoozedAt: '2026-11-26T12:00:00.000Z' }, now), null);
  const later = now + BACKUP_REMINDER_DAYS * 864e5;
  assert.equal(backupReminder({ ...base, snoozedAt: '2026-11-26T12:00:00.000Z' }, later)?.never, false);
});
