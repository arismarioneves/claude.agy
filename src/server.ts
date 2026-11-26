// MCP server for the "claude-code" Antigravity plugin.
// Exposes Claude Code (via the Claude Agent SDK) as an MCP App (chat UI in the
// side pane / sidebar) plus a model-visible delegation tool.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { SessionManager, pastSessions, historyEvents, errMsg } from "./sessions.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://claude-code/app.html";
const argData = process.argv.find((a) => a.startsWith("--data="))?.slice(7);
const DATA_DIR = argData && !argData.includes("${") ? argData : path.join(os.homedir(), ".claude.agy", "data");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const APP_HTML = process.env.CLAUDE_CODE_APP_HTML || path.join(HERE, "app.html");

const PERMISSION_MODES = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"] as const;

type Settings = { model: string; permissionMode: PermissionMode; cwd?: string; effort?: string };
let settings: Settings = { model: "default", permissionMode: "default" };

async function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(await readFile(SETTINGS_FILE, "utf8")) }; } catch { /* first run */ }
}
async function saveSettings(patch: Partial<Settings>) {
  settings = { ...settings, ...patch };
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

const manager = new SessionManager();
const server = new McpServer({ name: "claude-code", version: __VERSION__ }, { capabilities: { resources: {}, tools: {} } });

// ---------- workspace detection (MCP roots → saved setting → process cwd)
let rootsCache: string[] = [];
async function workspaceRoots(): Promise<string[]> {
  try {
    if (server.server.getClientCapabilities()?.roots) {
      const r = await server.server.listRoots();
      rootsCache = r.roots.map((x) => (x.uri.startsWith("file://") ? fileURLToPath(x.uri) : x.uri));
    }
  } catch { /* client without roots */ }
  return rootsCache;
}
async function defaultCwd(explicit?: string): Promise<string> {
  if (explicit && existsSync(explicit)) return explicit;
  const roots = await workspaceRoots();
  if (roots[0] && existsSync(roots[0])) return roots[0];
  if (settings.cwd && existsSync(settings.cwd)) return settings.cwd;
  return os.homedir();
}

// ---------- helpers
const ok = (text: string, structured?: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  ...(structured ? { structuredContent: structured } : {}),
});
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `Erro: ${errMsg(e)}` }], isError: true });
const APP_ONLY = { ui: { resourceUri: APP_URI, visibility: ["app"] } };
function appTool<S extends z.ZodRawShape>(name: string, description: string, shape: S, fn: (a: z.infer<z.ZodObject<S>>) => Promise<ReturnType<typeof ok>>) {
  server.registerTool(name, { description, inputSchema: shape, _meta: APP_ONLY }, (async (a: z.infer<z.ZodObject<S>>) => {
    try { return await fn(a); } catch (e) { return fail(e); }
  }) as never);
}

// ---------- UI resource
server.registerResource("Claude Code", APP_URI, { mimeType: "text/html;profile=mcp-app", description: "Chat do Claude Code", _meta: { ui: { prefersBorder: false } } } as never, async () => ({
  contents: [{ uri: APP_URI, mimeType: "text/html;profile=mcp-app", text: await readFile(APP_HTML, "utf8"), _meta: { ui: { prefersBorder: false } } }],
}));

// ---------- model-visible tools
server.registerTool("open_claude_code", {
  title: "Claude Code",
  description: "Abre o painel de chat do Claude Code (Claude Agent SDK) dentro do Antigravity. Opcionalmente foca uma sessão existente (sessionId devolvido por claude_code_run).",
  inputSchema: { sessionId: z.string().optional().describe("ID de uma sessão para exibir"), cwd: z.string().optional().describe("Diretório de trabalho sugerido") },
  _meta: {
    ui: { resourceUri: APP_URI },
    "com.google.antigravity/ui": { entrypoints: [{ type: "aux_pane", title: "Claude Code" }, { type: "global", title: "Claude Code" }] },
  },
}, async ({ sessionId, cwd }) => {
  const s = sessionId ? manager.find(sessionId) : undefined;
  return ok(s ? `Painel do Claude Code aberto na sessão ${s.id} (${s.title}).` : "Painel do Claude Code aberto.", { sessionId: s?.id ?? null, cwd: cwd ?? null });
});

server.registerTool("claude_code_run", {
  title: "Delegar ao Claude Code",
  description:
    "Delega uma tarefa de programação ao Claude Code (agente da Anthropic rodando localmente com o login do usuário). " +
    "Ele pode ler/editar arquivos e rodar comandos no diretório informado. Bloqueia até o turno terminar (ou timeout) e devolve a resposta final e o sessionId, " +
    "que pode ser passado de novo para continuar a mesma conversa. Pedidos de permissão aparecem no painel do Claude Code (open_claude_code).",
  inputSchema: {
    prompt: z.string().describe("Instrução completa para o Claude Code"),
    cwd: z.string().optional().describe("Diretório de trabalho absoluto (padrão: workspace ativo)"),
    model: z.string().optional().describe("Modelo: default, opus, sonnet, haiku ou um ID completo"),
    sessionId: z.string().optional().describe("Continua uma sessão anterior desta ferramenta"),
    permissionMode: z.enum(PERMISSION_MODES).optional().describe("Padrão: acceptEdits (edita arquivos sem perguntar; comandos pedem aprovação no painel)"),
    timeoutSec: z.number().int().min(10).max(3600).optional().describe("Tempo máximo de espera (padrão 600)"),
  },
}, async ({ prompt, cwd, model, sessionId, permissionMode, timeoutSec }) => {
  try {
    let s = sessionId ? manager.find(sessionId) : undefined;
    if (s && (s.status === "closed" || s.status === "error")) s = undefined;
    if (!s) s = manager.create({ cwd: await defaultCwd(cwd), model: model ?? settings.model, permissionMode: permissionMode ?? "acceptEdits" });
    else if (model && model !== s.model) await s.setModel(model);
    const wait = s.waitForTurn((timeoutSec ?? 600) * 1000);
    s.send(prompt);
    const r = await wait;
    const meta = { sessionId: s.id, sdkSessionId: s.sdkSessionId, model: s.model, cwd: s.cwd, status: s.status, totalCostUsd: s.totalCostUsd };
    if (r.timedOut) return ok(`O Claude Code ainda está trabalhando (status: ${s.status}). Acompanhe/aprove no painel com open_claude_code({sessionId: "${s.id}"}).\n${JSON.stringify(meta)}`, meta);
    return ok(`${r.ok ? "" : "[Turno terminou com erro]\n"}${r.text ?? "(sem resposta de texto)"}\n\n---\n${JSON.stringify(meta)}`, { ...meta, result: r.text ?? null, ok: r.ok });
  } catch (e) { return fail(e); }
});

