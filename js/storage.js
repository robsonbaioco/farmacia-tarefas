/*
 * Armazenamento do estado do FarmaTarefas: leitura e gravação da chave do localStorage, versão do formato
 * (schemaVersion) com a cadeia de migrações, cópia dos dados ilegíveis, pedido de armazenamento persistente
 * e a regra do lembrete de backup.
 *
 * Não toca na tela nem no objeto global localStorage: quem chama (js/main.js) passa o armazenamento como
 * parâmetro, e por isso tudo aqui roda nos testes (tests/storage.test.mjs) com `node --test`.
 * O registro de execução fica em outra chave e em outro módulo (js/log.js).
 */

/** Chave única do localStorage onde fica todo o estado (perfil, tarefas, modelos, tema). Nunca trocar. */
export const STORAGE_KEY = 'farmatarefas:v1';
/** Chave onde vai o texto bruto que não pôde ser lido, para não ser sobrescrito pelo recomeço. */
export const CORRUPT_KEY = `${STORAGE_KEY}:corrupt`;
/** Versão do formato salvo que este app grava e entende. Aumente junto com um passo novo em MIGRATIONS. */
export const SCHEMA_VERSION = 2;
/** Dias sem backup completo até o lembrete aparecer (e até reaparecer depois de "Agora não"). */
export const BACKUP_REMINDER_DAYS = 7;

/**
 * Cadeia de migrações do formato salvo. Cada passo leva os dados de `from` para `to` sem descartar campo
 * nenhum (o saneamento do js/main.js vem depois e completa o que faltar). Passos nunca são editados depois de
 * publicados: formato novo é passo novo no fim da lista, com teste.
 *
 * Versão 1: formato original, sem o campo schemaVersion.
 * Versão 2: ganha schemaVersion e `backup` (data do último backup completo e do último "Agora não").
 */
export const MIGRATIONS = [
  {
    from: 1,
    to: 2,
    /** Acrescenta a versão e o controle de backup; o resto fica como está. */
    up: (data) => ({ ...data, schemaVersion: 2, backup: { lastAt: null, snoozedAt: null } }),
  },
];

/** Versão do formato de um estado salvo. Sem o campo (ou com valor que não é inteiro positivo), é a versão 1. */
export function schemaVersionOf(data) {
  const v = data?.schemaVersion;
  return Number.isInteger(v) && v >= 1 ? v : 1;
}

/**
 * Leva os dados até a versão `target` aplicando os passos em ordem. Não altera o objeto recebido.
 * Lança erro se os dados forem de versão maior que `target` ou se faltar um passo na cadeia.
 */
export function migrate(data, migrations = MIGRATIONS, target = SCHEMA_VERSION) {
  let version = schemaVersionOf(data);
  if (version > target) throw new Error(`Dados da versão ${version}; este app entende até a ${target}.`);
  let out = data;
  while (version < target) {
    const step = migrations.find((m) => m.from === version);
    if (!step) throw new Error(`Falta a migração a partir da versão ${version}.`);
    out = step.up(out);
    version = step.to;
  }
  return out;
}

/**
 * Guarda o texto bruto ilegível numa chave `:corrupt`. Se a chave já tiver outro conteúdo (uma corrupção
 * anterior), usa uma chave nova com a hora, para não apagar a cópia antiga.
 * Retorna a chave usada, ou null se não deu para gravar (armazenamento cheio ou bloqueado).
 */
export function keepCorrupt(storage, raw, now = Date.now()) {
  try {
    let key = CORRUPT_KEY;
    const existing = storage.getItem(key);
    if (existing === raw) return key;
    if (existing != null) key = `${CORRUPT_KEY}:${now}`;
    storage.setItem(key, raw);
    return key;
  } catch {
    return null;
  }
}

/** Chaves com cópias de dados ilegíveis que existem no armazenamento (a principal e as com hora). */
export function listCorruptKeys(storage) {
  const keys = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k === CORRUPT_KEY || k?.startsWith(`${CORRUPT_KEY}:`)) keys.push(k);
    }
  } catch { /* armazenamento bloqueado: nada a listar */ }
  return keys.sort();
}

