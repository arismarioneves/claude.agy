import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { marked } from "marked";
import DOMPurify from "dompurify";

// ---------- types (mirror of server UiEvent)
type Ev = { seq: number; ts: number; kind: string; [k: string]: any };
type Summary = { id: string; sdkSessionId?: string; title: string; model: string; cwd: string; permissionMode: string; status: string; totalCostUsd: number; pendingPermissions: number };
type ModelInfo = { value: string; displayName: string; description: string };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const log = $("log"), input = $<HTMLTextAreaElement>("input"), sendBtn = $<HTMLButtonElement>("sendBtn"), stopBtn = $<HTMLButtonElement>("stopBtn");
const sessionSel = $<HTMLSelectElement>("sessionSel"), modelSel = $<HTMLSelectElement>("modelSel"), permSel = $<HTMLSelectElement>("permSel");
const cwdInput = $<HTMLInputElement>("cwdInput"), statusEl = $("status"), costEl = $("cost"), historyEl = $("history");

const PERM_LABELS: Record<string, string> = {
  default: "Perguntar", acceptEdits: "Aceitar edições", plan: "Planejar (só leitura)", auto: "Automático", bypassPermissions: "Sem perguntas ⚠",
};

const app = new App({ name: "Claude Code", version: __VERSION__ }, {});
let current: Summary | null = null;
let since = 0;
let pollToken = 0;
let models: ModelInfo[] = [];
let requestedSessionId: string | null = null;
let requestedCwd: string | null = null;
let liveEl: HTMLElement | null = null;
let liveText = "";
const toolEls = new Map<string, HTMLDetailsElement>();
const permEls = new Map<string, HTMLElement>();

// ---------- server calls
async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await app.callServerTool({ name, arguments: args });
  const text = (r.content as any[])?.map((c) => c.text).join("\n");
  if (r.isError) throw new Error(text || `Falha em ${name}`);
  return (r.structuredContent ?? {}) as T;
}

// ---------- rendering helpers
function md(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: false }) as string);
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function atBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 60; }
function append(node: HTMLElement) {
  const stick = atBottom();
  log.querySelector(".empty")?.remove();
  log.appendChild(node);
  if (stick) log.scrollTop = log.scrollHeight;
}
function fileLink(p: string): HTMLElement {
  const a = el("a", "file", p);
  a.title = "Abrir no Antigravity";
  a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openFile(p); };
  return a;
}
async function openFile(p: string) {
  const uri = "file:///" + p.replace(/\\/g, "/").replace(/^\/+/, "");
  try {
    const r: any = await (app as any).request({ method: "com.google.antigravity/toggle-aux-pane", params: { tabType: "fileView", uri } }, { parse: (x: any) => x } as any);
    if (r?.isError) throw new Error();
  } catch {
    try { await app.openLink({ url: uri }); } catch { /* ignore */ }
  }
}

