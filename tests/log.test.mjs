/*
 * Testes de js/log.js: montagem e validação dos eventos, gravação só de inclusão, leitura tolerante a linha
 * ilegível, junção com o registro de um backup e exportação em CSV. Rodar com `node --test`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOG_KEY, makeEvent, normalizeEvent, diffTask, appendEvents, readLog, mergeLog, logToCSV, localDateTime } from '../js/log.js';
import { MemoryStorage } from './helpers.mjs';

const profile = { name: 'Ana Souza', role: 'Balconista', store: 'Centro', shiftStart: '08:00', shiftEnd: '18:00' };
const task = { id: 't1', title: 'Registrar temperatura', date: '2026-11-27', notes: '', moment: 'inicio', category: 'estoque', priority: 'alta', done: true };
/** Evento com id e hora fixos, para comparar com exatidão. */
const ev = (type, id, at, extra = {}) => makeEvent(type, task, profile, { id, now: new Date(at), ...extra });

test('makeEvent: leva data/hora, tipo, tarefa e o perfil do aparelho (só nome, função e unidade)', () => {
  assert.deepEqual(ev('concluir', 'e1', '2026-11-27T11:00:00.000Z'), {
    v: 1, id: 'e1', at: '2026-11-27T11:00:00.000Z', type: 'concluir',
    taskId: 't1', title: 'Registrar temperatura', date: '2026-11-27',
    who: { name: 'Ana Souza', role: 'Balconista', store: 'Centro' },
  });
});

test('makeEvent: evento sem tarefa (importar) e com alterações e observação', () => {
  const general = makeEvent('importar', null, profile, { note: 'Mesclar: 3 tarefa(s)' });
  assert.equal(general.taskId, '');
  assert.equal(general.note, 'Mesclar: 3 tarefa(s)');
  assert.ok(general.id && !Number.isNaN(Date.parse(general.at)));
  const edited = ev('editar', 'e2', '2026-11-27T11:00:00.000Z', { changes: { date: ['2026-11-26', '2026-11-27'] } });
  assert.deepEqual(edited.changes, { date: ['2026-11-26', '2026-11-27'] });
});

test('diffTask: aponta só os campos que mudaram; sem mudança retorna null', () => {
  const after = { ...task, title: 'Registrar temperatura e umidade', priority: 'normal', done: false };
  assert.deepEqual(diffTask(task, after), { title: ['Registrar temperatura', 'Registrar temperatura e umidade'], priority: ['alta', 'normal'] });
  assert.equal(diffTask(task, { ...task, done: false, doneAt: null }), null, 'concluir/desmarcar não é edição');
});

test('appendEvents: só acrescenta; o que já estava gravado continua byte a byte', () => {
  const storage = new MemoryStorage();
  assert.equal(appendEvents(storage, [ev('concluir', 'e1', '2026-11-27T11:00:00.000Z')]), true);
  const first = storage.getItem(LOG_KEY);
  appendEvents(storage, [ev('desmarcar', 'e2', '2026-11-27T11:05:00.000Z'), ev('concluir', 'e3', '2026-11-27T11:06:00.000Z')]);
  const second = storage.getItem(LOG_KEY);
  assert.ok(second.startsWith(first), 'o começo do registro não foi reescrito');
  assert.deepEqual(readLog(storage).events.map((e) => [e.id, e.type]), [['e1', 'concluir'], ['e2', 'desmarcar'], ['e3', 'concluir']]);
});

test('desmarcar não apaga a hora da conclusão: os dois eventos ficam no registro', () => {
  const storage = new MemoryStorage();
  appendEvents(storage, [ev('concluir', 'e1', '2026-11-27T11:00:00.000Z')]);
  appendEvents(storage, [ev('desmarcar', 'e2', '2026-11-27T11:05:00.000Z')]);
  const { events } = readLog(storage);
  assert.equal(events[0].at, '2026-11-27T11:00:00.000Z');
  assert.equal(events[1].type, 'desmarcar');
});

test('appendEvents: lista vazia não grava; falha do navegador retorna false sem perder o que havia', () => {
  const storage = new MemoryStorage();
  assert.equal(appendEvents(storage, []), true);
  assert.equal(storage.getItem(LOG_KEY), null);
  appendEvents(storage, [ev('concluir', 'e1', '2026-11-27T11:00:00.000Z')]);
  const before = storage.getItem(LOG_KEY);
  storage.failOn(() => true);
  assert.equal(appendEvents(storage, [ev('excluir', 'e2', '2026-11-27T12:00:00.000Z')]), false);
  assert.equal(storage.getItem(LOG_KEY), before);
});

test('readLog: linha ilegível é pulada e contada, sem derrubar as outras nem sair do armazenamento', () => {
  const good1 = JSON.stringify(ev('concluir', 'e1', '2026-11-27T11:00:00.000Z'));
  const good2 = JSON.stringify(ev('excluir', 'e2', '2026-11-27T12:00:00.000Z'));
  const raw = `${good1}\n{"id":"quebrad\n${JSON.stringify({ id: 'x', type: 'inventado', at: '2026-11-27T12:00:00.000Z' })}\n${good2}\n`;
  const storage = new MemoryStorage({ [LOG_KEY]: raw });
  const { events, unreadable } = readLog(storage);
  assert.deepEqual(events.map((e) => e.id), ['e1', 'e2']);
  assert.equal(unreadable, 2);
  appendEvents(storage, [ev('concluir', 'e3', '2026-11-27T13:00:00.000Z')]);
  assert.ok(storage.getItem(LOG_KEY).startsWith(raw), 'as linhas ilegíveis continuam guardadas');
});

test('readLog: registro vazio', () => {
  assert.deepEqual(readLog(new MemoryStorage()), { events: [], unreadable: 0 });
});

