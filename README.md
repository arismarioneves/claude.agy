# claude.agy

**Claude Code dentro do Google Antigravity.** Plugin que roda o Claude Code (via [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview)) num painel do próprio Antigravity, com seletor de modelo, aprovação de ferramentas e histórico de sessões, usando o login do Claude já feito na máquina.

Versão Windows: um `install.bat` instala e atualiza; rodar de novo é a atualização.

<p align="center">
  <img src="docs/antigravity.png" alt="Antigravity com o plugin Claude Code na barra lateral" width="73%">
  <img src="docs/chat.png" alt="Painel do Claude Code: chamadas de ferramenta, diff e pedido de permissão" width="25%">
</p>

> **Nota:** o Antigravity da imagem foi personalizado com o [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism) (tema, fundo e pets). Sem ele, o Antigravity e o painel usam o tema padrão; o painel do Claude Code acompanha as cores do host.

## Sumário

- [claude.agy](#claudeagy)
  - [Sumário](#sumário)
  - [Requisitos](#requisitos)
  - [Instalação em um computador novo](#instalação-em-um-computador-novo)
  - [Atualização](#atualização)
  - [Desinstalação](#desinstalação)
  - [Como usar](#como-usar)
    - [Painel de chat](#painel-de-chat)
    - [Modos de permissão](#modos-de-permissão)
    - [Delegação pelo agente do Antigravity](#delegação-pelo-agente-do-antigravity)
  - [Onde ficam os arquivos](#onde-ficam-os-arquivos)
  - [Diagnóstico e solução de problemas](#diagnóstico-e-solução-de-problemas)
  - [Desenvolvimento](#desenvolvimento)
  - [Limitações e política de uso](#limitações-e-política-de-uso)

## Requisitos

| Item | Observação |
| :-- | :-- |
| Windows 10/11 (x64 ou ARM64) | |
| [Node.js](https://nodejs.org) 20+ (LTS) | `node` precisa estar no PATH. O `npm` vem junto |
| Google Antigravity | O plugin é detectado sozinho em `~/.gemini/config/plugins/` |
| Conta Claude (Pro, Max, Team ou Enterprise) ou chave de API | O instalador oferece o login se ainda não houver |
| Internet na instalação | Baixa as dependências (~400 MB, a maior parte é o binário do Claude Code) |

Não é preciso ter o Claude Code CLI instalado globalmente: o Agent SDK traz o próprio binário.

## Instalação em um computador novo

```bat
git clone <url-do-repositorio> claude.agy
cd claude.agy
install.bat
```

Ou baixe o ZIP do repositório, extraia e dê dois cliques em `install.bat`.

O instalador:

1. Confere o Node.js (20+).
2. Instala as dependências de build e compila (`dist/server.js` + `dist/app.html`).
3. Copia o runtime para `%USERPROFILE%\.claude.agy\` e instala lá as dependências de produção.
4. Cria o plugin em `%USERPROFILE%\.gemini\config\plugins\claude-code\`, apontando para `%USERPROFILE%\.claude.agy\`.
5. Faz um autoteste do servidor MCP (handshake, ferramentas e UI).
6. Verifica o login do Claude e, se não houver, oferece `claude auth login` (abre o navegador).

O plugin roda de `%USERPROFILE%\.claude.agy\`, não da pasta do repositório. Depois de instalar, você pode mover ou apagar o repositório sem quebrar nada.

Depois, no Antigravity: **"+" do painel lateral** (ou a barra lateral esquerda) → **Claude Code**.

## Atualização

```bat
cd claude.agy
git pull
install.bat
```

- Se só o código do plugin mudou, as dependências não são reinstaladas e as sessões abertas continuam até você reiniciar o servidor.
- Se as dependências mudaram (`package-lock.json`), o instalador encerra os processos do claude.agy em execução antes de trocar a `node_modules`, porque o Windows trava o `claude.exe` em uso.
- Para carregar a versão nova: reinicie o servidor `claude-code_claude-code` em **Settings → MCP Servers** ou reabra o Antigravity. Se o `install.bat` for rodado num terminal do próprio Antigravity, ele reinicia o servidor sozinho.

## Desinstalação

```bat
uninstall.bat
```

Remove `%USERPROFILE%\.claude.agy\` e o plugin. O login do Claude (`~/.claude`) e as sessões salvas do Claude Code são mantidos.

Os dois `.bat` aceitam `--yes` (sem perguntas) e `--no-pause` (não espera tecla no fim), úteis em scripts.

## Como usar

### Painel de chat

A interface segue o Claude Code do terminal: mensagens com `>` e `●`, cada ferramenta como `Ferramenta(argumento)` com um resumo `⎿` (linhas lidas, adições/remoções, primeira linha da saída), indicador `✻ Pensando… (12s · esc para interromper)` e pedidos de permissão com opções numeradas. Clique numa ferramenta para ver a entrada e a saída completas; clique num caminho de arquivo para abri-lo no painel lateral do Antigravity.

| Controle | Função |
| :-- | :-- |
| Seletor de sessão / **+** | Alterna entre sessões abertas e começa uma conversa nova |
| **⟲** | Retoma uma sessão salva do Claude Code para a pasta atual |
| **×** | Encerra a sessão |
| Barra inferior: modo | Modo de permissão (ver tabela abaixo). **Shift+Tab** alterna entre perguntar, aceitar edições e modo plano |
| Barra inferior: modelo | `Padrão`, `Opus`, `Sonnet`, `Haiku` e os demais que a sua conta oferece, ou um ID completo. Pode trocar no meio da sessão |
| Barra inferior: pasta | Diretório de trabalho do Claude. Padrão: workspace aberto no Antigravity |
| **■** / **Esc** | Interrompe o turno atual |

Atalhos:

| Tecla | Ação |
| :-- | :-- |
| Enter / Shift+Enter | Envia / quebra linha |
| Shift+Tab | Alterna o modo de permissão |
| Esc | Interrompe o turno, ou nega a permissão pendente |
| 1 / 2 / 3 | Responde ao pedido de permissão (sim / sim, sem perguntar de novo / não) |
| `/` | Abre o menu de comandos (↑/↓ e Tab para escolher) |

Comandos:

| Comando | Ação |
| :-- | :-- |
| `/clear` | Nova conversa |
| `/resume` | Retoma uma sessão salva desta pasta |
| `/model [id]` | Troca o modelo (sem argumento, abre o seletor) |
| `/mode [default\|acceptEdits\|plan\|auto]` | Troca o modo de permissão |
| `/cost` | Mostra o custo da sessão |
| `/close` | Encerra a sessão |
| `/help` | Lista atalhos e comandos |

### Modos de permissão

| Modo | Comportamento |
| :-- | :-- |
| Perguntar (`default`) | Cada edição/comando pede permissão no painel: **1.** Sim · **2.** Sim, e não perguntar de novo para isto · **3.** Não |
| Aceitar edições (`acceptEdits`) | Edições de arquivo passam direto; comandos ainda pedem aprovação |
| Planejar (`plan`) | Só leitura: o Claude analisa e propõe um plano, sem alterar nada |
| Automático (`auto`) | O Claude decide o que precisa de aprovação |
| Sem perguntas ⚠ (`bypassPermissions`) | Executa tudo sem pedir. Use só em pastas descartáveis |

O modelo e o modo escolhidos ficam salvos para as próximas sessões.

### Delegação pelo agente do Antigravity

O plugin também expõe ferramentas ao agente nativo do Antigravity:

| Ferramenta | Uso |
| :-- | :-- |
| `open_claude_code` | Abre o painel (opcionalmente numa sessão específica) |
| `claude_code_run` | O agente repassa uma tarefa ao Claude Code e recebe a resposta final. Padrão `acceptEdits`; comandos pedem aprovação no painel. Aceita `model`, `cwd`, `sessionId` (para continuar a conversa) e `timeoutSec` |

Exemplo de pedido ao agente: *"Peça ao Claude Code, com o sonnet, para escrever testes para `src/sessions.ts`"*.

## Onde ficam os arquivos

| Caminho | Conteúdo |
| :-- | :-- |
| Pasta do repositório clonado | Código-fonte e instaladores |
| `%USERPROFILE%\.claude.agy\` | Runtime instalado: `dist\`, `node_modules\` de produção |
| `%USERPROFILE%\.gemini\config\plugins\claude-code\` | Plugin: `plugin.json`, `mcp_config.json`, skill, logo |
| Pasta de dados do plugin (`${PLUGIN_DATA}`, gerida pelo Antigravity) | `settings.json` com modelo, modo e pasta preferidos |
| `%USERPROFILE%\.claude\` | Login e sessões do Claude Code (não é tocado pelo claude.agy) |

Para instalar em outro lugar, defina `CLAUDE_AGY_HOME` antes de rodar o `install.bat`.

```mermaid
flowchart LR
  subgraph AGY["Antigravity"]
    UI["Painel Claude Code (MCP App)"]
    AG["Agente do Antigravity"]
  end
  subgraph HOME["%USERPROFILE%\\.claude.agy"]
    MCP["dist/server.js (servidor MCP)"]
    SDK["Claude Agent SDK + claude.exe"]
  end
  UI -- "app_send / app_poll / app_permission_reply" --> MCP
  AG -- "claude_code_run" --> MCP
  MCP --> SDK -- "login em ~/.claude" --> API["API da Anthropic"]
```

O iframe do MCP App não recebe push do servidor, por isso a UI usa long-poll (`app_poll`). As sessões vivem no servidor, então recarregar o painel não perde a conversa.

## Diagnóstico e solução de problemas

```bat
npm run doctor
```

Confere Node.js, arquivos instalados, se o plugin aponta para a instalação, versão e login do Claude Code, e faz o handshake MCP com o servidor instalado.

| Sintoma | O que fazer |
| :-- | :-- |
| "Claude Code" não aparece no "+" nem na barra lateral | Verifique o plugin em **Customizations** (pode estar desativado) e reinicie o servidor em **MCP Servers** |
| Painel em branco ou erro ao abrir | `npm run doctor`. Se o autoteste passar, reinicie o servidor `claude-code_claude-code` |
| `npm install` falha com `EBUSY`/`EPERM` na atualização | Feche o Antigravity e rode o `install.bat` de novo |
| Respostas com erro de autenticação | Rode `"%USERPROFILE%\.claude.agy\node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe" auth login` (em ARM64, `...-win32-arm64\claude.exe`) |
| Comandos ficam parados | Há um pedido de aprovação pendente no painel |
| Mudanças no código não aparecem | `install.bat` e reinicie o servidor |

## Desenvolvimento

```text
claude.agy/
├── install.bat / uninstall.bat   # instaladores Windows
├── plugin/                       # template do plugin (plugin.json, skill, logo)
├── scripts/
│   ├── build.mjs                 # esbuild: dist/server.js + dist/app.html (arquivo único)
│   ├── install.mjs               # instala/atualiza/desinstala (chamado pelos .bat)
│   ├── doctor.mjs                # diagnóstico
│   ├── lib.mjs                   # caminhos e checagens compartilhados
│   ├── preview.mjs               # preview da UI no navegador, com o servidor real
│   └── smoke.mjs                 # teste real do SDK (gasta alguns centavos)
└── src/
    ├── server.ts                 # servidor MCP: ferramentas, recurso da UI, configurações
    ├── sessions.ts               # sessões do Agent SDK, fila de eventos, permissões
    └── app/                      # UI do chat (index.html, app.ts, styles.css)
```

| Script | Função |
| :-- | :-- |
| `npm run build` | Compila para `dist/` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run install-plugin` | Instala a partir do `dist/` atual (o que o `install.bat` faz depois do build) |
| `npm run doctor` | Diagnóstico da instalação |
| `npm run smoke` | Pergunta "pong" ao Haiku pelo SDK, para validar login e rede |
| `npm run preview` | Abre a UI em `http://localhost:5199` fora do Antigravity, ligada a um servidor real (`--cwd=`, `--theme=light`, `--port=`) |

Ciclo de alteração: editar `src/` → `npm run typecheck` → `install.bat --no-pause` → reiniciar o servidor no Antigravity.

Para iterar na UI sem o Antigravity: `npm run build` e `npm run preview`. O preview lê o `dist/app.html` a cada recarga, então basta rebuildar e recarregar a página. As sessões são reais e consomem a sua cota.

A versão exibida (servidor MCP, app e `plugin.json`) vem do `version` do `package.json`. Registre as mudanças no [CHANGELOG](CHANGELOG.md).

## Limitações e política de uso

- O Claude Code **não aparece no seletor de modelos nativo** do Antigravity: plugins não registram provedores de modelo. Ele roda no painel próprio ou como ferramenta do agente.
- Checkpoints, artifacts e histórico nativo do Antigravity não valem para as sessões do Claude.
- O consumo é cobrado na **assinatura/cota Anthropic do usuário logado**, separado do Antigravity.
- Os termos do Agent SDK não permitem que produtos de terceiros ofereçam login claude.ai sem aprovação. O claude.agy foi feito para **uso pessoal**, em que cada pessoa usa o próprio login. Para distribuir a terceiros, troque para `ANTHROPIC_API_KEY` (ou Bedrock/Vertex).
