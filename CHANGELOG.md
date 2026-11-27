# Changelog

## 0.2.0

- Interface do chat redesenhada no estilo do Claude Code: marcadores `>` / `●`, ferramentas como `Ferramenta(argumento)` com resumo `⎿`, diffs coloridos, lista de tarefas, indicador `✻ Pensando…` com tempo decorrido.
- Pedidos de permissão com opções numeradas (teclas 1/2/3, Esc nega); depois de respondidos viram uma linha.
- Barra inferior com modo de permissão (Shift+Tab alterna), modelo e pasta.
- Comandos `/clear`, `/resume`, `/model`, `/mode`, `/cost`, `/close`, `/help`, com menu de autocompletar.
- `npm run preview`: UI no navegador ligada a um servidor real, para desenvolver sem o Antigravity.
- README com imagens da interface.

## 0.1.0

Primeira versão.

- Servidor MCP com o Claude Agent SDK, usando o login local do Claude.
- Chat como MCP App no painel lateral e em página inteira: seletor de modelo, modos de permissão com Aprovar/Negar, retomada de sessões salvas, diffs e abertura de arquivos editados.
- Delegação pelo agente do Antigravity (`claude_code_run`).
- `install.bat` / `uninstall.bat`: instalação por usuário em `%USERPROFILE%\.claude.agy`, independente do repositório. Rodar de novo atualiza.
- `npm run doctor`: diagnóstico da instalação.
