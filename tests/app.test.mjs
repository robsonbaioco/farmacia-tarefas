/*
 * Testes de ponta a ponta do app.js com um navegador de mentira (tests/helpers.mjs): o caminho real de
 * abrir o app com dados antigos, ilegíveis ou de versão mais nova, e as ações que alimentam o registro de
 * execução. Cada teste carrega uma cópia nova do app.js. Rodar com `node --test`.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY, CORRUPT_KEY, SCHEMA_VERSION } from '../js/storage.js';
import { LOG_KEY, readLog } from '../js/log.js';
import { MemoryStorage, loadApp } from './helpers.mjs';

// Os avisos (toast) usam setTimeout; sem isso cada teste deixaria um temporizador pendurado
mock.timers.enable({ apis: ['setTimeout'] });

/** Estado salvo pelo app antes desta mudança (versão 1): sem schemaVersion, com tarefa antiga de hora fixa. */
const legacyV1 = () => ({
  profile: { name: 'Ana Souza', role: 'Balconista', store: 'Centro', shiftStart: '08:00', shiftEnd: '18:00' },
  tasks: [
    { id: 't1', title: 'Abrir caixa e conferir troco', notes: '', date: '2026-10-01', time: '08:00', category: 'caixa', priority: 'normal', done: true, doneAt: '2026-10-01T11:02:03.000Z', createdAt: '2026-10-01T10:00:00.000Z' },
    { id: 't2', title: 'Tarefa própria', notes: 'obs', date: '2026-10-02', time: '14:30', category: 'outros', priority: 'alta', done: false, doneAt: null, createdAt: '2026-10-02T10:00:00.000Z' },
    { id: 't3', title: 'Conferir validade', notes: '', date: '2026-10-03', time: '', moment: 'fim', category: 'estoque', priority: 'normal', done: false, doneAt: null, createdAt: '2026-10-03T10:00:00.000Z' },
  ],
  templates: [{ id: 'm1', title: 'Modelo próprio', notes: 'n', moment: 'inicio', category: 'limpeza', priority: 'baixa', routine: true }],
  settings: { theme: 'dark' },
  onboarded: true,
  createdAt: '2026-10-01T09:00:00.000Z',
});
/** Estado salvo lido de volta do armazenamento. */
const saved = (storage) => JSON.parse(storage.getItem(STORAGE_KEY));

test('primeiro acesso: grava o estado inicial já com a versão do formato e mostra o cadastro', async () => {
  const app = await loadApp(new MemoryStorage());
  const state = saved(app.storage);
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.onboarded, false);
  assert.equal(state.templates.length, 16);
  assert.deepEqual(state.backup, { lastAt: null, snoozedAt: null });
  assert.match(app.el('#app').innerHTML, /Bem-vindo/);
  assert.equal(app.persistCalls.length, 0, 'a persistência só é pedida depois do cadastro');
});

test('dados de quem já usa (versão 1) são migrados sem perder nada', async () => {
  const before = legacyV1();
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(before) }));
  const state = saved(app.storage);
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(state.profile, before.profile);
  assert.deepEqual(state.templates, before.templates);
  assert.deepEqual(state.settings, before.settings);
  assert.equal(state.onboarded, true);
  assert.equal(state.createdAt, before.createdAt);
  assert.deepEqual(state.backup, { lastAt: null, snoozedAt: null });
  // t1: hora herdada de modelo padrão vira momento do turno (regra que já existia); o resto fica igual
  assert.deepEqual(state.tasks[0], { ...before.tasks[0], time: '', moment: 'inicio' });
  // t2: hora de tarefa própria é mantida
  assert.deepEqual(state.tasks[1], { ...before.tasks[1], moment: '' });
  assert.deepEqual(state.tasks[2], before.tasks[2]);
  assert.equal(app.storage.getItem(CORRUPT_KEY), null);
  assert.equal(app.persistCalls.length, 1, 'quem já tem perfil pede armazenamento persistente');
});

test('abrir de novo com os dados já migrados não muda nada (migração idempotente)', async () => {
  const storage = new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(legacyV1()) });
  await loadApp(storage);
  const first = storage.getItem(STORAGE_KEY);
  await loadApp(storage);
  assert.equal(storage.getItem(STORAGE_KEY), first);
});

