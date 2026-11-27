import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { marked } from "marked";
import DOMPurify from "dompurify";

// ---------- types (mirror of server UiEvent)
type Ev = { seq: number; ts: number; kind: string; [k: string]: any };
type Summary = { id: string; sdkSessionId?: string; title: string; model: string; cwd: string; permissionMode: string; status: string; totalCostUsd: number; pendingPermissions: number };
type ModelInfo = { value: string; displayName: string; description: string };
type Todo = { content: string; status: string; activeForm?: string };
/** Fields of Claude Code tool inputs this UI reads; anything else is shown as JSON. */
type ToolInput = {
  command?: string; file_path?: string; notebook_path?: string; path?: string; pattern?: string; url?: string; query?: string;
  description?: string; content?: string; old_string?: string; new_string?: string;
  edits?: Array<{ old_string?: string; new_string?: string }>; todos?: Todo[]; skill?: string;
};
type Settings = { model?: string; permissionMode?: string };
/** Antigravity extension request; not part of the SDK's typed request map. */
type HostRequester = { request(req: { method: string; params: unknown }, schema: { parse(x: unknown): unknown }): Promise<{ isError?: boolean } | undefined> };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const log = $("log"), input = $<HTMLTextAreaElement>("input"), sendBtn = $<HTMLButtonElement>("sendBtn"), stopBtn = $<HTMLButtonElement>("stopBtn");
const sessionSel = $<HTMLSelectElement>("sessionSel"), modelSel = $<HTMLSelectElement>("modelSel"), permSel = $<HTMLSelectElement>("permSel");
const cwdInput = $<HTMLInputElement>("cwdInput"), statusEl = $("status"), costEl = $("cost"), historyEl = $("history");
const spinnerEl = $("spinner"), slashMenu = $("slashMenu");

const PERM_LABELS: Record<string, string> = {
  default: "? perguntar antes",
  acceptEdits: "⏵⏵ aceitar edições",
  plan: "⏸ modo plano",
  auto: "⏵ automático",
  bypassPermissions: "⚠ sem perguntas",
};
/** Shift+Tab cycle, as in Claude Code. */
const MODE_CYCLE = ["default", "acceptEdits", "plan"];

const COMMANDS: Array<{ name: string; args?: string; desc: string }> = [
  { name: "/clear", desc: "Nova conversa" },
  { name: "/resume", desc: "Retomar uma sessão salva desta pasta" },
  { name: "/model", args: "[id]", desc: "Trocar o modelo" },
  { name: "/mode", args: "[default|acceptEdits|plan|auto]", desc: "Trocar o modo de permissão" },
  { name: "/cost", desc: "Custo da sessão" },
  { name: "/close", desc: "Encerrar a sessão" },
  { name: "/help", desc: "Atalhos e comandos" },
];

const app = new App({ name: "Claude Code", version: __VERSION__ }, {});
let current: Summary | null = null;
let since = 0;
let pollToken = 0;
let requestedSessionId: string | null = null;
let requestedCwd: string | null = null;
let liveEl: HTMLElement | null = null;
let liveText = "";
const tools = new Map<string, { d: HTMLDetailsElement; name: string; input: ToolInput }>();
const perms = new Map<string, { box: HTMLElement; reply: (allow: boolean, always?: boolean) => void; canAlways: boolean }>();

// ---------- server calls
async function call<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await app.callServerTool({ name, arguments: args });
  const text = r.content?.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  if (r.isError) throw new Error(text || `Falha em ${name}`);
  return (r.structuredContent ?? {}) as T;
}
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- DOM helpers
function md(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: false }) as string);
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
/** Transcript row: gutter glyph + content, the layout of the Claude Code CLI. */
function row(cls: string, gutter: string, content: string | Node = ""): HTMLDivElement {
  const r = el("div", `row ${cls}`);
  const c = el("div", "content");
  if (typeof content === "string") c.textContent = content; else c.appendChild(content);
  r.append(el("span", "gut", gutter), c);
  return r;
}
function atBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 60; }
function append(node: HTMLElement) {
  const stick = atBottom();
  log.appendChild(node);
  if (stick) log.scrollTop = log.scrollHeight;
}
const note = (text: string) => append(row("note", "⎿", text));
const showError = (e: unknown) => append(row("error", "⎿", errText(e)));

