/*
 * Testes de ponta a ponta do js/main.js com um navegador de mentira (tests/helpers.mjs): o caminho real de
 * abrir o app com dados antigos, ilegíveis ou de versão mais nova, e as ações que alimentam o registro de
 * execução. Cada teste carrega uma cópia nova do js/main.js. Rodar com `node --test`.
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

/* ---------------- Apoio dos testes abaixo ---------------- */

/** Armazenamento com um estado salvo (por padrão, o da versão 1). */
const storageWith = (state = legacyV1()) => new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(state) });
/** Data de hoje em "AAAA-MM-DD" no fuso local, como o app calcula. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** Espera as promessas pendentes (só o setTimeout é simulado). */
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Responde ao diálogo de confirmação aberto com o valor de um botão. */
const answer = (app, value) => {
  app.el('#confirmDialog').returnValue = value;
  return app.el('#confirmDialog').dispatch('close', {});
};
/** Importa um backup pelo input de arquivo; `mode` ("merge" ou "replace") responde à pergunta, quando ela aparece. */
async function importBackup(app, backup, mode) {
  await app.el('#importFile').dispatch('change', { target: { files: [{ text: async () => JSON.stringify(backup) }], value: '' } });
  await settle();
  if (mode) { await answer(app, mode); await settle(); }
}
/** Texto do aviso do rodapé. */
const toastText = (app) => app.el('#toast').innerHTML;
/** Pares [tipo, id da tarefa] do registro, na ordem em que foram gravados. */
const logged = (storage) => readLog(storage).events.map((e) => [e.type, e.taskId]);

/** Backup da versão 2 com uma tarefa nova (b1) e um evento do registro. */
const backupV2 = () => ({
  format: 'farmatarefas-backup', version: 2, exportedAt: '2026-11-27T12:00:00.000Z', content: 'all',
  profile: { name: 'Bia Lima', role: 'Farmacêutica', store: 'Norte', shiftStart: '', shiftEnd: '' },
  templates: [], settings: { theme: 'light' },
  tasks: [{ id: 'b1', title: 'Do backup', date: '2026-11-27', moment: '', category: 'outros', priority: 'normal', done: true, doneAt: '2026-11-27T11:00:00.000Z', createdAt: '2026-11-27T10:00:00.000Z' }],
  log: [{ v: 1, id: 'ev1', at: '2026-11-27T11:00:00.000Z', type: 'concluir', taskId: 'b1', title: 'Do backup', date: '2026-11-27', who: { name: 'Bia Lima', role: '', store: '' } }],
});

/* ---------------- Dados importados ou salvos com conteúdo hostil ou inválido ---------------- */

