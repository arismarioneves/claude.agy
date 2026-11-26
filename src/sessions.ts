// Session manager: wraps Claude Agent SDK queries in long-lived sessions whose
// events are buffered so the MCP App (which can only poll) can render them.
import { query, listSessions, getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import type { Query, SDKMessage, SDKUserMessage, PermissionMode, PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";

export type UiEvent = { seq: number; ts: number } & (
  | { kind: "user"; text: string }
  | { kind: "delta"; text: string }
  | { kind: "assistant_text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool_use"; id: string; name: string; input: unknown }
  | { kind: "tool_result"; toolUseId: string; isError: boolean; text: string }
  | { kind: "permission"; reqId: string; toolName: string; title?: string; description?: string; input: unknown; canAlways: boolean }
  | { kind: "permission_resolved"; reqId: string; allow: boolean }
  | { kind: "system"; model: string; cwd: string; sdkSessionId: string; permissionMode: string }
  | { kind: "result"; ok: boolean; subtype: string; text?: string; costUsd: number; durationMs: number; turns: number }
  | { kind: "error"; message: string }
  | { kind: "info"; text: string }
);
type NewEvent = UiEvent extends infer E ? (E extends UiEvent ? Omit<E, "seq" | "ts"> : never) : never;

export type Status = "starting" | "idle" | "running" | "awaiting_permission" | "closed" | "error";

interface PendingPermission {
  resolve: (r: PermissionResult) => void;
  suggestions?: PermissionUpdate[];
  input: Record<string, unknown>;
}

export interface SessionOptions {
  model?: string;
  cwd: string;
  permissionMode?: PermissionMode;
  resume?: string;
  effort?: "low" | "medium" | "high" | "max";
}

const MAX_EVENTS = 5000;
const MAX_TOOL_TEXT = 4000;

export class Session {
  readonly id = randomUUID();
  sdkSessionId?: string;
  model: string;
  cwd: string;
  permissionMode: PermissionMode;
  status: Status = "starting";
  title = "Nova sessão";
  createdAt = Date.now();
  lastResultText?: string;
  totalCostUsd = 0;

  private events: UiEvent[] = [];
  private seq = 0;
  private waiters = new Set<() => void>();
  private inputQueue: SDKUserMessage[] = [];
  private inputWaiter?: () => void;
  private closed = false;
  private q: Query;
  private abort = new AbortController();
  private pending = new Map<string, PendingPermission>();
  private turnWaiters: Array<(text: string | undefined, ok: boolean) => void> = [];

  constructor(opts: SessionOptions, private onModels?: (q: Query) => void) {
    this.model = opts.model || "default";
    this.cwd = opts.cwd;
    this.permissionMode = opts.permissionMode || "default";
    this.q = query({
      prompt: this.inputStream(),
      options: {
        cwd: opts.cwd,
        model: opts.model && opts.model !== "default" ? opts.model : undefined,
        permissionMode: this.permissionMode,
        allowDangerouslySkipPermissions: true,
        resume: opts.resume,
        effort: opts.effort,
        includePartialMessages: true,
        abortController: this.abort,
        settingSources: ["user", "project", "local"],
        systemPrompt: { type: "preset", preset: "claude_code" } as never,
        canUseTool: (toolName, input, o) => this.askPermission(toolName, input, o),
        stderr: (d) => process.stderr.write(`[claude] ${d}`),
      },
    });
    void this.pump();
  }

  // ---- input stream (streaming-input mode keeps the session alive across turns)
  private async *inputStream(): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      const next = this.inputQueue.shift();
      if (next) { yield next; continue; }
      await new Promise<void>((r) => (this.inputWaiter = r));
      this.inputWaiter = undefined;
    }
  }

  send(text: string): void {
    if (this.closed) throw new Error("Sessão encerrada.");
    if (this.events.every((e) => e.kind !== "user")) this.title = text.slice(0, 80);
    this.push({ kind: "user", text });
    this.status = "running";
    this.inputQueue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null } as SDKUserMessage);
    this.inputWaiter?.();
  }

  /** Resolves with the final result text of the next completed turn. */
  waitForTurn(timeoutMs: number): Promise<{ text?: string; ok: boolean; timedOut: boolean }> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.turnWaiters = this.turnWaiters.filter((w) => w !== fn);
        resolve({ ok: false, timedOut: true });
      }, timeoutMs);
      const fn = (text: string | undefined, ok: boolean) => { clearTimeout(t); resolve({ text, ok, timedOut: false }); };
      this.turnWaiters.push(fn);
    });
  }

  // ---- SDK output pump
  private async pump() {
    try {
      for await (const m of this.q) this.handle(m);
      if (!this.closed) this.push({ kind: "info", text: "Sessão finalizada pelo Claude Code." });
      this.status = "closed";
    } catch (err) {
      if (!this.closed) {
        this.status = "error";
        this.push({ kind: "error", message: errMsg(err) });
      }
    } finally {
      this.closed = true;
      this.flushTurnWaiters(undefined, false);
      this.wake();
    }
  }

  private handle(m: SDKMessage) {
    switch (m.type) {
      case "system":
        if (m.subtype === "init") {
          this.sdkSessionId = m.session_id;
          this.model = m.model;
          this.permissionMode = m.permissionMode;
          if (this.status === "starting") this.status = "idle";
          this.push({ kind: "system", model: m.model, cwd: m.cwd, sdkSessionId: m.session_id, permissionMode: m.permissionMode });
          this.onModels?.(this.q);
        }
        break;
      case "stream_event": {
        if (m.parent_tool_use_id) break;
        const ev = m.event as { type: string; delta?: { type: string; text?: string } };
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
          this.push({ kind: "delta", text: ev.delta.text });
        }
        break;
      }
      case "assistant": {
        if (m.parent_tool_use_id) break;
        for (const b of m.message.content) {
          if (b.type === "text") this.push({ kind: "assistant_text", text: b.text });
          else if (b.type === "thinking" && b.thinking) this.push({ kind: "thinking", text: b.thinking });
          else if (b.type === "tool_use") this.push({ kind: "tool_use", id: b.id, name: b.name, input: b.input });
        }
        break;
      }
      case "user": {
        if (m.parent_tool_use_id) break;
        const content = (m.message as { content?: unknown }).content;
        if (Array.isArray(content)) {
          for (const b of content as Array<Record<string, unknown>>) {
            if (b.type === "tool_result") {
              this.push({ kind: "tool_result", toolUseId: String(b.tool_use_id), isError: !!b.is_error, text: toolResultText(b.content) });
            }
          }
        }
        break;
      }
      case "result": {
        const ok = m.subtype === "success" && !m.is_error;
        const text = m.subtype === "success" ? m.result : undefined;
        this.totalCostUsd += m.total_cost_usd || 0;
        this.lastResultText = text;
        this.push({ kind: "result", ok, subtype: m.subtype, text, costUsd: m.total_cost_usd, durationMs: m.duration_ms, turns: m.num_turns });
        if (this.status !== "closed") this.status = "idle";
        this.flushTurnWaiters(text, ok);
        break;
      }
    }
  }

  private flushTurnWaiters(text: string | undefined, ok: boolean) {
    const ws = this.turnWaiters; this.turnWaiters = [];
    for (const w of ws) w(text, ok);
  }

  // ---- permissions
  private askPermission(
    toolName: string,
    input: Record<string, unknown>,
    o: { signal: AbortSignal; suggestions?: PermissionUpdate[]; title?: string; description?: string },
  ): Promise<PermissionResult> {
    const reqId = randomUUID();
    this.status = "awaiting_permission";
    this.push({ kind: "permission", reqId, toolName, title: o.title, description: o.description, input, canAlways: !!o.suggestions?.length });
    return new Promise<PermissionResult>((resolve) => {
      this.pending.set(reqId, { resolve, suggestions: o.suggestions, input });
      o.signal.addEventListener("abort", () => {
        if (this.pending.delete(reqId)) {
          this.push({ kind: "permission_resolved", reqId, allow: false });
          resolve({ behavior: "deny", message: "Cancelado." });
        }
      });
    });
  }

  replyPermission(reqId: string, allow: boolean, always = false, message?: string) {
    const p = this.pending.get(reqId);
    if (!p) throw new Error("Pedido de permissão não encontrado (talvez já respondido).");
    this.pending.delete(reqId);
    this.push({ kind: "permission_resolved", reqId, allow });
    if (this.pending.size === 0 && this.status === "awaiting_permission") this.status = "running";
    p.resolve(allow
      ? { behavior: "allow", updatedInput: p.input, updatedPermissions: always ? p.suggestions : undefined }
      : { behavior: "deny", message: message || "O usuário negou esta ação." });
  }

  // ---- controls
  async interrupt() {
    for (const id of [...this.pending.keys()]) this.replyPermission(id, false, false, "Interrompido pelo usuário.");
    await this.q.interrupt();
  }
  async setModel(model: string) {
    await this.q.setModel(model === "default" ? undefined : model);
    this.model = model;
    this.push({ kind: "info", text: `Modelo alterado para ${model}.` });
  }
  async setPermissionMode(mode: PermissionMode) {
    const r = await this.q.setPermissionMode(mode);
    this.permissionMode = (r as { mode?: PermissionMode } | undefined)?.mode ?? mode;
    this.push({ kind: "info", text: `Modo de permissão: ${this.permissionMode}.` });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const id of [...this.pending.keys()]) this.replyPermission(id, false);
    this.inputWaiter?.();
    this.abort.abort();
    this.status = "closed";
    this.wake();
  }

  // ---- event buffer / long-poll
  push(e: NewEvent) {
    this.events.push({ ...e, seq: ++this.seq, ts: Date.now() } as UiEvent);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.wake();
  }
  private wake() { for (const w of this.waiters) w(); this.waiters.clear(); }

  async poll(since: number, waitMs: number): Promise<UiEvent[]> {
    if (this.seq <= since && !this.closed && waitMs > 0) {
      await new Promise<void>((r) => {
        const done = () => { clearTimeout(t); r(); };
        const t = setTimeout(() => { this.waiters.delete(done); r(); }, waitMs);
        this.waiters.add(done);
      });
    }
    return this.events.filter((e) => e.seq > since);
  }

  summary() {
    return {
      id: this.id, sdkSessionId: this.sdkSessionId, title: this.title, model: this.model, cwd: this.cwd,
      permissionMode: this.permissionMode, status: this.status, createdAt: this.createdAt,
      totalCostUsd: this.totalCostUsd, pendingPermissions: this.pending.size,
    };
  }
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  models: Array<{ value: string; displayName: string; description: string }> = [];

  constructor() {
    this.models = [
      { value: "default", displayName: "Padrão", description: "Modelo padrão da sua conta" },
      { value: "opus", displayName: "Opus", description: "" },
      { value: "sonnet", displayName: "Sonnet", description: "" },
      { value: "haiku", displayName: "Haiku", description: "" },
    ];
  }

  private captureModels = (q: Query) => {
    q.supportedModels().then((ms) => {
      if (ms?.length) this.models = ms.map((m) => ({ value: m.value, displayName: m.displayName, description: m.description }));
    }).catch(() => {});
  };

  create(opts: SessionOptions): Session {
    const s = new Session(opts, this.captureModels);
    this.sessions.set(s.id, s);
    return s;
  }
  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`Sessão ${id} não encontrada (o servidor pode ter reiniciado).`);
    return s;
  }
  find(id: string): Session | undefined { return this.sessions.get(id); }
  findBySdkId(sdkId: string): Session | undefined {
    for (const s of this.sessions.values()) if (s.sdkSessionId === sdkId && s.status !== "closed" && s.status !== "error") return s;
  }
  list() { return [...this.sessions.values()].map((s) => s.summary()).sort((a, b) => b.createdAt - a.createdAt); }
  remove(id: string) { this.sessions.get(id)?.close(); this.sessions.delete(id); }
  closeAll() { for (const s of this.sessions.values()) s.close(); }

  /** Refresh the model list using a throwaway session that never sends a prompt. */
  async refreshModels(cwd: string) {
    const abort = new AbortController();
    const q = query({ prompt: (async function* () { await new Promise(() => {}); })() as AsyncIterable<SDKUserMessage>, options: { cwd, abortController: abort } });
    try {
      const ms = await Promise.race([q.supportedModels(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 30000))]);
      if (ms?.length) this.models = ms.map((m) => ({ value: m.value, displayName: m.displayName, description: m.description }));
    } finally { abort.abort(); }
    return this.models;
  }
}

