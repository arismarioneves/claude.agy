# Changelog

## 0.1.0

Primeira versão.

- Servidor MCP com o Claude Agent SDK, usando o login local do Claude.
- Chat como MCP App no painel lateral e em página inteira: seletor de modelo, modos de permissão com Aprovar/Negar, retomada de sessões salvas, diffs e abertura de arquivos editados.
- Delegação pelo agente do Antigravity (`claude_code_run`).
- `install.bat` / `uninstall.bat`: instalação por usuário em `%USERPROFILE%\.claude.agy`, independente do repositório. Rodar de novo atualiza.
- `npm run doctor`: diagnóstico da instalação.