/**
 * Lê e migra o estado salvo, sem nunca gravar por cima dele. Retorna um objeto com `status`:
 * - "empty": não há nada salvo (primeiro acesso) ou o armazenamento está bloqueado;
 * - "ok": `data` já está na versão atual (`migratedFrom` diz de qual versão veio) e `raw` é o texto lido;
 * - "corrupt": o texto não é um estado legível; a cópia foi guardada em `corruptKey` e o app pode recomeçar;
 * - "readonly": o app não pode gravar. `reason` é "newer" (dados de versão maior, em `version`) ou
 *   "no-copy" (ilegível e não deu para guardar a cópia). `raw` traz o texto para a pessoa baixar.
 */
export function readState(storage, now = Date.now()) {
  let raw;
  try { raw = storage.getItem(STORAGE_KEY); } catch { return { status: 'empty' }; }
  if (raw == null || raw === '') return { status: 'empty' };

  let data;
  try { data = JSON.parse(raw); } catch { data = null; }
  // JSON válido que não é um objeto (null, número, lista, texto) também não é um estado
  if (!data || typeof data !== 'object' || Array.isArray(data)) return corruptResult(storage, raw, now);

  const version = schemaVersionOf(data);
  if (version > SCHEMA_VERSION) return { status: 'readonly', reason: 'newer', version, raw };
  try {
    return { status: 'ok', data: migrate(data), migratedFrom: version, raw };
  } catch {
    return corruptResult(storage, raw, now);
  }
}

/** Resultado de leitura para dados ilegíveis: guarda a cópia e diz se o app pode recomeçar ou deve só ler. */
export function corruptResult(storage, raw, now = Date.now()) {
  const corruptKey = keepCorrupt(storage, raw, now);
  return corruptKey ? { status: 'corrupt', corruptKey, raw } : { status: 'readonly', reason: 'no-copy', raw };
}

/**
 * Grava o estado inteiro, sempre com a versão atual do formato. Antes confere o que está salvo: se outra
 * aba, com um app mais novo, já gravou uma versão maior, recusa em vez de sobrescrever.
 * Retorna { ok: true } ou { ok: false, reason: "newer" | "failed", version? }.
 */
export function writeState(storage, state) {
  try {
    const current = storage.getItem(STORAGE_KEY);
    if (current) {
      let saved = null;
      try { saved = JSON.parse(current); } catch { /* ilegível: já foi tratado na leitura */ }
      const version = schemaVersionOf(saved);
      if (version > SCHEMA_VERSION) return { ok: false, reason: 'newer', version };
    }
    storage.setItem(STORAGE_KEY, JSON.stringify({ ...state, schemaVersion: SCHEMA_VERSION }));
    return { ok: true };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

/**
 * Pede ao navegador para não despejar os dados deste site quando faltar espaço (navigator.storage.persist).
 * Retorna true/false conforme a resposta, ou null se o navegador não tem a função ou ela falhou.
 */
export async function requestPersistence(nav) {
  try {
    if (!nav?.storage?.persist) return null;
    if (nav.storage.persisted && (await nav.storage.persisted())) return true;
    return !!(await nav.storage.persist());
  } catch {
    return null;
  }
}

/**
 * Diz se é hora de lembrar do backup. Conta os dias desde o último backup completo (ou, se nunca houve,
 * desde a criação dos dados) e respeita o "Agora não" pelo mesmo prazo. Sem tarefas não há o que lembrar.
 * Retorna null (não lembrar) ou { days, never } (dias sem backup; `never` = nunca foi feito).
 */
export function backupReminder({ lastAt, snoozedAt, createdAt, hasData }, now = Date.now(), limitDays = BACKUP_REMINDER_DAYS) {
  if (!hasData) return null;
  const daysSince = (iso) => {
    const t = Date.parse(iso || '');
    return Number.isNaN(t) ? null : Math.floor((now - t) / 864e5);
  };
  const days = daysSince(lastAt) ?? daysSince(createdAt);
  if (days == null || days < limitDays) return null;
  const snoozed = daysSince(snoozedAt);
  if (snoozed != null && snoozed >= 0 && snoozed < limitDays) return null;
  return { days, never: daysSince(lastAt) == null };
}