test('normalizeEvent: recusa o que não é evento e corta textos longos', () => {
  assert.equal(normalizeEvent(null), null);
  assert.equal(normalizeEvent({ id: 'a', type: 'concluir', at: 'ontem' }), null);
  assert.equal(normalizeEvent({ type: 'concluir', at: '2026-11-27T11:00:00.000Z' }), null);
  assert.equal(normalizeEvent({ id: 'a', type: 'apagar-log', at: '2026-11-27T11:00:00.000Z' }), null);
  // Nomes herdados de Object.prototype e listas não são tipos de evento
  for (const type of ['toString', '__proto__', ['concluir']]) {
    assert.equal(normalizeEvent({ id: 'a', type, at: '2026-11-27T11:00:00.000Z' }), null);
  }
  const e = normalizeEvent({ id: 'a', type: 'editar', at: '2026-11-27T11:00:00Z', title: 'x'.repeat(300), changes: { date: ['a', 'b'], invasor: ['1', '2'], title: 'errado' } });
  assert.equal(e.title.length, 120);
  assert.equal(e.at, '2026-11-27T11:00:00.000Z');
  assert.deepEqual(e.changes, { date: ['a', 'b'] });
  assert.deepEqual(e.who, { name: '', role: '', store: '' });
});

test('normalizeEvent funciona em navegador sem Object.hasOwn', () => {
  const original = Object.hasOwn;
  Object.hasOwn = undefined;
  try {
    assert.equal(normalizeEvent(ev('concluir', 'e1', '2026-11-27T11:00:00.000Z'))?.id, 'e1');
  } finally {
    Object.hasOwn = original;
  }
});

test('backup e restauração: o registro exportado volta inteiro num aparelho vazio', () => {
  const origin = new MemoryStorage();
  appendEvents(origin, [ev('concluir', 'e1', '2026-11-27T11:00:00.000Z'), ev('editar', 'e2', '2026-11-27T11:30:00.000Z', { changes: { date: ['2026-11-27', '2026-11-28'] }, note: 'obs' })]);
  // O backup é um JSON: passa por stringify/parse como no arquivo de verdade
  const backupLog = JSON.parse(JSON.stringify(readLog(origin).events));
  const target = new MemoryStorage();
  assert.equal(mergeLog(target, backupLog), 2);
  assert.deepEqual(readLog(target).events, readLog(origin).events);
});

test('mergeLog: soma só os eventos novos, nunca troca os do aparelho, e importar duas vezes não duplica', () => {
  const storage = new MemoryStorage();
  appendEvents(storage, [ev('concluir', 'e1', '2026-11-27T11:00:00.000Z')]);
  const before = storage.getItem(LOG_KEY);
  const incoming = [
    { ...ev('concluir', 'e1', '2026-11-27T11:00:00.000Z'), title: 'título adulterado' },
    ev('desmarcar', 'e2', '2026-11-27T11:05:00.000Z'),
    ev('desmarcar', 'e2', '2026-11-27T11:05:00.000Z'),
    { lixo: true },
  ];
  assert.equal(mergeLog(storage, incoming), 1);
  assert.ok(storage.getItem(LOG_KEY).startsWith(before));
  assert.equal(readLog(storage).events[0].title, 'Registrar temperatura');
  assert.equal(mergeLog(storage, incoming), 0);
  assert.equal(readLog(storage).events.length, 2);
  assert.equal(mergeLog(storage, 'não é lista'), 0);
});

test('mergeLog: evento com campo que não vira texto é ignorado sem derrubar os outros', () => {
  const broken = { id: { toString: null }, type: 'concluir', at: '2026-11-27T11:00:00.000Z' };
  assert.equal(mergeLog(new MemoryStorage(), [broken, ev('concluir', 'e1', '2026-11-27T11:00:00.000Z')]), 1);
});

test('logToCSV: cabeçalho, uma linha por evento em ordem de data, ponto e vírgula e BOM', () => {
  const csv = logToCSV([
    ev('desmarcar', 'e2', '2026-11-27T11:05:00.000Z'),
    ev('concluir', 'e1', '2026-11-27T11:00:00.000Z'),
  ]);
  assert.ok(csv.startsWith('﻿"data_hora";"evento";"tarefa";"dia_da_tarefa";"nome";"funcao";"unidade";"alteracoes";"observacao";"data_hora_utc";"id_tarefa";"id_evento"\r\n'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[1], `"${localDateTime('2026-11-27T11:00:00.000Z')}";"Concluída";"Registrar temperatura";"2026-11-27";"Ana Souza";"Balconista";"Centro";"";"";"2026-11-27T11:00:00.000Z";"t1";"e1"`);
  assert.ok(lines[2].includes('"Desmarcada"'));
});

test('logToCSV: escapa aspas e ponto e vírgula, descreve alterações e neutraliza fórmulas', () => {
  const tricky = { ...task, title: '=SOMA(A1) "teste"; fim' };
  const csv = logToCSV([makeEvent('editar', tricky, profile, { id: 'e1', now: new Date('2026-11-27T11:00:00.000Z'), changes: { date: ['2026-11-26', '2026-11-27'] }, note: 'Mudança de dia desfeita' })]);
  const line = csv.trim().split('\r\n')[1];
  assert.ok(line.includes(`"'=SOMA(A1) ""teste""; fim"`));
  assert.ok(line.includes('"Dia: ""2026-11-26"" → ""2026-11-27"""'));
  assert.ok(line.includes('"Mudança de dia desfeita"'));
});

test('localDateTime: formato AAAA-MM-DD HH:MM:SS', () => {
  assert.match(localDateTime('2026-11-27T11:00:00.000Z'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});