function toolArg(name: string, inp: any): { text: string; file?: string } {
  if (!inp || typeof inp !== "object") return { text: "" };
  const file = inp.file_path || inp.notebook_path || inp.path;
  if (name === "Bash" || name === "PowerShell") return { text: inp.command ?? "" };
  if (typeof file === "string" && ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"].includes(name)) return { text: file, file };
  if (inp.pattern) return { text: `${inp.pattern}${inp.path ? "  em " + inp.path : ""}` };
  if (inp.url) return { text: inp.url };
  if (inp.query) return { text: inp.query };
  if (inp.description) return { text: inp.description };
  if (name === "TodoWrite" && Array.isArray(inp.todos)) return { text: `${inp.todos.length} itens` };
  const s = JSON.stringify(inp);
  return { text: s.length > 120 ? s.slice(0, 120) + "…" : s };
}
function toolBody(name: string, inp: any): HTMLElement {
  const body = el("div", "body");
  if ((name === "Edit" || name === "MultiEdit") && inp) {
    const edits = name === "MultiEdit" ? inp.edits ?? [] : [inp];
    for (const ed of edits) {
      for (const l of String(ed.old_string ?? "").split("\n")) body.appendChild(el("div", "diff-del", "- " + l));
      for (const l of String(ed.new_string ?? "").split("\n")) body.appendChild(el("div", "diff-add", "+ " + l));
      body.appendChild(el("div", "", " "));
    }
  } else if (name === "Write" && inp) {
    body.textContent = String(inp.content ?? "").slice(0, 6000);
  } else if (name === "TodoWrite" && Array.isArray(inp?.todos)) {
    body.textContent = inp.todos.map((t: any) => `${t.status === "completed" ? "☑" : t.status === "in_progress" ? "◐" : "☐"} ${t.content}`).join("\n");
  } else {
    body.textContent = JSON.stringify(inp, null, 2);
  }
  return body;
}

// ---------- event rendering
function finishLive(finalText?: string) {
  if (!liveEl) return false;
  liveEl.innerHTML = md(finalText ?? liveText);
  liveEl = null; liveText = "";
  return true;
}
let liveRaf = 0;
function render(ev: Ev) {
  switch (ev.kind) {
    case "user": finishLive(); append(el("div", "msg user", ev.text)); break;
    case "delta": {
      if (!liveEl) { liveEl = el("div", "msg assistant"); append(liveEl); }
      liveText += ev.text;
      if (!liveRaf) liveRaf = requestAnimationFrame(() => {
        liveRaf = 0;
        if (liveEl) { const stick = atBottom(); liveEl.innerHTML = md(liveText); if (stick) log.scrollTop = log.scrollHeight; }
      });
      break;
    }
    case "assistant_text": {
      if (!finishLive(ev.text)) { const d = el("div", "msg assistant"); d.innerHTML = md(ev.text); append(d); }
      break;
    }
    case "thinking": {
      finishLive();
      const d = el("details", "thinking");
      d.appendChild(el("summary", "", "💭 Raciocínio"));
      d.appendChild(el("div", "body", ev.text));
      append(d);
      break;
    }
    case "tool_use": {
      finishLive();
      const d = el("details", "tool");
      const s = el("summary");
      const arg = toolArg(ev.name, ev.input);
      s.append(el("span", "", "🔧"), el("span", "name", ev.name));
      const argEl = el("span", "arg");
      if (arg.file) argEl.appendChild(fileLink(arg.file)); else argEl.textContent = arg.text;
      argEl.title = arg.text;
      s.append(argEl, el("span", "st", "…"));
      d.append(s, toolBody(ev.name, ev.input));
      toolEls.set(ev.id, d);
      append(d);
      break;
    }
    case "tool_result": {
      const d = toolEls.get(ev.toolUseId);
      if (!d) break;
      d.classList.add(ev.isError ? "err" : "done");
      (d.querySelector(".st") as HTMLElement).textContent = ev.isError ? "erro" : "✓";
      if (ev.text) {
        const r = el("div", "body", ev.text);
        if (ev.isError) r.style.color = "var(--danger)";
        d.appendChild(r);
      }
      break;
    }
    case "permission": renderPermission(ev); break;
    case "permission_resolved": {
      const p = permEls.get(ev.reqId);
      if (p) {
        p.classList.add("resolved");
        p.querySelector(".btns")?.replaceChildren(el("span", "", ev.allow ? "✓ Permitido" : "✕ Negado"));
      }
      break;
    }
    case "system": {
      if (!cwdInput.matches(":focus")) cwdInput.value = ev.cwd;
      append(el("div", "msg info", `Sessão iniciada · ${ev.model} · ${ev.cwd}`));
      break;
    }
    case "result": {
      finishLive();
      const secs = (ev.durationMs / 1000).toFixed(1);
      const r = el("div", "result" + (ev.ok ? "" : " err"),
        `${ev.ok ? "✓" : "✕ " + ev.subtype} · ${secs}s · ${ev.turns} turno(s) · US$ ${Number(ev.costUsd || 0).toFixed(4)}`);
      append(r);
      break;
    }
    case "error": finishLive(); append(el("div", "msg error", ev.message)); break;
    case "info": append(el("div", "msg info", ev.text)); break;
  }
}

function renderPermission(ev: Ev) {
  finishLive();
  const box = el("div", "perm");
  box.appendChild(el("div", "title", ev.title || `Claude quer usar: ${ev.toolName}`));
  if (ev.description) box.appendChild(el("div", "desc", ev.description));
  const arg = toolArg(ev.toolName, ev.input);
  const pre = el("pre", "", ev.toolName === "Bash" || ev.toolName === "PowerShell" ? arg.text : JSON.stringify(ev.input, null, 2));
  box.appendChild(pre);
  const btns = el("div", "btns");
  const reply = async (allow: boolean, always = false) => {
    btns.querySelectorAll("button").forEach((b) => ((b as HTMLButtonElement).disabled = true));
    try { await call("app_permission_reply", { sessionId: current!.id, reqId: ev.reqId, allow, always }); }
    catch (e) { append(el("div", "msg error", String((e as Error).message))); btns.querySelectorAll("button").forEach((b) => ((b as HTMLButtonElement).disabled = false)); }
  };
  const allow = el("button", "", "Permitir"); allow.onclick = () => reply(true);
  btns.appendChild(allow);
  if (ev.canAlways) { const a = el("button", "secondary", "Sempre permitir"); a.onclick = () => reply(true, true); btns.appendChild(a); }
  const deny = el("button", "danger", "Negar"); deny.onclick = () => reply(false);
  btns.appendChild(deny);
  box.appendChild(btns);
  permEls.set(ev.reqId, box);
  append(box);
}

// ---------- status / controls
function setStatus(s: Summary | null) {
  const st = s?.status ?? "";
  const label: Record<string, string> = { starting: "Iniciando…", idle: "Pronto", running: "Trabalhando…", awaiting_permission: "Aguardando permissão", closed: "Encerrada", error: "Erro" };
  statusEl.textContent = s ? label[st] ?? st : "";
  statusEl.className = "status" + (st === "running" || st === "starting" ? " running" : st === "awaiting_permission" ? " awaiting" : "");
  const busy = st === "running" || st === "awaiting_permission";
  stopBtn.classList.toggle("hidden", !busy);
  const dead = st === "closed" || st === "error";
  sendBtn.textContent = !s || dead ? "Nova sessão + enviar" : "Enviar";
  costEl.textContent = s && s.totalCostUsd ? `Total: US$ ${s.totalCostUsd.toFixed(4)}` : "";
  if (s) {
    if (s.model && !modelSel.matches(":focus")) ensureModelOption(s.model);
    if (s.permissionMode && PERM_LABELS[s.permissionMode]) permSel.value = s.permissionMode;
  }
}
function ensureModelOption(v: string) {
  if (![...modelSel.options].some((o) => o.value === v)) modelSel.add(new Option(v, v));
  modelSel.value = v;
}
function fillModels(list: ModelInfo[], selected?: string) {
  models = list;
  modelSel.replaceChildren(...list.map((m) => { const o = new Option(m.displayName || m.value, m.value); o.title = m.description || m.value; return o; }));
  modelSel.add(new Option("Outro (ID)…", "__custom__"));
  if (selected) ensureModelOption(selected);
}
function fillSessions(list: Summary[]) {
  sessionSel.replaceChildren(...list.map((s) => new Option(`${s.status === "running" || s.status === "awaiting_permission" ? "● " : ""}${s.title}`, s.id)));
  if (!list.length) sessionSel.add(new Option("(nenhuma sessão)", ""));
  if (current) sessionSel.value = current.id;
}
async function refreshSessions() {
  const r = await call<{ sessions: Summary[] }>("app_list_sessions");
  fillSessions(r.sessions);
  return r.sessions;
}

function resetLog(msg?: string) {
  log.replaceChildren();
  toolEls.clear(); permEls.clear(); liveEl = null; liveText = "";
  if (msg) { const d = el("div", "empty"); d.innerHTML = msg; log.appendChild(d); }
}

async function selectSession(s: Summary | null) {
  current = s; since = 0; const token = ++pollToken;
  resetLog(s ? "" : "Nenhuma sessão ativa.<br>Escreva abaixo para começar — será usado o modelo e a pasta selecionados.");
  setStatus(s);
  if (s) { sessionSel.value = s.id; cwdInput.value = s.cwd; void pollLoop(token); }
}

async function pollLoop(token: number) {
  while (token === pollToken && current) {
    try {
      const r = await call<{ events: Ev[]; session: Summary }>("app_poll", { sessionId: current.id, since, waitMs: 15000 });
      if (token !== pollToken) return;
      for (const ev of r.events) { render(ev); since = Math.max(since, ev.seq); }
      const statusChanged = current.status !== r.session.status || current.title !== r.session.title;
      current = r.session; setStatus(current);
      if (statusChanged) void refreshSessions();
      if (r.session.status === "closed" || r.session.status === "error") {
        // drain once more then stop
        if (!r.events.length) return;
      }
    } catch (e) {
      if (token !== pollToken) return;
      const m = String((e as Error).message);
      if (/não encontrada/.test(m)) { append(el("div", "msg error", m)); current = null; setStatus(null); void refreshSessions(); return; }
      await new Promise((r) => setTimeout(r, 1500));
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

async function send() {
  const text = input.value.trim();
  if (!text) return;
  sendBtn.disabled = true;
  try {
    let s = current;
    if (!s || s.status === "closed" || s.status === "error") s = await newSession();
    input.value = "";
    await call("app_send", { sessionId: s.id, text });
  } catch (e) {
    append(el("div", "msg error", String((e as Error).message)));
  } finally { sendBtn.disabled = false; input.focus(); }
}

async function toggleHistory() {
  if (!historyEl.classList.contains("hidden")) { historyEl.classList.add("hidden"); return; }
  historyEl.classList.remove("hidden");
  historyEl.replaceChildren(el("div", "muted", "Carregando sessões salvas…"));
  try {
    const r = await call<{ past: Array<{ sdkSessionId: string; title: string; lastModified: number; gitBranch?: string }> }>("app_past_sessions", { cwd: cwdInput.value.trim() || undefined });
    historyEl.replaceChildren();
    if (!r.past.length) historyEl.appendChild(el("div", "muted", "Nenhuma sessão salva para esta pasta."));
    for (const p of r.past) {
      const it = el("div", "item");
      it.append(el("span", "t", p.title), el("span", "muted", new Date(p.lastModified).toLocaleString()));
      it.title = p.sdkSessionId;
      it.onclick = async () => {
        historyEl.classList.add("hidden");
        try { await newSession(p.sdkSessionId); } catch (e) { append(el("div", "msg error", String((e as Error).message))); }
      };
      historyEl.appendChild(it);
    }
  } catch (e) { historyEl.replaceChildren(el("div", "msg error", String((e as Error).message))); }
}

// ---------- wiring
sendBtn.onclick = send;
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
});
stopBtn.onclick = async () => { if (current) try { await call("app_interrupt", { sessionId: current.id }); } catch (e) { append(el("div", "msg error", String((e as Error).message))); } };
$("newBtn").onclick = async () => { await selectSession(null); input.focus(); };
$("histBtn").onclick = toggleHistory;
$("closeBtn").onclick = async () => {
  if (!current) return;
  const r = await call<{ sessions: Summary[] }>("app_close_session", { sessionId: current.id });
  fillSessions(r.sessions);
  await selectSession(r.sessions[0] ?? null);
};
sessionSel.onchange = async () => {
  const sessions = await refreshSessions();
  await selectSession(sessions.find((s) => s.id === sessionSel.value) ?? null);
};
let lastModel = "";
modelSel.onfocus = () => (lastModel = modelSel.value);
modelSel.onchange = async () => {
  let v = modelSel.value;
  if (v === "__custom__") {
    const id = prompt("ID do modelo (ex.: claude-sonnet-5):", "");
    if (!id) { modelSel.value = lastModel; return; }
    v = id.trim(); ensureModelOption(v);
  }
  lastModel = v;
  try { await call("app_set_model", { sessionId: current && current.status !== "closed" ? current.id : undefined, model: v }); }
  catch (e) { append(el("div", "msg error", String((e as Error).message))); }
};
permSel.onchange = async () => {
  if (permSel.value === "bypassPermissions" && !confirm("Sem perguntas: o Claude poderá editar arquivos e executar comandos sem pedir aprovação. Continuar?")) {
    permSel.value = current?.permissionMode ?? "default"; return;
  }
  try { await call("app_set_permission_mode", { sessionId: current && current.status !== "closed" ? current.id : undefined, mode: permSel.value }); }
  catch (e) { append(el("div", "msg error", String((e as Error).message))); }
};

// ---------- host integration
function applyCtx(ctx: any) {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}
app.ontoolinput = ({ arguments: args }: any) => {
  if (args?.sessionId) requestedSessionId = args.sessionId;
  if (args?.cwd) requestedCwd = args.cwd;
};
app.ontoolresult = (result: any) => {
  const sc = result?.structuredContent;
  if (sc?.sessionId && sc.sessionId !== current?.id) {
    requestedSessionId = sc.sessionId;
    refreshSessions().then((list) => { const s = list.find((x) => x.id === sc.sessionId); if (s) void selectSession(s); });
  }
  if (sc?.cwd) requestedCwd = sc.cwd;
};
app.onhostcontextchanged = applyCtx;

async function boot() {
  await app.connect();
  applyCtx(app.getHostContext());
  permSel.replaceChildren(...Object.entries(PERM_LABELS).map(([v, l]) => new Option(l, v)));
  try {
    const st = await call<{ models: ModelInfo[]; sessions: Summary[]; defaultCwd: string; settings: any }>("app_state", { cwd: requestedCwd ?? undefined });
    fillModels(st.models, st.settings?.model);
    permSel.value = st.settings?.permissionMode ?? "default";
    cwdInput.value = requestedCwd ?? st.defaultCwd;
    fillSessions(st.sessions);
    const pick = st.sessions.find((s) => s.id === requestedSessionId) ?? st.sessions.find((s) => s.status !== "closed" && s.status !== "error") ?? null;
    await selectSession(pick);
    if (st.models.length <= 4) {
      call<{ models: ModelInfo[] }>("app_refresh_models", { cwd: cwdInput.value }).then((r) => fillModels(r.models, modelSel.value)).catch(() => {});
    }
  } catch (e) {
    resetLog(`Falha ao conectar no servidor: ${String((e as Error).message)}`);
  }
  input.focus();
}
void boot();
