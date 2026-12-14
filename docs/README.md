# Documentação do FarmaTarefas

Guia para quem vai dar manutenção no FarmaTarefas. O [README da raiz](../README.md) diz o que o app faz; aqui está **como ele funciona por dentro** e **como mexer nele sem quebrar nada**. O projeto é pequeno (HTML, CSS e poucos arquivos JavaScript, sem build), então tudo está nesta página.

| Seção | Para que serve |
|---|---|
| [Começo rápido](#começo-rápido) | Rodar no computador e publicar |
| [Arquitetura](#arquitetura) | Papel de cada arquivo, estado, como as telas são desenhadas |
| [Dados e persistência](#dados-e-persistência) | O que fica no `localStorage`, versão do formato e migrações, registro de execução, backup, service worker |
| [Funcionalidades](#funcionalidades) | Como cada tela e ação funciona |
| [Testes](#testes) | O que os testes cobrem e como rodar |
| [Manutenção](#manutenção) | Receitas passo a passo e pontos frágeis conhecidos |

## Começo rápido

```sh
node serve.js 8080     # http://127.0.0.1:8080
node --test            # roda os testes de tests/
```

Use `127.0.0.1`, não `localhost` (nesta máquina o `localhost` cai em outro processo, no IPv6). Abrir o `index.html` direto (`file://`) **não funciona mais**: o `js/main.js` é um módulo ES, e o navegador não carrega módulos de `file://`. Use sempre o `serve.js`.

**Publicar:** o site é o GitHub Pages da branch `main`, na raiz (<https://robsonbaioco.github.io/farmacia-tarefas/>). Não há build: o `git push` para `main` já publica.

Requisitos: só Node para o `serve.js` e para os testes, que usam apenas módulos nativos (Node 22.7 ou mais novo para os testes; o CI usa o 24). Não há `package.json` nem dependências.

## Arquitetura

```
index.html ── casca fixa: topo, abas, <main id="app">, botão +, diálogos, toast
   ├── styles.css ── tokens de cor (claro/escuro), layout celular e computador
   └── js/main.js (módulo ES) ── estado, regras, telas, diálogos, backup
          ├── js/storage.js ── ler/gravar o estado, versão do formato, migrações, cópia de dados ilegíveis
          │      └── localStorage "farmatarefas:v1" (estado inteiro em JSON) e "farmatarefas:v1:corrupt"
          ├── js/log.js ── registro de execução (só de inclusão) e o CSV dele
          │      └── localStorage "farmatarefas:log" (um evento JSON por linha)
          └── sw.js (service worker) ── Cache Storage "farmatarefas-vN" (cópia offline)
app.js ── só carrega o js/main.js, para quem ainda tem o index.html antigo no cache
manifest.webmanifest + icons/ ── instalação como app (PWA)
serve.js ── servidor local de teste (não vai para produção)
tests/ ── testes com `node --test` (não vão para o cache offline)
.github/workflows/testes.yml ── roda a conferência de sintaxe e os testes em todo push e pull request
```

| Arquivo | Papel |
|---|---|
| `index.html` | Elementos fixos. Os diálogos (`taskDialog`, `moveDialog`, `tplDialog`, `confirmDialog`) já existem aqui e o `js/main.js` só os preenche e abre. Carrega o `js/main.js` com `type="module"`. |
| `app.js` | Uma linha, `import('./js/main.js')`. Precisa continuar válido como script clássico (sem `import`/`export` estático): o `index.html` antigo, que pode estar no cache offline de quem já usava o app, o carrega sem `type="module"`. |
| `js/main.js` | O app. Módulo ES dividido em blocos comentados: utilidades, estado, ações, renderização, diálogos, importar/exportar, eventos, toast, tema/PWA/inicialização. Importa `js/storage.js` e `js/log.js`. |
| `js/storage.js` | Tudo sobre a chave do estado, sem tocar na tela: `readState`, `writeState`, `SCHEMA_VERSION`, `MIGRATIONS`/`migrate`, `keepCorrupt`, `requestPersistence`, `backupReminder`. Recebe o armazenamento por parâmetro, por isso roda nos testes. |
| `js/log.js` | Registro de execução: `makeEvent`, `diffTask`, `appendEvents`, `readLog`, `mergeLog`, `logToCSV`. Também recebe o armazenamento por parâmetro. |
| `styles.css` | Variáveis em `:root`; tema escuro pelo sistema ou forçado com `data-theme`. Abaixo de 900px as abas ficam embaixo; acima, no topo. |
| `sw.js` | Guarda os arquivos para uso offline. Estratégia: rede primeiro, cache como reserva. |
| `serve.js` | Servidor HTTP mínimo para testar o PWA (que precisa de `http://`). |
| `tests/` | `storage.test.mjs`, `log.test.mjs`, `sw.test.mjs`, `app.test.mjs` e o apoio `helpers.mjs` (localStorage de memória e navegador de mentira). |

### Estado e desenho das telas

- `state` é tudo o que é salvo (perfil, tarefas, modelos, tema, se o cadastro foi feito, controle de backup). `ui` é só o que está na tela (aba, dia escolhido, item em edição, modo só de leitura) e não é salvo.
- Toda ação segue o mesmo caminho: muda `state` → `save()` → `render()`. Ações sobre tarefas (concluir, desmarcar, editar, mover, excluir) também chamam `logEvent()` antes do `save()`: ele só põe o evento numa fila, e o `save()` escreve a fila no registro de execução (`flushEvents()`) depois de gravar o estado. `save()` retorna `true` se gravou.
- `render()` escolhe a tela (`renderOnboarding`, `renderDay`, `renderWeek`, `renderTemplates`, `renderProfile`) e ela **substitui todo o `innerHTML` de `#app`** por um texto HTML montado com template strings. Não há framework nem diff.
- Por isso os cliques são tratados por **delegação**: um único `app.addEventListener('click', ...)` lê os atributos do elemento clicado:
  - `data-nav` (andar dias/semanas ou voltar para hoje),
  - `data-date` (abrir um dia),
  - `data-act` (ação: `toggle`, `edit`, `move`, `tomorrow`, `new`, `routine`, `tpl-add`, `export`, `reset`...),
  - e o id do item vem do pai com `data-id` (tarefa) ou `data-tpl` (modelo).
- Arrastar e soltar (computador) usa `draggable` nas tarefas e `data-drop="<data>"` nas colunas da Semana e na faixa da semana.

## Dados e persistência

Tudo fica no navegador, no `localStorage`. Não há servidor nem conta. São três tipos de chave:

| Chave | Conteúdo | Quem cuida |
|---|---|---|
| `farmatarefas:v1` | O estado inteiro, em JSON (abaixo). O `v1` do nome não é a versão do formato; a versão é o campo `schemaVersion`. | `js/storage.js` |
| `farmatarefas:log` | Registro de execução, um evento JSON por linha. | `js/log.js` |
| `farmatarefas:v1:corrupt` (e `farmatarefas:v1:corrupt:<hora>`) | Texto bruto que não pôde ser lido, guardado antes de o app recomeçar. | `js/storage.js` |

```js
{
  schemaVersion: 2,         // versão do formato (SCHEMA_VERSION em js/storage.js)
  profile:   { name, role, store, shiftStart, shiftEnd },   // turno em "HH:MM"
  tasks:     [{ id, title, notes, date: "AAAA-MM-DD", time, moment, category, priority, done, doneAt, createdAt }],
  templates: [{ id, title, notes, moment, category, priority, routine }],
  settings:  { theme: "auto" | "light" | "dark" },
  onboarded: true,          // false = mostra o cadastro do primeiro acesso
  backup:    { lastAt, snoozedAt },   // data/hora ISO do último backup completo e do último "Agora não" (ou null)
  createdAt: "ISO"
}
```

- `done`/`doneAt` são só a **situação atual** da tarefa: desmarcar limpa o `doneAt`. O histórico (quando foi concluída, desmarcada, editada, excluída) fica no registro de execução.

- `moment`: `"inicio"`, `""` (durante o turno) ou `"fim"`. Não há horário fixo nas tarefas. O campo `time` só existe em dados antigos: tarefas antigas com hora de um modelo padrão viram momento ao carregar (pelo título, via `DEFAULT_MOMENT_BY_TITLE`); hora de tarefa criada pela pessoa é mantida e só é exibida.
- `category`: um dos ids de `CATEGORIES`; `priority`: `baixa`, `normal` ou `alta`.
- Datas são sempre strings `AAAA-MM-DD` no fuso local (`toISO`/`fromISO`), nunca `new Date("AAAA-MM-DD")`, que seria UTC.
- **Todo dado lido passa pela migração e pelo saneamento**: `load()` → `readState()` (migra) → `sanitizeState()` → `normalizeTask()`/`normalizeTemplate()`. Eles completam campos faltando, cortam textos longos e trocam valores inválidos pelo padrão. Ao abrir, o app grava de volta o estado migrado e saneado.
- Duas abas abertas ficam sincronizadas pelo evento `storage`.

### Versão do formato e migrações

O estado salvo leva `schemaVersion`. Dados sem o campo são a versão 1 (o formato de antes de 27/11/2026). `MIGRATIONS` em `js/storage.js` é a cadeia de passos `{ from, to, up }`; `migrate()` aplica os que faltam, em ordem, sem descartar campo nenhum.

| Versão | O que mudou |
|---|---|
| 1 | Formato original, sem `schemaVersion`. |
| 2 | Ganha `schemaVersion` e `backup: { lastAt, snoozedAt }`. |

`readState()` nunca grava por cima do que leu. O resultado dele decide o que `load()` faz:

| Situação | O que acontece |
|---|---|
| Nada salvo | Estado inicial; a tela é o cadastro. |
| Versão igual ou menor | Migra, saneia e segue. |
| Texto ilegível (JSON quebrado, ou JSON que não é um objeto, ou falha no saneamento) | O texto bruto vai para `farmatarefas:v1:corrupt` **antes** de o app recomeçar do estado inicial. Um aviso no topo e um cartão no Perfil oferecem "Baixar cópia". Se a chave já tiver outra cópia, a nova vai para `farmatarefas:v1:corrupt:<hora>`. |
| Ilegível e sem espaço para a cópia | Modo só de leitura: nada é gravado; a tela oferece baixar o texto e recarregar. |
| `schemaVersion` maior que a do app | Modo só de leitura: nada é gravado; a tela pede para atualizar o app. |

No modo só de leitura (`ui.readonly`), `save()` e `logEvent()` não fazem nada. `writeState()` repete a conferência a cada gravação: se outra aba, com o app mais novo, já gravou uma versão maior, ele recusa e o app entra no modo só de leitura.

### Armazenamento persistente e lembrete de backup

- `requestPersistence()` chama `navigator.storage.persist()` para o navegador não despejar os dados quando faltar espaço. É chamado ao abrir o app (se já há perfil) e ao concluir o cadastro. O navegador pode negar; o app segue igual.
- `backupReminder()` decide o lembrete discreto da tela Dia (só em "hoje"): aparece quando há tarefas e o último backup completo ("Exportar tudo") tem 7 dias ou mais (`BACKUP_REMINDER_DAYS`); se nunca houve backup, conta a partir de `createdAt`. "Agora não" grava `backup.snoozedAt` e adia por mais 7 dias. Só "Exportar tudo" atualiza `backup.lastAt`.

### Registro de execução (log só de inclusão)

Fica em `farmatarefas:log`, um evento JSON por linha:

```js
{ v: 1, id, at: "ISO", type, taskId, title, date,          // título e dia da tarefa na hora do evento
  who: { name, role, store },                              // perfil do aparelho na hora do evento
  changes?: { campo: [antes, depois] }, note? }
```

| `type` | Quando é gravado |
|---|---|
| `concluir` / `desmarcar` | Ao marcar ou desmarcar a tarefa (`toggleTask`) e ao importar um backup que muda a situação de uma tarefa do aparelho, se o registro do arquivo ainda não explica a mudança. |
| `editar` | Ao salvar o diálogo com algum campo diferente (`changes` traz só o que mudou) e ao mudar a tarefa de dia (mover, arrastar, →, "Trazer para hoje" e o "Desfazer" deles) e ao importar um backup que altera campos de uma tarefa do aparelho. |
| `excluir` | Ao excluir a tarefa, em "Apagar concluídas com +30 dias", em "Apagar todos os dados", ao desfazer a rotina diária e, em "Substituir tudo", para cada tarefa do aparelho que não está no arquivo. |
| `restaurar` | Ao desfazer uma exclusão. |
| `importar` | Ao importar um backup (`note` diz o modo e o que o arquivo trazia). |

Regras:

- **Nada é reescrito.** `appendEvents()` só soma linhas ao fim; nenhuma função altera ou apaga eventos. Corrigir um engano (desmarcar, desfazer) é um evento novo.
- **O estado é gravado antes do registro.** Um evento só é escrito depois do estado que contém a mudança. Se o estado não couber, os eventos esperam na memória pela próxima gravação que der certo; se a mudança for descartada (sincronização entre abas), eles também são. Cada gravação escreve todos os eventos da fila de uma vez.
- Criar tarefa não gera evento; modelos também não entram no registro.
- "Apagar todos os dados" **não apaga o registro** (a confirmação avisa), mas apaga as cópias de dados ilegíveis (`:corrupt`). Se a gravação falhar, nada é apagado e o aviso diz isso.
- Linha ilegível é pulada na leitura (`readLog().unreadable` conta quantas) e continua guardada.
- O registro vai no backup ("Exportar tudo" e "Só atividades") e, na importação, é **somado** ao do aparelho pelo `id` do evento (`mergeLog`), mesmo em "Substituir tudo". Evento inválido do arquivo é ignorado, sem interromper a importação.
- "Exportar registro (CSV)", no cartão de backup do Perfil, baixa `farmatarefas-<nome>-registro-<data>.csv` (`logToCSV`): ponto e vírgula, com BOM, do evento mais antigo para o mais novo. Texto que começa com `=`, `+`, `-` ou `@` ganha um apóstrofo para a planilha não o tratar como fórmula.

### Backup (JSON)

`exportData(what)` baixa `farmatarefas-<nome>-<completo|perfil|atividades>-<data>.json`:

```js
{ format: "farmatarefas-backup", version: 2, exportedAt, content: "all" | "profile" | "tasks",
  profile?, templates?, settings?, tasks?, log? }
```

A versão 2 acrescentou `log` (o registro de execução, junto com as tarefas). Backups da versão 1 continuam sendo aceitos.

`importFile` recusa arquivos sem `format: "farmatarefas-backup"` e arquivos com `version` maior que a do app. Depois pergunta:

- **Substituir tudo**: troca só as partes que o arquivo traz (perfil/modelos/tema e/ou tarefas).
- **Mesclar**: o perfil importado só preenche campos vazios; modelos e tarefas são juntados pelo `id` (o importado vence).

No primeiro acesso (sem perfil) a importação substitui sem perguntar. Nos dois modos, o registro de execução do arquivo é somado ao do aparelho.

O estado é gravado primeiro. Se ele não couber no aparelho, nada é importado, o registro fica como estava e o aviso diz isso. Se só o registro do arquivo não couber, as tarefas entram e o aviso pede para guardar o arquivo. Na exportação completa, o aviso também diz quando a data do backup não pôde ser gravada.

### Service worker e atualização

`sw.js` guarda os arquivos de `ASSETS` no cache `farmatarefas-vN`. Toda requisição GET do próprio site vai primeiro à rede (com `cache: 'no-cache'`, para revalidar) e atualiza a cópia; sem rede, usa a cópia, e em último caso o `index.html`. Na ativação, caches com outro nome são apagados. Com essa estratégia, quem está online recebe a versão nova na próxima recarga.

## Funcionalidades

- **Primeiro acesso** (`renderOnboarding` + `finishOnboarding`): nome (obrigatório), função, unidade, turno (início e fim; os dois ou nenhum) e a escolha dos modelos de rotina, agrupados por categoria. Os escolhidos viram `routine: true` e já entram como tarefas de hoje. Também dá para importar um backup dali.
- **Dia** (`renderDay`): setas para o dia anterior/seguinte, botão "Hoje", ícone de calendário com um `<input type="date">` invisível por cima, faixa da semana (pendentes por dia), aviso de pendências de dias anteriores com "Trazer para hoje" (só quando o dia mostrado é hoje), barra de progresso, pendentes e "Concluídas" recolhíveis.
- **Ordem da lista** (`sortTasks`): pendentes primeiro; depois momento do turno (início, durante, fim), hora (dados antigos), prioridade (alta, normal, baixa) e criação.
- **Semana** (`renderWeek`): segunda a domingo, uma coluna por dia, tarefas em versão compacta, "+ tarefa" por dia; arrastar entre colunas muda o dia. No celular, o ícone de calendário da tarefa abre o diálogo de mover.
- **Mover** (`openMoveDialog`): atalhos Hoje, Amanhã, Depois de amanhã, +1 dia, +1 semana, Próxima segunda, ou qualquer data. A seta → da tarefa passa para o dia seguinte (pendência atrasada vai para amanhã a partir de hoje).
- **Modelos** (`renderTemplates`): 16 modelos padrão em `DEFAULT_TEMPLATES`, agrupados por categoria. Adicionar ao dia mostrado, editar, excluir (com desfazer) e "Restaurar modelos padrão" (repõe os que faltam, comparando pelo título). "+ Rotina diária" / "Aplicar rotina neste dia" (`applyRoutine`) adiciona os modelos de rotina que ainda não estão no dia (também comparando pelo título).
- **Nova tarefa** pelo botão +: título, observações, dia, momento, categoria, prioridade e "Salvar também como modelo". Na aba Modelos o + cria um modelo.
- **Perfil** (`renderProfile`): dados, turno e tema; resumo (total, concluídas, atrasadas); exportar tudo / só perfil e modelos / só atividades; importar; exportar o registro de execução em CSV; apagar concluídas com mais de 30 dias; apagar todos os dados (com confirmação; leva junto as cópias de dados ilegíveis). Se houver cópia de dados ilegíveis, aparece o cartão "Dados ilegíveis guardados" (baixar ou apagar a cópia).
- **Avisos** (`noticesHTML`): no topo da tela Dia e do cadastro, o aviso de dados ilegíveis guardados nesta sessão; na tela Dia de hoje, o lembrete de backup.
- **Modo só de leitura** (`renderReadonly`): tela única, sem abas, quando o app não pode gravar (ver [Versão do formato e migrações](#versão-do-formato-e-migrações)).
- **Desfazer**: mover, excluir, aplicar rotina, trazer pendências e excluir modelo mostram um toast com "Desfazer" por 5 segundos. Desfazer uma mudança de dia procura a tarefa pelo id, e por isso vale mesmo depois de uma sincronização entre abas.
- **Virada do dia**: se o app volta a ficar visível num dia novo e estava mostrando "hoje", passa a mostrar o novo hoje.
- **Instalar**: o botão "Instalar app" aparece quando o navegador dispara `beforeinstallprompt`.

## Onde estão os comentários

Todo arquivo de código começa com um comentário dizendo o papel dele e com quem conversa. Toda função tem um `/** ... */` explicando o que faz; os blocos de eventos têm um comentário de linha. Comentários de linha aparecem só onde a lógica não é óbvia (o *porquê*). Ao mudar o código, atualize o comentário junto.

## Testes

```sh
node --test
```

Sem dependências: usa o executor de testes do próprio Node. O GitHub Actions (`.github/workflows/testes.yml`) roda `node --check` nos arquivos e `node --test` em todo push e pull request.

| Arquivo | O que cobre |
|---|---|
| `tests/storage.test.mjs` | Versão e cadeia de migrações (um teste por passo), leitura de dados antigos, ilegíveis e de versão mais nova, gravação, persistência e lembrete de backup. |
| `tests/log.test.mjs` | Eventos, gravação só de inclusão, linha ilegível, backup/restauração do registro e CSV. |
| `tests/sw.test.mjs` | Se `ASSETS` do `sw.js` tem os módulos de `js/`, o que o `js/main.js` importa e o que o `index.html` carrega; se o `app.js` continua válido como script clássico. |
| `tests/app.test.mjs` | O `js/main.js` de verdade, carregado com um navegador de mentira (`tests/helpers.mjs`): abrir com dados da versão 1, ilegíveis e de versão mais nova; concluir, desmarcar, editar e excluir alimentando o registro; exportar e importar backup; falta de espaço ao gravar o estado ou o registro; ids com HTML e datas inválidas; apagar todos os dados. |

O navegador de mentira não desenha nada: ele só guarda o `innerHTML` e os listeners. Aparência, diálogos, o download real dos arquivos e o service worker continuam precisando de teste manual no navegador.

## Manutenção

Antes de terminar qualquer mudança: `node --test`, teste em `node serve.js 8080` (inclusive no modo escuro e numa janela estreita, de celular) e, se mexeu no formato dos dados, teste com um backup antigo.

### Publicar uma mudança

1. Se mudou a lista de arquivos do app (arquivo novo, ícone novo), atualize `ASSETS` em `sw.js` (`tests/sw.test.mjs` acusa módulo esquecido).
2. Aumente o número em `CACHE` (`farmatarefas-v6` → `v7`) sempre que mudar arquivos do app, como pede o README. Isso descarta a cópia offline antiga.
3. Commit e `git push` para `main`. O GitHub Pages atualiza em um ou dois minutos.

### Modelo padrão novo

Acrescente em `DEFAULT_TEMPLATES` (`js/main.js`) com `title`, `category` (id de `CATEGORIES`), `priority` e, se for o caso, `moment` (`inicio`/`fim`) e `notes`. Ele aparece para quem fizer o cadastro depois; quem já usa o app o recebe pelo botão "Restaurar modelos padrão".

### Categoria nova

1. Em `CATEGORIES`, acrescente `{ id, label }` **antes** de `outros` (o último item é a categoria de reserva usada por `catLabel`).
2. Em `styles.css`, crie a cor `--c-<id>` em `:root` e nos **dois** blocos do tema escuro (o `@media (prefers-color-scheme: dark)` e o `:root[data-theme="dark"]`).

### Campo novo na tarefa ou no modelo

1. Campo no diálogo (`index.html`).
2. Leitura em `openTaskDialog`/`openTplDialog` e no `submit` do formulário.
3. Valor padrão e validação em `normalizeTask`/`normalizeTemplate` — senão o campo é descartado ao carregar e ao importar.
4. Exibição em `taskHTML` ou `renderTemplates`, sempre passando o texto por `esc()`.
5. Se for um campo de modelo que a tarefa herda, copie em `taskFromTemplate`.
6. Se for um campo de tarefa cuja edição deve aparecer no registro de execução, acrescente-o em `TRACKED_FIELDS` (`js/log.js`).

### Mudar o formato dos dados

Não troque a chave `farmatarefas:v1` nem o `EXPORT_FORMAT`: quem já usa perderia os dados ou não conseguiria importar o backup.

- **Campo novo com valor padrão** (o caso comum): basta o saneamento (`sanitizeState`/`normalize*`), como na receita acima. Não precisa de versão nova.
- **Mudança que o saneamento não resolve** (renomear ou reorganizar campos, mudar o significado de um valor):
  1. Aumente `SCHEMA_VERSION` em `js/storage.js`.
  2. Acrescente um passo no **fim** de `MIGRATIONS` (`{ from, to, up }`), sem descartar campos. Nunca edite um passo já publicado.
  3. Escreva o teste do passo em `tests/storage.test.mjs` e atualize o estado de exemplo em `tests/app.test.mjs`.
  4. Atualize a tabela de versões em [Versão do formato e migrações](#versão-do-formato-e-migrações).
- **Publique a versão nova do app antes de depender dela**: um aparelho com o app antigo (em cache) que encontrar dados de versão maior entra no modo só de leitura até atualizar.
- O backup tem versão própria (`EXPORT_VERSION` em `js/main.js`); aumente-a quando o arquivo ganhar ou mudar campos, mantendo a leitura das versões antigas.
- O formato dos eventos do registro tem o campo `v` (`LOG_VERSION`). Eventos gravados não são convertidos: uma versão nova precisa continuar lendo as antigas em `normalizeEvent`.

### Pontos frágeis conhecidos

- **HTML como texto**: tudo que vem da pessoa (título, notas, nome, unidade) precisa passar por `esc()` antes de entrar num template string, senão abre brecha para HTML injetado. Os ids de tarefas e modelos também passam por `esc()`, porque podem vir de um arquivo importado.
- **Tela inteira redesenhada** a cada ação: foco e posição de rolagem dentro de `#app` se perdem no `render()`. Listeners não podem ser presos a elementos de dentro de `#app` (somem no próximo render); use a delegação existente.
- **Comparação por título**: "+ Rotina diária" e "Restaurar modelos padrão" decidem o que já existe pelo título em minúsculas. Renomear um modelo de rotina depois de aplicado no dia faz ele ser adicionado de novo; renomear um padrão faz o "Restaurar" trazer o original de volta.
- **Momento do turno** só tem três valores (`MOMENTS` + `MOMENT_ORDER`). Um valor novo precisa entrar nos dois e nos `<select name="moment">` dos dois diálogos do `index.html`.
- **Dados antigos com hora**: a conversão depende do título do modelo padrão em `DEFAULT_TEMPLATES`. Mudar o título de um padrão faz tarefas antigas com aquela hora deixarem de ser convertidas (continuam funcionando, com a hora exibida).
- **Cache offline**: esquecer de pôr arquivo novo em `ASSETS` faz ele faltar sem internet. Os módulos de `js/` e os arquivos do `index.html` são conferidos por `tests/sw.test.mjs`; ícones novos, não.
- **Dados só no aparelho**: limpar os dados do navegador apaga tudo, inclusive o registro de execução. O backup é a única cópia; o lembrete e o `navigator.storage.persist()` só reduzem o risco. Não há como o app perceber que os dados foram despejados: ele abre como primeiro acesso.
- **Ordem no começo do `js/main.js`**: `load()` roda logo que o módulo é carregado. Uma constante usada por `sanitizeState`/`normalize*` precisa estar declarada **acima** de `let state = load()`; se estiver abaixo, o erro cai no tratamento de dados ilegíveis (o app recomeça e guarda a cópia em `:corrupt`). `tests/app.test.mjs` pega esse engano.
- **O registro só cresce**: cada evento ocupa perto de 300 bytes, e o `localStorage` costuma ter uns 5 MB para tudo. Com o armazenamento cheio, a gravação do registro falha (só um aviso no console) e a do estado mostra "Não foi possível salvar". Não há rotina para arquivar eventos antigos.
- **O registro é local e editável por fora**: quem tem acesso ao navegador pode alterar o `localStorage` pelas ferramentas de desenvolvedor. "Só de inclusão" é garantia do código do app, não prova contra adulteração; o autor é o perfil do aparelho, não um login.
- **Módulos ES**: o app não abre mais por `file://`, e navegadores sem `<script type="module">` (muito antigos) não o carregam.