test('id com HTML (backup de terceiros) não vira elemento na tela', async () => {
  const id = '"><img src=x onerror=alert(1)>';
  const state = { ...legacyV1(), tasks: [{ id, title: 'x', date: today() }], templates: [{ id, title: 'm', category: 'outros' }] };
  const app = await loadApp(storageWith(state));
  assert.match(app.el('#app').innerHTML, /data-id="&quot;/);
  assert.doesNotMatch(app.el('#app').innerHTML, /<img/);
  await app.click('go-templates');
  assert.match(app.el('#app').innerHTML, /data-tpl="&quot;/);
  assert.doesNotMatch(app.el('#app').innerHTML, /<img/);

  const first = await loadApp(storageWith({ ...state, onboarded: false }));
  assert.match(first.el('#app').innerHTML, /value="&quot;/);
  assert.doesNotMatch(first.el('#app').innerHTML, /<img/);
});

test('data/hora de criação ou conclusão inválida é trocada, e a tela continua desenhando', async () => {
  const task = (id, createdAt, extra = {}) => ({ id, title: id, date: today(), createdAt, ...extra });
  const app = await loadApp(storageWith({ ...legacyV1(), createdAt: 5, tasks: [task('a', 1), task('b', {}), task('c', 'ontem', { done: true, doneAt: 7 })] }));
  assert.match(app.el('#app').innerHTML, /data-id="b"/);
  const state = saved(app.storage);
  for (const value of [state.createdAt, ...state.tasks.map((t) => t.createdAt), state.tasks[2].doneAt]) {
    assert.equal(typeof value, 'string');
    assert.ok(!Number.isNaN(Date.parse(value)), `${value} não é data/hora`);
  }
});

test('itens que não são objetos são descartados sem derrubar os outros', async () => {
  const base = legacyV1();
  const app = await loadApp(storageWith({ ...base, tasks: [null, 5, base.tasks[1]], templates: [null, base.templates[0]] }));
  assert.deepEqual(saved(app.storage).tasks.map((t) => t.id), ['t2']);
  assert.deepEqual(saved(app.storage).templates.map((t) => t.id), ['m1']);
  assert.equal(app.storage.getItem(CORRUPT_KEY), null);
});

test('JSON legível que o saneamento não entende também vai para :corrupt', async () => {
  const raw = JSON.stringify({ ...legacyV1(), tasks: [{ id: 'a', title: { toString: null } }] });
  const app = await loadApp(new MemoryStorage({ [STORAGE_KEY]: raw }));
  assert.equal(app.storage.getItem(CORRUPT_KEY), raw);
  assert.match(app.el('#app').innerHTML, /ilegíveis/);
});

/* ---------------- Ordem entre o estado e o registro ---------------- */

test('estado que não pôde ser gravado não gera evento; o evento sai na gravação seguinte', async () => {
  const app = await loadApp(storageWith());
  app.storage.failOn((k) => k === STORAGE_KEY);
  await app.click('toggle', 't2');
  assert.equal(app.storage.getItem(LOG_KEY), null);
  app.storage.failOn(() => false);
  await app.click('toggle', 't3');
  assert.deepEqual(logged(app.storage), [['concluir', 't2'], ['concluir', 't3']]);
  assert.deepEqual(saved(app.storage).tasks.map((t) => t.done), [true, true, true]);
});

test('mudança não gravada e descartada pela sincronização entre abas não deixa evento', async () => {
  const app = await loadApp(storageWith());
  app.storage.failOn((k) => k === STORAGE_KEY);
  await app.click('toggle', 't2');
  app.storage.failOn(() => false);
  await window.dispatch('storage', { key: STORAGE_KEY });
  await app.click('toggle', 't3');
  assert.deepEqual(logged(app.storage), [['concluir', 't3']]);
  assert.equal(saved(app.storage).tasks[1].done, false);
});

test('outra aba gravou uma versão mais nova: a ação não altera o estado nem o registro', async () => {
  const app = await loadApp(storageWith());
  const newer = JSON.stringify({ ...legacyV1(), schemaVersion: SCHEMA_VERSION + 1 });
  app.storage.setItem(STORAGE_KEY, newer);
  await app.click('toggle', 't2');
  assert.match(app.el('#app').innerHTML, /Atualize o app/);
  await app.click('toggle', 't2');
  assert.equal(app.storage.getItem(STORAGE_KEY), newer);
  assert.equal(app.storage.getItem(LOG_KEY), null);
});

test('"Trazer para hoje" grava o registro uma vez só, com um evento por tarefa', async () => {
  const app = await loadApp(storageWith());
  let writes = 0;
  app.storage.failOn((k) => { if (k === LOG_KEY) writes++; return false; });
  await app.click('bring-overdue');
  assert.equal(writes, 1);
  const { events } = readLog(app.storage);
  assert.deepEqual(events.map((e) => [e.type, e.taskId, e.changes.date[1]]), [['editar', 't2', today()], ['editar', 't3', today()]]);
});

/** Troca o botão "Desfazer" do aviso por um objeto fixo, para o teste poder clicar nele (o de mentira muda a cada leitura). */
const captureUndo = (app) => {
  const button = {};
  app.el('#toast').querySelector = () => button;
  return button;
};

test('"Desfazer" depois da sincronização entre abas volta o dia de verdade', async () => {
  for (const act of ['tomorrow', 'bring-overdue']) {
    const app = await loadApp(storageWith());
    const button = captureUndo(app);
    await app.click(act, 't2');
    assert.notEqual(saved(app.storage).tasks[1].date, '2026-10-02');
    await window.dispatch('storage', { key: STORAGE_KEY });
    button.onclick();
    assert.equal(saved(app.storage).tasks[1].date, '2026-10-02', act);
    const last = readLog(app.storage).events.filter((e) => e.taskId === 't2').at(-1);
    assert.equal(last.note, 'Mudança de dia desfeita');
    assert.equal(last.changes.date[1], '2026-10-02');
  }
});

test('"Desfazer" de uma tarefa que a outra aba excluiu não registra nada', async () => {
  const app = await loadApp(storageWith());
  const button = captureUndo(app);
  await app.click('tomorrow', 't2');
  const other = saved(app.storage);
  other.tasks = other.tasks.filter((t) => t.id !== 't2');
  app.storage.setItem(STORAGE_KEY, JSON.stringify(other));
  await window.dispatch('storage', { key: STORAGE_KEY });
  const before = app.storage.getItem(LOG_KEY);
  button.onclick();
  assert.equal(app.storage.getItem(LOG_KEY), before);
  assert.deepEqual(saved(app.storage).tasks.map((t) => t.id), ['t1', 't3']);
});

/* ---------------- Backup: exportar e importar ---------------- */

test('importar no primeiro acesso: perfil, tarefas e registro entram sem perguntar', async () => {
  const app = await loadApp(new MemoryStorage());
  const backup = backupV2();
  await importBackup(app, backup);
  const state = saved(app.storage);
  assert.deepEqual(state.profile, backup.profile);
  assert.equal(state.onboarded, true);
  assert.deepEqual(state.tasks.map((t) => t.id), ['b1']);
  assert.deepEqual(logged(app.storage), [['concluir', 'b1'], ['importar', '']]);
  assert.match(toastText(app), /Dados importados</);
});

test('importar backup de versão mais nova é recusado sem mudar nada', async () => {
  const app = await loadApp(storageWith());
  const before = app.storage.getItem(STORAGE_KEY);
  await importBackup(app, { ...backupV2(), version: 3 });
  assert.equal(app.storage.getItem(STORAGE_KEY), before);
  assert.equal(app.storage.getItem(LOG_KEY), null);
  assert.match(toastText(app), /versão mais nova/);
});

test('"Substituir tudo" registra como excluídas só as tarefas que não estão no arquivo', async () => {
  const app = await loadApp(storageWith());
  const backup = backupV2();
  backup.tasks.push(legacyV1().tasks[0]);
  await importBackup(app, backup, 'replace');
  assert.deepEqual(saved(app.storage).tasks.map((t) => t.id), ['b1', 't1']);
  assert.deepEqual(logged(app.storage), [['concluir', 'b1'], ['excluir', 't2'], ['excluir', 't3'], ['importar', '']]);
});

test('importação com evento inválido no registro vai até o fim', async () => {
  const app = await loadApp(storageWith());
  const backup = backupV2();
  backup.log.unshift({ id: { toString: null }, type: 'concluir', at: '2026-11-27T11:00:00.000Z' });
  await importBackup(app, backup, 'replace');
  assert.deepEqual(logged(app.storage), [['concluir', 'b1'], ['excluir', 't1'], ['excluir', 't2'], ['excluir', 't3'], ['importar', '']]);
  assert.match(toastText(app), /Dados importados</);
});

test('importação que altera uma tarefa do aparelho registra a mudança', async () => {
  const app = await loadApp(storageWith());
  await app.click('toggle', 't3');
  await importBackup(app, { format: 'farmatarefas-backup', version: 2, tasks: [{ ...legacyV1().tasks[2], title: 'Outro título' }] }, 'merge');
  assert.deepEqual(logged(app.storage), [['concluir', 't3'], ['editar', 't3'], ['desmarcar', 't3'], ['importar', '']]);
  assert.deepEqual(readLog(app.storage).events[1].changes, { title: ['Conferir validade', 'Outro título'] });
});

test('conclusão que já veio no registro do arquivo não é registrada de novo', async () => {
  const app = await loadApp(storageWith());
  const at = '2026-11-27T11:00:00.000Z';
  await importBackup(app, {
    format: 'farmatarefas-backup', version: 2,
    tasks: [{ ...legacyV1().tasks[2], done: true, doneAt: at }],
    log: [{ v: 1, id: 'ev3', type: 'concluir', taskId: 't3', title: 'Conferir validade', date: '2026-10-03', at, who: {} }],
  }, 'merge');
  assert.equal(saved(app.storage).tasks[2].done, true);
  assert.deepEqual(logged(app.storage), [['concluir', 't3'], ['importar', '']]);
});

test('importação que não cabe no aparelho: nada muda, nem na memória nem no registro', async () => {
  const app = await loadApp(storageWith());
  const before = app.storage.getItem(STORAGE_KEY);
  app.storage.failOn((k) => k === STORAGE_KEY);
  await importBackup(app, backupV2(), 'replace');
  assert.equal(app.storage.getItem(STORAGE_KEY), before);
  assert.equal(app.storage.getItem(LOG_KEY), null);
  assert.match(toastText(app), /Nada foi importado/);

  app.storage.failOn(() => false);
  await app.click('toggle', 't2');
  assert.deepEqual(saved(app.storage).tasks.map((t) => t.id), ['t1', 't2', 't3']);
  assert.deepEqual(logged(app.storage), [['concluir', 't2']]);
});

test('importação em que só o registro não cabe: as tarefas entram e o aviso diz o que faltou', async () => {
  const app = await loadApp(new MemoryStorage());
  app.storage.failOn((k) => k === LOG_KEY);
  await importBackup(app, backupV2());
  assert.deepEqual(saved(app.storage).tasks.map((t) => t.id), ['b1']);
  assert.match(toastText(app), /registro de execução do arquivo não coube/);
});

test('"Exportar tudo": o arquivo leva as tarefas e o registro, e a data do backup fica gravada', async (t) => {
  const app = await loadApp(storageWith());
  let blob = null;
  t.mock.method(URL, 'createObjectURL', (b) => { blob = b; return 'blob:teste'; });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  await app.click('toggle', 't2');
  await app.click('export', null, { what: 'all' });
  const file = JSON.parse(await blob.text());
  assert.equal(file.format, 'farmatarefas-backup');
  assert.equal(file.version, 2);
  assert.deepEqual(file.tasks, saved(app.storage).tasks);
  assert.equal(file.log.length, 1);
  assert.deepEqual(file.log, readLog(app.storage).events);
  assert.ok(!Number.isNaN(Date.parse(saved(app.storage).backup.lastAt)));
  assert.match(toastText(app), /Arquivo exportado</);

  app.storage.failOn((k) => k === STORAGE_KEY);
  await app.click('export', null, { what: 'all' });
  assert.match(toastText(app), /a data do backup não pôde ser gravada/);
});

test('"Apagar todos os dados" apaga também as cópias ilegíveis e mantém o registro', async () => {
  const storage = storageWith();
  storage.setItem(CORRUPT_KEY, 'cópia 1');
  storage.setItem(`${CORRUPT_KEY}:1`, 'cópia 2');
  const app = await loadApp(storage);
  const done = app.click('reset');
  assert.match(app.el('#confirmText').textContent, /dados ilegíveis/);
  await answer(app, 'yes');
  await done;
  assert.equal(storage.getItem(CORRUPT_KEY), null);
  assert.equal(storage.getItem(`${CORRUPT_KEY}:1`), null);
  assert.equal(saved(storage).onboarded, false);
  assert.deepEqual(logged(storage), [['excluir', 't1'], ['excluir', 't2'], ['excluir', 't3']]);
});

test('"Apagar todos os dados" que não pôde ser gravado não apaga nada e avisa', async () => {
  const storage = storageWith();
  storage.setItem(CORRUPT_KEY, 'cópia');
  const app = await loadApp(storage);
  storage.failOn((k) => k === STORAGE_KEY);
  const done = app.click('reset');
  await answer(app, 'yes');
  await done;
  assert.match(toastText(app), /Nada foi apagado/);
  assert.equal(storage.getItem(CORRUPT_KEY), 'cópia');
  assert.equal(storage.getItem(LOG_KEY), null);
  assert.doesNotMatch(app.el('#app').innerHTML, /Bem-vindo/);

  storage.failOn(() => false);
  await app.click('toggle', 't2');
  assert.deepEqual(saved(storage).tasks.map((x) => x.id), ['t1', 't2', 't3']);
  assert.deepEqual(logged(storage), [['concluir', 't2']]);
});