export async function pastSessions(cwd: string | undefined, limit = 30) {
  const list = await listSessions({ dir: cwd, limit });
  return list.map((s) => ({ sdkSessionId: s.sessionId, title: s.customTitle || s.summary || s.firstPrompt || s.sessionId, lastModified: s.lastModified, cwd: s.cwd, gitBranch: s.gitBranch }));
}

/** Converts stored transcript messages into UI events (best effort). */
export async function historyEvents(sdkSessionId: string, cwd?: string): Promise<NewEvent[]> {
  const msgs = await getSessionMessages(sdkSessionId, { dir: cwd } as never);
  const out: NewEvent[] = [];
  for (const m of msgs) {
    if (m.parent_tool_use_id) continue;
    const content = (m.message as { content?: unknown })?.content;
    if (m.type === "user") {
      if (typeof content === "string") out.push({ kind: "user", text: content });
      else if (Array.isArray(content)) for (const b of content as Array<Record<string, unknown>>) {
        if (b.type === "text" && typeof b.text === "string") out.push({ kind: "user", text: b.text });
        else if (b.type === "tool_result") out.push({ kind: "tool_result", toolUseId: String(b.tool_use_id), isError: !!b.is_error, text: toolResultText(b.content) });
      }
    } else if (m.type === "assistant" && Array.isArray(content)) {
      for (const b of content as Array<Record<string, unknown>>) {
        if (b.type === "text" && typeof b.text === "string") out.push({ kind: "assistant_text", text: b.text });
        else if (b.type === "tool_use") out.push({ kind: "tool_use", id: String(b.id), name: String(b.name), input: b.input });
      }
    }
  }
  return out;
}

function toolResultText(c: unknown): string {
  let s = "";
  if (typeof c === "string") s = c;
  else if (Array.isArray(c)) s = c.map((x) => (x && typeof x === "object" && "text" in x ? String((x as { text: unknown }).text) : x?.type === "image" ? "[imagem]" : "")).join("\n");
  return s.length > MAX_TOOL_TEXT ? s.slice(0, MAX_TOOL_TEXT) + `\n… (${s.length - MAX_TOOL_TEXT} caracteres omitidos)` : s;
}

export function errMsg(e: unknown) { return e instanceof Error ? e.message : String(e); }