// ---------- app-only tools
appTool("app_state", "Estado inicial do app", { cwd: z.string().optional() }, async ({ cwd }) => {
  const dc = await defaultCwd(cwd);
  return ok("state", { models: manager.models, sessions: manager.list(), defaultCwd: dc, roots: rootsCache, settings, permissionModes: PERMISSION_MODES });
});

appTool("app_refresh_models", "Atualiza a lista de modelos", { cwd: z.string().optional() }, async ({ cwd }) =>
  ok("models", { models: await manager.refreshModels(await defaultCwd(cwd)) }));

appTool("app_new_session", "Cria uma sessão", {
  cwd: z.string().optional(), model: z.string().optional(), permissionMode: z.enum(PERMISSION_MODES).optional(),
  resumeSdkSessionId: z.string().optional(), effort: z.enum(["low", "medium", "high", "max"]).optional(),
}, async ({ cwd, model, permissionMode, resumeSdkSessionId, effort }) => {
  if (resumeSdkSessionId) {
    const existing = manager.findBySdkId(resumeSdkSessionId);
    if (existing) return ok("existing", { session: existing.summary() });
  }
  const dir = await defaultCwd(cwd);
  if (cwd && !existsSync(cwd)) throw new Error(`Diretório não existe: ${cwd}`);
  const m = model ?? settings.model, pm = permissionMode ?? settings.permissionMode;
  const s = manager.create({ cwd: dir, model: m, permissionMode: pm, resume: resumeSdkSessionId, effort });
  if (resumeSdkSessionId) {
    try {
      const hist = await historyEvents(resumeSdkSessionId, dir);
      for (const e of hist) s.push(e);
      const firstUser = hist.find((e) => e.kind === "user");
      if (firstUser && firstUser.kind === "user") s.title = firstUser.text.slice(0, 80);
      s.push({ kind: "info", text: "— sessão retomada —" });
    } catch (e) { s.push({ kind: "info", text: `Não foi possível carregar o histórico: ${errMsg(e)}` }); }
  }
  await saveSettings({ model: m, permissionMode: pm, cwd: dir });
  return ok("created", { session: s.summary() });
});

appTool("app_send", "Envia mensagem", { sessionId: z.string(), text: z.string().min(1) }, async ({ sessionId, text }) => {
  const s = manager.get(sessionId); s.send(text); return ok("sent", { session: s.summary() });
});

appTool("app_poll", "Busca eventos novos (long-poll)", { sessionId: z.string(), since: z.number().int(), waitMs: z.number().int().min(0).max(25000).optional() },
  async ({ sessionId, since, waitMs }) => {
    const s = manager.get(sessionId);
    const events = await s.poll(since, waitMs ?? 15000);
    return ok(`${events.length} eventos`, { events, session: s.summary() });
  });

appTool("app_interrupt", "Interrompe o turno", { sessionId: z.string() }, async ({ sessionId }) => {
  await manager.get(sessionId).interrupt(); return ok("interrupted");
});

appTool("app_set_model", "Troca o modelo", { sessionId: z.string().optional(), model: z.string() }, async ({ sessionId, model }) => {
  if (sessionId) await manager.get(sessionId).setModel(model);
  await saveSettings({ model }); return ok("ok", { model });
});

appTool("app_set_permission_mode", "Troca o modo de permissão", { sessionId: z.string().optional(), mode: z.enum(PERMISSION_MODES) }, async ({ sessionId, mode }) => {
  if (sessionId) await manager.get(sessionId).setPermissionMode(mode);
  await saveSettings({ permissionMode: mode }); return ok("ok", { mode });
});

appTool("app_permission_reply", "Responde a um pedido de permissão", {
  sessionId: z.string(), reqId: z.string(), allow: z.boolean(), always: z.boolean().optional(), message: z.string().optional(),
}, async ({ sessionId, reqId, allow, always, message }) => {
  manager.get(sessionId).replyPermission(reqId, allow, always, message); return ok("ok");
});

appTool("app_close_session", "Encerra uma sessão", { sessionId: z.string() }, async ({ sessionId }) => {
  manager.remove(sessionId); return ok("closed", { sessions: manager.list() });
});

appTool("app_past_sessions", "Lista sessões salvas do Claude Code para o diretório", { cwd: z.string().optional() }, async ({ cwd }) =>
  ok("past", { past: await pastSessions(await defaultCwd(cwd)) }));

appTool("app_list_sessions", "Lista sessões ativas", {}, async () => ok("sessions", { sessions: manager.list() }));

// ---------- boot
await loadSettings();
const transport = new StdioServerTransport();
await server.connect(transport);
const shutdown = () => { manager.closeAll(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("close", shutdown);
