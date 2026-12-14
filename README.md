# FarmaTarefas

To-do list para trabalhadores de farmácia. Web responsivo + PWA (instalável, funciona offline).

**Online:** https://robsonbaioco.github.io/farmacia-tarefas/

## Rodar

```
node serve.js 8080
```

Abra http://127.0.0.1:8080. (O app não abre direto pelo `index.html` em `file://`: o `js/main.js` é um módulo ES e precisa de `http://`.)

Testes (sem dependências, só o Node 22.7+): `node --test`.
Para instalar no celular, o app precisa estar em HTTPS (ex.: GitHub Pages, Netlify) — basta subir esta pasta.

## Funcionalidades

- **Primeiro acesso**: abre a criação de perfil (nome, função, unidade, turno com horário de início e fim) e a pessoa escolhe quais modelos entram na rotina diária. Também dá para importar um backup direto daí.
- **Dia**: tarefas do dia, faixa da semana, progresso, pendências atrasadas ("Trazer para hoje").
- **Mudar de dia**: botão → (dia seguinte), ícone de calendário (atalhos + qualquer data), ou arrastar na tela **Semana** / na faixa da semana (desktop).
- **Modelos**: 16 opções pré-cadastradas (temperatura, SNGPC, caixa, validade...) para a pessoa escolher; nenhuma entra sozinha na lista. Crie, edite ou exclua; os marcados como "rotina diária" entram com "+ Rotina diária".
- **Sem horário fixo**: tarefas e modelos usam o momento do turno (início / durante / fim), que vale para qualquer turno. A lista do dia ordena por momento e prioridade; dados antigos com hora são convertidos automaticamente.
- **Perfil**: nome, função, unidade, turno (início/fim), tema; exportar (tudo / perfil+modelos / atividades) e importar JSON (mesclar ou substituir).

- **Registro de execução**: toda conclusão, desmarcação, edição e exclusão de tarefa fica num registro só de inclusão (data, hora e perfil do aparelho), que vai junto no backup e sai em CSV pelo Perfil.
- **Dados protegidos**: o formato salvo tem versão e migração; dados ilegíveis são guardados numa cópia em vez de sobrescritos; um lembrete discreto aparece quando o último backup é antigo.

Dados ficam no `localStorage` do navegador. Ao alterar arquivos do app, aumente `CACHE` em `sw.js`.

## Documentação

A documentação para manutenção (arquitetura, dados salvos e backup, service worker, como cada tela funciona, receitas e pontos frágeis) está em [`docs/`](docs/README.md). Cada arquivo de código também explica no topo o seu papel, e cada função tem um comentário dizendo o que faz.
