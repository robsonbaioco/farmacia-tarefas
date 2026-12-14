/*
 * Registro de execução do FarmaTarefas: um log local só de inclusão com o que aconteceu com as tarefas
 * (concluir, desmarcar, editar, excluir, restaurar, importar), com data/hora e o perfil do aparelho.
 *
 * Fica na chave "farmatarefas:log" do localStorage, um evento JSON por linha. Gravar é sempre acrescentar
 * linhas ao fim: nenhuma função daqui altera ou apaga o que já foi gravado, e corrigir um engano é gravar
 * um evento novo. Uma linha ilegível não derruba as outras (é pulada na leitura e continua guardada).
 *
 * Não toca na tela nem no localStorage global: js/main.js passa o armazenamento como parâmetro, e por isso
 * tudo aqui roda nos testes (tests/log.test.mjs) com `node --test`. O estado do app fica em js/storage.js.
 */

/** Chave do localStorage com o registro, um evento JSON por linha. */
export const LOG_KEY = 'farmatarefas:log';
/** Versão do formato de cada evento (campo `v`). */
export const LOG_VERSION = 1;

/** Tipos de evento e o nome que aparece no CSV. */
export const EVENT_TYPES = {
  concluir: 'Concluída',
  desmarcar: 'Desmarcada',
  editar: 'Editada',
  excluir: 'Excluída',
  restaurar: 'Restaurada',
  importar: 'Importação de backup',
};

/** Campos da tarefa comparados numa edição e o nome de cada um no CSV. */
export const TRACKED_FIELDS = {
  title: 'Título',
  notes: 'Observações',
  date: 'Dia',
  moment: 'Momento',
  category: 'Categoria',
  priority: 'Prioridade',
};

/** Id único de evento (randomUUID quando existe; senão, data + aleatório). */
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
/** Texto cortado no tamanho máximo (null e undefined viram vazio). */
const text = (s, max) => String(s ?? '').slice(0, max);

/**
 * Monta um evento. `task` é a tarefa como estava na hora (pode ser null em eventos gerais, como importar);
 * `profile` é o perfil do aparelho, copiado para o evento porque pode mudar depois.
 * `extra`: `changes` ({ campo: [antes, depois] }), `note` (texto livre), `now` e `id` (para testes).
 */
export function makeEvent(type, task, profile, { changes = null, note = '', now = new Date(), id = newId() } = {}) {
  const event = {
    v: LOG_VERSION,
    id,
    at: new Date(now).toISOString(),
    type,
    taskId: task ? text(task.id, 100) : '',
    title: task ? text(task.title, 120) : '',
    date: task ? text(task.date, 10) : '',
    who: { name: text(profile?.name, 100), role: text(profile?.role, 100), store: text(profile?.store, 100) },
  };
  if (changes && Object.keys(changes).length) event.changes = changes;
  if (note) event.note = text(note, 200);
  return event;
}

/**
 * Evento em formato garantido, para o que vem de fora (linha lida do armazenamento ou backup importado).
 * Retorna null se não for um evento aproveitável (sem id, sem data/hora válida ou de tipo desconhecido).
 */
export function normalizeEvent(e) {
  if (!e || typeof e !== 'object' || !e.id || typeof e.type !== 'string' || !Object.prototype.hasOwnProperty.call(EVENT_TYPES, e.type)) return null;
  const time = Date.parse(e.at);
  if (typeof e.at !== 'string' || Number.isNaN(time)) return null;
  const event = {
    v: Number.isInteger(e.v) ? e.v : LOG_VERSION,
    id: text(e.id, 100),
    at: new Date(time).toISOString(),
    type: e.type,
    taskId: text(e.taskId, 100),
    title: text(e.title, 120),
    date: text(e.date, 10),
    who: { name: text(e.who?.name, 100), role: text(e.who?.role, 100), store: text(e.who?.store, 100) },
  };
  if (e.changes && typeof e.changes === 'object') {
    const changes = {};
    for (const field of Object.keys(TRACKED_FIELDS)) {
      const pair = e.changes[field];
      if (Array.isArray(pair) && pair.length === 2) changes[field] = [text(pair[0], 500), text(pair[1], 500)];
    }
    if (Object.keys(changes).length) event.changes = changes;
  }
  if (e.note) event.note = text(e.note, 200);
  return event;
}