test('JSON corrompido: o texto bruto vai para :corrupt antes de o app recomeçar, e a tela avisa', async () => {
  const raw = JSON.stringify(legacyV1()).slice(0, 300);
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: raw }));
  assert.equal(app.storage.getItem(CORRUPT_KEY), raw);
  assert.equal(saved(app.storage).onboarded, false, 'o app recomeçou do estado inicial');
  assert.match(app.el('#app').innerHTML, /ilegíveis/);
  assert.match(app.el('#app').innerHTML, /data-act="download-corrupt"/);
});

test('JSON corrompido sem espaço para a cópia: nada é sobrescrito e o app fica só de leitura', async () => {
  const raw = '{"profile":{"name":"Ana"},"tasks":[';
  const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
  storage.failOn(() => true);
  const app = await loadApp(storage);
  assert.equal(storage.getItem(STORAGE_KEY), raw);
  assert.match(app.el('#app').innerHTML, /Dados salvos ilegíveis/);
});

test('dados de versão mais nova: o app não grava nada e pede para atualizar', async () => {
  const raw = JSON.stringify({ ...legacyV1(), schemaVersion: SCHEMA_VERSION + 1, campoDoFuturo: { a: 1 } });
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: raw }));
  assert.match(app.el('#app').innerHTML, /Atualize o app/);
  assert.equal(app.el('.tabs').hidden, true);
  await app.click('toggle', 't2');
  assert.equal(app.storage.getItem(STORAGE_KEY), raw, 'continua byte a byte igual');
  assert.equal(app.storage.length, 1, 'nem cópia :corrupt nem registro foram criados');
});

test('concluir e desmarcar: a tarefa guarda a situação atual e o registro guarda os dois horários', async () => {
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(legacyV1()) }));
  await app.click('toggle', 't2');
  assert.equal(saved(app.storage).tasks[1].done, true);
  const afterFirst = app.storage.getItem(LOG_KEY);
  await app.click('toggle', 't2');
  const task = saved(app.storage).tasks[1];
  assert.equal(task.done, false);
  assert.equal(task.doneAt, null);

  const { events } = readLog(app.storage);
  assert.deepEqual(events.map((e) => [e.type, e.taskId, e.title]), [['concluir', 't2', 'Tarefa própria'], ['desmarcar', 't2', 'Tarefa própria']]);
  assert.deepEqual(events[0].who, { name: 'Ana Souza', role: 'Balconista', store: 'Centro' });
  assert.ok(!Number.isNaN(Date.parse(events[0].at)));
  assert.ok(app.storage.getItem(LOG_KEY).startsWith(afterFirst), 'o evento de conclusão não foi reescrito');
});

test('editar pelo diálogo registra só o que mudou; salvar sem mudar nada não registra', async () => {
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(legacyV1()) }));
  /** Envia o formulário de tarefa com os valores dados. */
  const submit = (values) => app.el('#taskForm').dispatch('submit', {
    preventDefault() {},
    target: { ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v }])), saveAsTemplate: { checked: false } },
  });
  const same = { title: 'Conferir validade', notes: '', date: '2026-10-03', moment: 'fim', category: 'estoque', priority: 'normal' };

  await app.click('edit', 't3');
  await submit(same);
  assert.equal(readLog(app.storage).events.length, 0);

  await app.click('edit', 't3');
  await submit({ ...same, title: 'Conferir validade dos termolábeis', date: '2026-10-04' });
  const { events } = readLog(app.storage);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'editar');
  assert.deepEqual(events[0].changes, { title: ['Conferir validade', 'Conferir validade dos termolábeis'], date: ['2026-10-03', '2026-10-04'] });
  assert.equal(saved(app.storage).tasks[2].title, 'Conferir validade dos termolábeis');
});

test('excluir registra a tarefa excluída', async () => {
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(legacyV1()) }));
  await app.click('edit', 't1');
  await app.el('#deleteTaskBtn').dispatch('click', {});
  assert.deepEqual(saved(app.storage).tasks.map((t) => t.id), ['t2', 't3']);
  const { events } = readLog(app.storage);
  assert.deepEqual(events.map((e) => [e.type, e.taskId, e.title, e.date]), [['excluir', 't1', 'Abrir caixa e conferir troco', '2026-10-01']]);
});

test('"Agora não" no lembrete de backup grava a data do adiamento', async () => {
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(legacyV1()) }));
  assert.match(app.el('#app').innerHTML, /Você ainda não fez backup/);
  await app.click('snooze-backup');
  assert.ok(!Number.isNaN(Date.parse(saved(app.storage).backup.snoozedAt)));
  assert.doesNotMatch(app.el('#app').innerHTML, /data-act="snooze-backup"/);
});