function fileLink(p: string): HTMLElement {
  const a = el("a", "file", p);
  a.title = "Abrir no Antigravity";
  a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); void openFile(p); };
  return a;
}
async function openFile(p: string) {
  const uri = "file:///" + p.replace(/\\/g, "/").replace(/^\/+/, "");
  try {
    const r = await (app as unknown as HostRequester).request({ method: "com.google.antigravity/toggle-aux-pane", params: { tabType: "fileView", uri } }, { parse: (x) => x });
    if (r?.isError) throw new Error();
  } catch {
    try { await app.openLink({ url: uri }); } catch { /* no file viewer on this surface */ }
  }
}

// ---------- tool presentation
const lineCount = (t: string) => (t ? t.replace(/\n$/, "").split("\n").length : 0);
const firstLine = (t: string) => t.trim().split("\n")[0]?.slice(0, 200) ?? "";
const TRUNCATED = /caracteres omitidos\)$/;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function toolLabel(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[1]} - ${m[2]} (MCP)` : name === "TodoWrite" ? "Tarefas" : name;
}
function toolArg(name: string, inp: ToolInput | undefined): { text: string; file?: string } {
  if (!inp || typeof inp !== "object") return { text: "" };
  const file = inp.file_path || inp.notebook_path || inp.path;
  if (name === "Bash" || name === "PowerShell") return { text: inp.command ?? "" };
  if (typeof file === "string" && ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"].includes(name)) return { text: file, file };
  if (inp.pattern) return { text: `${inp.pattern}${inp.path ? ` em ${inp.path}` : ""}` };
  if (inp.url) return { text: inp.url };
  if (inp.query) return { text: inp.query };
  if (inp.skill) return { text: inp.skill };
  if (inp.description) return { text: inp.description };
  if (name === "TodoWrite") return { text: "" };
  const s = JSON.stringify(inp);
  return { text: s === "{}" ? "" : s.length > 120 ? s.slice(0, 120) + "…" : s };
}
function editCounts(name: string, inp: ToolInput | undefined) {
  const edits = name === "MultiEdit" ? inp?.edits ?? [] : [inp ?? {}];
  let add = 0, del = 0;
  for (const e of edits) { add += lineCount(String(e.new_string ?? "")); del += lineCount(String(e.old_string ?? "")); }
  return { add, del, edits };
}
function resultSummary(name: string, inp: ToolInput | undefined, text: string, isError: boolean): string {
  if (isError) return firstLine(text) || "Erro";
  const n = lineCount(text), more = TRUNCATED.test(text) ? "+" : "";
  switch (name) {
    case "Read": return `Leu ${n}${more} linhas`;
    case "Write": return `Escreveu ${plural(lineCount(String(inp?.content ?? "")), "linha", "linhas")}`;
    case "Edit": case "MultiEdit": {
      const c = editCounts(name, inp);
      return `${plural(c.add, "adição", "adições")}, ${plural(c.del, "remoção", "remoções")}`;
    }
    case "Grep": case "Glob": return n ? `${plural(n, "resultado", "resultados")}${more}` : "Nenhum resultado";
    case "TodoWrite": return "";
  }
  if (!text.trim()) return "(sem saída)";
  return n > 1 ? `${firstLine(text)} … +${n - 1}${more} linhas` : firstLine(text);
}
function todoList(todos: Todo[]): HTMLElement {
  const box = el("div", "todos");
  for (const t of todos) {
    const st = t.status === "completed" ? "done" : t.status === "in_progress" ? "doing" : "";
    box.appendChild(el("span", st, `${st === "done" ? "☒" : "☐"} ${t.status === "in_progress" ? t.activeForm || t.content : t.content}`));
  }
  return box;
}
function toolInputBody(name: string, inp: ToolInput | undefined): HTMLElement | null {
  const body = el("div", "body");
  if (name === "Edit" || name === "MultiEdit") {
    editCounts(name, inp).edits.forEach((ed, i) => {
      if (i) body.appendChild(el("span", "diff-sep", "⋯"));
      for (const l of String(ed.old_string ?? "").split("\n")) body.appendChild(el("span", "diff-del", `- ${l}`));
      for (const l of String(ed.new_string ?? "").split("\n")) body.appendChild(el("span", "diff-add", `+ ${l}`));
    });
  } else if (name === "Write") {
    for (const l of String(inp?.content ?? "").slice(0, 6000).split("\n")) body.appendChild(el("span", "diff-add", `+ ${l}`));
  } else if (name === "Bash" || name === "PowerShell" || name === "TodoWrite" || name === "Read") {
    return null; // the head / summary already shows everything
  } else {
    body.textContent = JSON.stringify(inp, null, 2);
  }
  return body;
}

// ---------- event rendering
function finishLive(finalText?: string) {
  if (!liveEl) return false;
  liveEl.querySelector(".content")!.innerHTML = md(finalText ?? liveText);
  liveEl = null; liveText = "";
  return true;
}
let liveRaf = 0;
function render(ev: Ev) {
  switch (ev.kind) {
    case "user": finishLive(); append(row("user", ">", ev.text)); break;
    case "delta": {
      if (!liveEl) { liveEl = row("assistant", "●"); append(liveEl); }
      liveText += ev.text;
      if (!liveRaf) liveRaf = requestAnimationFrame(() => {
        liveRaf = 0;
        if (!liveEl) return;
        const stick = atBottom();
        liveEl.querySelector(".content")!.innerHTML = md(liveText);
        if (stick) log.scrollTop = log.scrollHeight;
      });
      break;
    }
    case "assistant_text": {
      if (!finishLive(ev.text)) { const r = row("assistant", "●"); r.querySelector(".content")!.innerHTML = md(ev.text); append(r); }
      break;
    }
    case "thinking": {
      finishLive();
      const d = el("details", "row thinking");
      const s = el("summary");
      s.append(el("span", "gut", "∴"), el("span", "label", "Raciocínio"));
      d.append(s, el("div", "body", ev.text));
      append(d);
      break;
    }
    case "tool_use": renderTool(ev); break;
    case "tool_result": {
      const t = tools.get(ev.toolUseId);
      if (!t) break;
      t.d.classList.remove("running");
      t.d.classList.add(ev.isError ? "err" : "done");
      const sub = t.d.querySelector(".sub") as HTMLElement;
      const summary = resultSummary(t.name, t.input, ev.text ?? "", ev.isError);
      if (summary) sub.textContent = summary; else if (t.name !== "TodoWrite") sub.remove();
      if (ev.text && t.name !== "TodoWrite" && t.name !== "Edit" && t.name !== "MultiEdit" && t.name !== "Write") {
        t.d.appendChild(el("div", "body" + (ev.isError ? " out-err" : ""), ev.text));
      }
      break;
    }
    case "permission": renderPermission(ev); break;
    case "permission_resolved": {
      const p = perms.get(ev.reqId);
      if (!p) break;
      perms.delete(ev.reqId);
      p.box.classList.add("resolved");
      const title = p.box.querySelector(".p-title")?.textContent ?? "";
      p.box.replaceChildren(el("div", `p-done ${ev.allow ? "ok" : "no"}`, `${ev.allow ? "✓ Permitido" : "✕ Negado"} · ${title}`));
      break;
    }
    case "system": {
      if (!cwdInput.matches(":focus")) cwdInput.value = ev.cwd;
      append(row("note", "✻", `sessão iniciada · ${ev.model} · ${ev.cwd}`));
      break;
    }
    case "result": {
      finishLive();
      const secs = (ev.durationMs / 1000).toFixed(1);
      const cost = Number(ev.costUsd || 0).toFixed(4);
      append(row(`result${ev.ok ? "" : " err"}`, "", `${ev.ok ? "✓" : `✕ ${ev.subtype}`} ${secs}s · ${plural(ev.turns, "turno", "turnos")} · US$ ${cost}`));
      break;
    }
    case "error": finishLive(); showError(ev.message); break;
    case "info": note(ev.text); break;
  }
}

function renderTool(ev: Ev) {
  finishLive();
  const d = el("details", "row tool running");
  const s = el("summary");
  const content = el("div", "content");
  const head = el("div", "head");
  const arg = toolArg(ev.name, ev.input);
  head.append(toolLabel(ev.name));
  if (arg.text) {
    const a = el("span", "arg");
    a.append("(", arg.file ? fileLink(arg.file) : arg.text, ")");
    a.title = arg.text;
    head.appendChild(a);
  }
  const sub = el("div", "sub");
  if (ev.name === "TodoWrite" && Array.isArray(ev.input?.todos)) sub.appendChild(todoList(ev.input.todos));
  else sub.textContent = "Executando…";
  content.append(head, sub);
  s.append(el("span", "gut", "●"), content);
  d.appendChild(s);
  const body = toolInputBody(ev.name, ev.input);
  if (body) d.appendChild(body);
  tools.set(ev.id, { d, name: ev.name, input: ev.input });
  append(d);
}

function permTitle(ev: Ev): string {
  if (ev.title) return ev.title;
  switch (ev.toolName) {
    case "Bash": case "PowerShell": return "Comando no terminal";
    case "Edit": case "MultiEdit": return "Editar arquivo";
    case "Write": return "Criar arquivo";
    case "WebFetch": return "Acessar URL";
    default: return `Usar ${toolLabel(ev.toolName)}`;
  }
}
function renderPermission(ev: Ev) {
  finishLive();
  const box = el("div", "perm");
  box.appendChild(el("div", "p-title", permTitle(ev)));
  const arg = toolArg(ev.toolName, ev.input);
  const diff = toolInputBody(ev.toolName, ev.input);
  if ((ev.toolName === "Edit" || ev.toolName === "MultiEdit" || ev.toolName === "Write") && diff) {
    const f = el("div", "p-desc"); if (arg.file) f.appendChild(fileLink(arg.file)); box.append(f, diff);
  } else {
    box.appendChild(el("pre", "", ev.toolName === "Bash" || ev.toolName === "PowerShell" ? arg.text : JSON.stringify(ev.input, null, 2)));
  }
  if (ev.description) box.appendChild(el("div", "p-desc", ev.description));
  box.appendChild(el("div", "p-q", "Deseja prosseguir?"));
  const opts = el("div", "p-opts");
  const buttons: HTMLButtonElement[] = [];
  const reply = async (allow: boolean, always = false) => {
    buttons.forEach((b) => (b.disabled = true));
    try { await call("app_permission_reply", { sessionId: current!.id, reqId: ev.reqId, allow, always }); }
    catch (e) { showError(e); buttons.forEach((b) => (b.disabled = false)); }
  };
  const options: Array<[string, () => void]> = [["Sim", () => reply(true)]];
  if (ev.canAlways) options.push(["Sim, e não perguntar de novo para isto", () => reply(true, true)]);
  options.push(["Não (esc)", () => reply(false)]);
  options.forEach(([label, fn], i) => {
    const b = el("button", "p-opt" + (i === 0 ? " sel" : ""));
    b.append(el("span", "k", `${i + 1}.`), label);
    b.onclick = fn;
    buttons.push(b);
    opts.appendChild(b);
  });
  box.appendChild(opts);
  perms.set(ev.reqId, { box, reply, canAlways: !!ev.canAlways });
  append(box);
}
/** Most recent unanswered permission request (keyboard target). */
function activePerm() { return [...perms.values()].pop(); }

// ---------- spinner (Claude Code style)
const VERBS = ["Pensando", "Ponderando", "Matutando", "Tramando", "Cozinhando", "Forjando", "Lapidando", "Decifrando", "Orquestrando", "Destrinchando", "Conjurando", "Elucubrando"];
const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
let spinTimer = 0, spinStart = 0, spinFrame = 0, spinVerb = "";
function spinTick() {
  const secs = Math.floor((Date.now() - spinStart) / 1000);
  spinnerEl.querySelector(".glyph")!.textContent = FRAMES[spinFrame++ % FRAMES.length];
  spinnerEl.querySelector(".verb")!.textContent = `${current?.status === "starting" ? "Iniciando" : spinVerb}…`;
  spinnerEl.querySelector(".meta")!.textContent = `(${secs}s · esc para interromper)`;
}
function updateSpinner(st: string) {
  const show = st === "running" || st === "starting";
  if (show && !spinTimer) {
    spinStart = Date.now(); spinVerb = VERBS[Math.floor(Math.random() * VERBS.length)];
    spinTimer = window.setInterval(spinTick, 120); spinTick();
  } else if (!show && spinTimer) { clearInterval(spinTimer); spinTimer = 0; }
  spinnerEl.classList.toggle("hidden", !show);
}

// ---------- status / controls
function setMode(mode: string) {
  permSel.value = mode;
  permSel.dataset.mode = mode;
}
function setStatus(s: Summary | null) {
  const st = s?.status ?? "";
  const label: Record<string, string> = { awaiting_permission: "aguardando permissão", closed: "sessão encerrada", error: "erro na sessão" };
  statusEl.textContent = label[st] ?? "";
  statusEl.className = st === "awaiting_permission" ? "warn" : st === "error" ? "err" : "dim";
  updateSpinner(st);
  stopBtn.classList.toggle("hidden", !(st === "running" || st === "awaiting_permission" || st === "starting"));
  costEl.textContent = s?.totalCostUsd ? `US$ ${s.totalCostUsd.toFixed(4)}` : "";
  if (s) {
    if (s.model && !modelSel.matches(":focus")) ensureModelOption(s.model);
    if (s.permissionMode && PERM_LABELS[s.permissionMode]) setMode(s.permissionMode);
  }
}
function ensureModelOption(v: string) {
  if (![...modelSel.options].some((o) => o.value === v)) modelSel.add(new Option(v, v), modelSel.options.length - 1);
  modelSel.value = v;
}
function fillModels(list: ModelInfo[], selected?: string) {
  modelSel.replaceChildren(...list.map((m) => { const o = new Option(m.displayName || m.value, m.value); o.title = m.description || m.value; return o; }));
  modelSel.add(new Option("Outro (ID)…", "__custom__"));
  if (selected) ensureModelOption(selected);
}
function fillSessions(list: Summary[]) {
  sessionSel.replaceChildren(...list.map((s) => new Option(`${s.status === "running" || s.status === "awaiting_permission" ? "● " : ""}${s.title}`, s.id)));
  if (!list.length) sessionSel.add(new Option("nova conversa", ""));
  if (current) sessionSel.value = current.id;
}
async function refreshSessions() {
  const r = await call<{ sessions: Summary[] }>("app_list_sessions");
  fillSessions(r.sessions);
  return r.sessions;
}

function welcome(cwd: string): HTMLElement {
  const w = el("div", "welcome");
  const t = el("div", "w-title");
  t.append(el("span", "star", "✻"), " Bem-vindo ao Claude Code");
  w.append(t, el("div", "dim", "/help para ajuda · /model para trocar o modelo"), el("div", "w-cwd", `cwd: ${cwd}`));
  return w;
}
function tips(): HTMLElement {
  const t = el("div", "tips");
  t.innerHTML = "<b>Enter</b> envia · <b>Shift+Enter</b> nova linha · <b>Shift+Tab</b> modo de permissão · <b>Esc</b> interrompe";
  return t;
}
function resetLog(cwd: string) {
  log.replaceChildren(welcome(cwd), tips());
  tools.clear(); perms.clear(); liveEl = null; liveText = "";
}

async function selectSession(s: Summary | null) {
  current = s; since = 0; const token = ++pollToken;
  resetLog(s?.cwd ?? cwdInput.value);
  setStatus(s);
  sessionSel.value = s?.id ?? "";
  if (s) { cwdInput.value = s.cwd; void pollLoop(token); }
}

async function pollLoop(token: number) {
  while (token === pollToken && current) {
    try {
      const r = await call<{ events: Ev[]; session: Summary }>("app_poll", { sessionId: current.id, since, waitMs: 15000 });
      if (token !== pollToken) return;
      for (const ev of r.events) { render(ev); since = Math.max(since, ev.seq); }
      const changed = current.status !== r.session.status || current.title !== r.session.title;
      current = r.session; setStatus(current);
      if (changed) void refreshSessions();
      if ((r.session.status === "closed" || r.session.status === "error") && !r.events.length) return;
    } catch (e) {
      if (token !== pollToken) return;
      if (/não encontrada/.test(errText(e))) { showError(e); current = null; setStatus(null); void refreshSessions(); return; }
      await new Promise((res) => setTimeout(res, 1500));
    }
  }
}

async function newSession(resumeSdkSessionId?: string): Promise<Summary> {
  const model = modelSel.value === "__custom__" ? undefined : modelSel.value;
  const r = await call<{ session: Summary }>("app_new_session", {
    cwd: cwdInput.value.trim() || undefined, model, permissionMode: permSel.value, resumeSdkSessionId,
  });
  await refreshSessions();
  await selectSession(r.session);
  return r.session;
}

const liveSessionId = () => (current && current.status !== "closed" && current.status !== "error" ? current.id : undefined);

async function changeModel(v: string) {
  ensureModelOption(v);
  try { await call("app_set_model", { sessionId: liveSessionId(), model: v }); note(`modelo: ${v}`); }
  catch (e) { showError(e); }
}
async function changeMode(mode: string) {
  const prev = current?.permissionMode ?? permSel.dataset.mode ?? "default";
  if (mode === "bypassPermissions" && !confirm("Sem perguntas: o Claude poderá editar arquivos e executar comandos sem pedir aprovação. Continuar?")) { setMode(prev); return; }
  setMode(mode);
  try { await call("app_set_permission_mode", { sessionId: liveSessionId(), mode }); }
  catch (e) { setMode(prev); showError(e); }
}
async function interrupt() {
  if (current) try { await call("app_interrupt", { sessionId: current.id }); } catch (e) { showError(e); }
}
async function closeSession() {
  if (!current) return;
  const r = await call<{ sessions: Summary[] }>("app_close_session", { sessionId: current.id });
  fillSessions(r.sessions);
  await selectSession(r.sessions.find((s) => s.status !== "closed" && s.status !== "error") ?? null);
}

async function runCommand(line: string) {
  const [cmd, ...rest] = line.split(/\s+/);
  const arg = rest.join(" ").trim();
  switch (cmd) {
    case "/clear": case "/new": await selectSession(null); break;
    case "/resume": await toggleHistory(true); break;
    case "/model":
      if (arg) await changeModel(arg);
      else { modelSel.focus(); try { modelSel.showPicker(); } catch { /* not supported */ } }
      break;
    case "/mode":
      if (PERM_LABELS[arg]) await changeMode(arg);
      else note(`modos: ${Object.keys(PERM_LABELS).join(", ")}`);
      break;
    case "/cost": note(current ? `custo da sessão: US$ ${current.totalCostUsd.toFixed(4)}` : "nenhuma sessão ativa"); break;
    case "/close": await closeSession(); break;
    case "/help":
      note(COMMANDS.map((c) => `${(c.name + (c.args ? " " + c.args : "")).padEnd(42)} ${c.desc}`).join("\n") +
        "\n\nEnter envia · Shift+Enter nova linha · Shift+Tab alterna o modo · Esc interrompe ou nega a permissão pendente · 1/2/3 responde à permissão");
      break;
    default: note(`comando desconhecido: ${cmd} (digite /help)`);
  }
}

async function send() {
  const text = input.value.trim();
  if (!text) return;
  input.value = ""; autosize(); hideSlash();
  if (text.startsWith("/")) { try { await runCommand(text); } catch (e) { showError(e); } return; }
  sendBtn.disabled = true;
  try {
    let s = current;
    if (!s || s.status === "closed" || s.status === "error") s = await newSession();
    await call("app_send", { sessionId: s.id, text });
  } catch (e) {
    input.value = text; autosize();
    showError(e);
  } finally { sendBtn.disabled = false; input.focus(); }
}

async function toggleHistory(forceOpen = false) {
  if (!forceOpen && !historyEl.classList.contains("hidden")) { historyEl.classList.add("hidden"); return; }
  historyEl.classList.remove("hidden");
  historyEl.replaceChildren(el("div", "empty-note", "carregando sessões salvas…"));
  try {
    const r = await call<{ past: Array<{ sdkSessionId: string; title: string; lastModified: number }> }>("app_past_sessions", { cwd: cwdInput.value.trim() || undefined });
    historyEl.replaceChildren();
    if (!r.past.length) historyEl.appendChild(el("div", "empty-note", "nenhuma sessão salva para esta pasta"));
    for (const p of r.past) {
      const it = el("div", "item");
      it.append(el("span", "t", p.title), el("span", "dim", new Date(p.lastModified).toLocaleString()));
      it.title = p.sdkSessionId;
      it.onclick = async () => {
        historyEl.classList.add("hidden");
        try { await newSession(p.sdkSessionId); } catch (e) { showError(e); }
      };
      historyEl.appendChild(it);
    }
  } catch (e) { historyEl.replaceChildren(el("div", "empty-note", errText(e))); }
}

// ---------- slash menu
let slashIdx = 0;
function slashMatches() {
  const v = input.value;
  return /^\/\S*$/.test(v) ? COMMANDS.filter((c) => c.name.startsWith(v)) : [];
}
function hideSlash() { slashMenu.classList.add("hidden"); }
function renderSlash() {
  const list = slashMatches();
  if (!list.length) return hideSlash();
  slashIdx = Math.min(slashIdx, list.length - 1);
  slashMenu.replaceChildren(...list.map((c, i) => {
    const it = el("div", "cmd" + (i === slashIdx ? " sel" : ""));
    it.append(el("span", "n", c.name + (c.args ? ` ${c.args}` : "")), el("span", "d", c.desc));
    it.onmousedown = (e) => { e.preventDefault(); completeSlash(c); };
    return it;
  }));
  slashMenu.classList.remove("hidden");
}
function completeSlash(c: (typeof COMMANDS)[number]) {
  hideSlash();
  if (c.args) { input.value = c.name + " "; input.focus(); }
  else { input.value = c.name; void send(); }
}

function autosize() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, window.innerHeight * 0.4)}px`;
}