/** Compara a tarefa antes e depois de uma edição. Retorna { campo: [antes, depois] } ou null se nada mudou. */
export function diffTask(before, after) {
  const changes = {};
  for (const field of Object.keys(TRACKED_FIELDS)) {
    const a = String(before?.[field] ?? ''), b = String(after?.[field] ?? '');
    if (a !== b) changes[field] = [a, b];
  }
  return Object.keys(changes).length ? changes : null;
}

/**
 * Acrescenta eventos ao fim do registro. Lê o texto atual na hora (outra aba pode ter gravado) e só soma
 * linhas, sem reescrever as que existem. Retorna false se o navegador recusar a gravação.
 */
export function appendEvents(storage, events) {
  if (!events.length) return true;
  try {
    const prev = storage.getItem(LOG_KEY) || '';
    const lines = events.map((e) => JSON.stringify(e)).join('\n');
    storage.setItem(LOG_KEY, `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}${lines}\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lê o registro inteiro, na ordem em que foi gravado. Linhas que não são um evento válido são puladas
 * (e contadas em `unreadable`), mas continuam no armazenamento.
 */
export function readLog(storage) {
  let raw = '';
  try { raw = storage.getItem(LOG_KEY) || ''; } catch { /* armazenamento bloqueado: registro vazio */ }
  const events = [];
  let unreadable = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let event = null;
    try { event = normalizeEvent(JSON.parse(line)); } catch { /* linha ilegível */ }
    if (event) events.push(event); else unreadable++;
  }
  return { events, unreadable };
}

/**
 * Junta ao registro os eventos de um backup: acrescenta só os que ainda não existem (pelo id) e ignora os
 * inválidos. O que já está no aparelho nunca é trocado. Retorna quantos entraram, ou -1 se a gravação falhou.
 */
export function mergeLog(storage, incoming) {
  const have = new Set(readLog(storage).events.map((e) => e.id));
  const fresh = [];
  for (const item of Array.isArray(incoming) ? incoming : []) {
    let event = null;
    try { event = normalizeEvent(item); } catch { /* campo que não vira texto: evento inválido, como em readLog */ }
    if (!event || have.has(event.id)) continue;
    have.add(event.id);
    fresh.push(event);
  }
  return appendEvents(storage, fresh) ? fresh.length : -1;
}

/** Número com dois dígitos. */
const pad = (n) => String(n).padStart(2, '0');
/** Data/hora ISO → "AAAA-MM-DD HH:MM:SS" no fuso do aparelho. */
export function localDateTime(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Célula de CSV: sempre entre aspas (aspas internas dobradas). Texto que começa com = + - @ ganha um
 * apóstrofo na frente, para a planilha não o executar como fórmula.
 */
function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Alterações de um evento como texto: `Dia: "2026-11-01" → "2026-11-02" | Título: "a" → "b"`. */
function changesText(changes) {
  if (!changes) return '';
  return Object.entries(changes).map(([field, [a, b]]) => `${TRACKED_FIELDS[field] || field}: "${a}" → "${b}"`).join(' | ');
}

/**
 * Registro em CSV para abrir na planilha: separador ponto e vírgula e marca BOM (o Excel em português
 * espera os dois), uma linha por evento, do mais antigo para o mais novo.
 */
export function logToCSV(events) {
  const header = ['data_hora', 'evento', 'tarefa', 'dia_da_tarefa', 'nome', 'funcao', 'unidade', 'alteracoes', 'observacao', 'data_hora_utc', 'id_tarefa', 'id_evento'];
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at));
  const rows = sorted.map((e) => [
    localDateTime(e.at), EVENT_TYPES[e.type] || e.type, e.title, e.date, e.who?.name, e.who?.role, e.who?.store,
    changesText(e.changes), e.note || '', e.at, e.taskId, e.id,
  ]);
  return `﻿${[header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
}
