---
name: claude-code
description: Quando e como delegar tarefas de programação ao Claude Code (agente da Anthropic rodando localmente) pelas ferramentas claude_code_run e open_claude_code.
---

# Claude Code

- `open_claude_code`: abre o chat do Claude Code no painel lateral. Use quando o usuário pedir para "abrir o Claude Code" ou para acompanhar/aprovar uma sessão (passe `sessionId`).
- `claude_code_run`: delega uma tarefa e espera a resposta final. Use só quando o usuário pedir explicitamente para usar o Claude Code / Claude, ou para uma segunda opinião.
  - Passe um `prompt` completo e autossuficiente: o Claude Code não vê esta conversa.
  - `cwd` = pasta absoluta do workspace. `model`: `default`, `opus`, `sonnet`, `haiku` ou ID completo.
  - Para continuar a mesma conversa, reenvie o `sessionId` devolvido.
  - Padrão `acceptEdits`: edições de arquivo passam sem perguntar; comandos pedem aprovação no painel. Se a resposta disser que ainda está trabalhando, oriente o usuário a aprovar no painel.
- O uso consome a assinatura/cota Anthropic do usuário, não a do Antigravity.
