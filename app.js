/*
 * Só carrega o app, que está em js/main.js. O index.html atual não usa este arquivo: ele existe para quem ainda
 * tem no cache offline o index.html antigo, que carrega app.js como script clássico (sem type="module").
 * Por isso não pode ter `import`/`export` estático, só o import() dinâmico, que vale nos dois modos.
 */
import('./js/main.js');
