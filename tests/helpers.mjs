/*
 * Apoio dos testes (`node --test`): um localStorage de memória e um navegador de mentira, só com o
 * suficiente para carregar o js/main.js fora do navegador. Usado por tests/*.test.mjs; não vai para o app.
 */

/** localStorage de memória com a mesma interface do navegador. `failOn(fn)` faz setItem lançar erro (cota cheia). */
export class MemoryStorage {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial));
    this.shouldFail = () => false;
  }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) {
    if (this.shouldFail(k, v)) throw new Error('QuotaExceededError');
    this.map.set(k, String(v));
  }
  removeItem(k) { this.map.delete(k); }
  /** Define quando setItem deve falhar: recebe (chave, valor) e retorna true para lançar erro. */
  failOn(fn) { this.shouldFail = fn; }
}

/**
 * Objeto que aceita qualquer leitura, escrita e chamada sem reclamar. Faz o papel das partes do DOM que os
 * testes não inspecionam (classList, campos de formulário, diálogos).
 */
function blackHole() {
  const store = {};
  return new Proxy(function () {}, {
    get(_, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (!(prop in store)) store[prop] = blackHole();
      return store[prop];
    },
    set(_, prop, value) { store[prop] = value; return true; },
    apply() { return blackHole(); },
  });
}

/**
 * Elemento de mentira: guarda os listeners (para o teste disparar eventos) e o que for escrito nele
 * (innerHTML, hidden...); o resto cai num blackHole.
 */
function fakeElement() {
  const listeners = {};
  const own = {
    listeners,
    innerHTML: '',
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    /** Chama os listeners registrados para o tipo de evento. */
    async dispatch(type, event) { for (const fn of listeners[type] || []) await fn(event); },
  };
  const holes = {};
  return new Proxy(own, {
    get(target, prop) {
      if (prop in target || typeof prop === 'symbol') return target[prop];
      if (!(prop in holes)) holes[prop] = blackHole();
      return holes[prop];
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
}

let loadCount = 0;

/**
 * Carrega uma cópia nova do js/main.js com um navegador de mentira em volta e o localStorage dado.
 * Retorna { storage, el(seletor), click(ação, idDaTarefa), persistCalls } para o teste agir e conferir.
 */
export async function loadApp(storage, { withPersist = true } = {}) {
  const elements = new Map();
  /** Mesmo elemento para o mesmo seletor, como no documento de verdade. */
  const el = (sel) => { if (!elements.has(sel)) elements.set(sel, fakeElement()); return elements.get(sel); };
  const persistCalls = [];
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

  const doc = fakeElement();
  doc.querySelector = el;
  doc.querySelectorAll = () => [];
  doc.body = fakeElement();
  doc.documentElement = fakeElement();
  doc.visibilityState = 'visible';
  define('document', doc);
  define('window', fakeElement());
  define('location', { protocol: 'http:', reload() {} });
  define('localStorage', storage);
  define('navigator', withPersist
    ? { storage: { persisted: async () => false, persist: async () => { persistCalls.push(1); return true; } } }
    : {});

  await import(`../js/main.js?copia=${++loadCount}`);

  /** Simula o clique num elemento com data-act (e, se houver, dentro de uma tarefa com data-id). */
  const click = (act, taskId, dataset = {}) => el('#app').dispatch('click', {
    target: {
      closest(sel) {
        if (sel !== '[data-act]') return null;
        return { dataset: { act, ...dataset }, closest: (s) => (s === '[data-id]' && taskId ? { dataset: { id: taskId } } : null) };
      },
    },
  });

  return { storage, el, click, persistCalls };
}