// ---------- wiring
sendBtn.onclick = () => void send();
stopBtn.onclick = () => void interrupt();
input.addEventListener("input", () => { autosize(); slashIdx = 0; renderSlash(); });
input.addEventListener("keydown", (e) => {
  const menu = !slashMenu.classList.contains("hidden") ? slashMatches() : [];
  if (menu.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    slashIdx = (slashIdx + (e.key === "ArrowDown" ? 1 : menu.length - 1)) % menu.length;
    return renderSlash();
  }
  if (menu.length && (e.key === "Tab" || (e.key === "Enter" && input.value !== menu[slashIdx].name))) {
    e.preventDefault();
    return completeSlash(menu[slashIdx]);
  }
  if (e.key === "Tab" && e.shiftKey) {
    e.preventDefault();
    const i = MODE_CYCLE.indexOf(permSel.value);
    return void changeMode(MODE_CYCLE[(i + 1) % MODE_CYCLE.length]);
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
});
document.addEventListener("keydown", (e) => {
  const p = activePerm();
  const typing = e.target === input && input.value !== "";
  if (p && !typing && /^[1-3]$/.test(e.key)) {
    const choice = Number(e.key);
    const yesAlways = p.canAlways ? 2 : 0, no = p.canAlways ? 3 : 2;
    if (choice === 1) { e.preventDefault(); p.reply(true); }
    else if (choice === yesAlways) { e.preventDefault(); p.reply(true, true); }
    else if (choice === no) { e.preventDefault(); p.reply(false); }
    return;
  }
  if (e.key !== "Escape") return;
  if (!slashMenu.classList.contains("hidden")) return hideSlash();
  if (!historyEl.classList.contains("hidden")) return historyEl.classList.add("hidden");
  if (p) return p.reply(false);
  if (current && (current.status === "running" || current.status === "starting")) void interrupt();
});
$("newBtn").onclick = async () => { await selectSession(null); input.focus(); };
$("histBtn").onclick = () => void toggleHistory();
$("closeBtn").onclick = () => void closeSession().catch(showError);
sessionSel.onchange = async () => {
  const sessions = await refreshSessions();
  await selectSession(sessions.find((s) => s.id === sessionSel.value) ?? null);
};
let lastModel = "";
modelSel.onfocus = () => (lastModel = modelSel.value);
modelSel.onchange = async () => {
  let v = modelSel.value;
  if (v === "__custom__") {
    const id = prompt("ID do modelo (ex.: claude-sonnet-5):", "")?.trim();
    if (!id) { modelSel.value = lastModel; return; }
    v = id;
  }
  lastModel = v;
  await changeModel(v);
};
permSel.onchange = () => void changeMode(permSel.value);

// ---------- host integration
function applyCtx(ctx: McpUiHostContext | undefined) {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}
app.ontoolinput = ({ arguments: args }) => {
  if (typeof args?.sessionId === "string") requestedSessionId = args.sessionId;
  if (typeof args?.cwd === "string") requestedCwd = args.cwd;
};
app.ontoolresult = (result) => {
  // The SDK types structuredContent as `{}`; it is a JSON object keyed by our server.
  const sc = (result.structuredContent ?? {}) as Record<string, unknown>;
  const sid = sc.sessionId;
  if (typeof sid === "string" && sid !== current?.id) {
    requestedSessionId = sid;
    refreshSessions().then((list) => { const s = list.find((x) => x.id === sid); if (s) void selectSession(s); });
  }
  if (typeof sc.cwd === "string") requestedCwd = sc.cwd;
};
app.onhostcontextchanged = applyCtx;

async function boot() {
  $("brand").title = `Claude Code via Claude Agent SDK · claude.agy v${__VERSION__}`;
  permSel.replaceChildren(...Object.entries(PERM_LABELS).map(([v, l]) => new Option(l, v)));
  log.replaceChildren(row("note", "✻", "conectando…"));
  await app.connect();
  applyCtx(app.getHostContext());
  try {
    const st = await call<{ models: ModelInfo[]; sessions: Summary[]; defaultCwd: string; settings?: Settings }>("app_state", { cwd: requestedCwd ?? undefined });
    fillModels(st.models, st.settings?.model);
    setMode(st.settings?.permissionMode ?? "default");
    cwdInput.value = requestedCwd ?? st.defaultCwd;
    fillSessions(st.sessions);
    const pick = st.sessions.find((s) => s.id === requestedSessionId) ?? st.sessions.find((s) => s.status !== "closed" && s.status !== "error") ?? null;
    await selectSession(pick);
    if (st.models.length <= 4) {
      call<{ models: ModelInfo[] }>("app_refresh_models", { cwd: cwdInput.value }).then((r) => fillModels(r.models, modelSel.value)).catch(() => {});
    }
  } catch (e) {
    log.replaceChildren(row("error", "⎿", `Falha ao conectar no servidor: ${errText(e)}`));
  }
  input.focus();
}
void boot();
