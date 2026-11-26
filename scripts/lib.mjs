// Shared paths and checks for install.mjs and doctor.mjs.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Install home: runtime copy (dist + production node_modules) outside the repo. */
export const HOME = path.resolve(process.env.CLAUDE_AGY_HOME || path.join(os.homedir(), ".claude.agy"));
export const SERVER = path.join(HOME, "dist", "server.js");
export const PLUGIN_DIR = path.join(os.homedir(), ".gemini", "config", "plugins", "claude-code");
/** Antigravity namespaces plugin servers as <plugin>_<server>. */
export const SERVER_NAME = "claude-code_claude-code";
export const MIN_NODE = 20;

export const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
export const slash = (p) => p.split(path.sep).join("/");
export const nodeMajor = () => Number(process.versions.node.split(".")[0]);

/** Runs npm with fixed arguments; throws on failure. */
export function npm(args, cwd) {
  const r = spawnSync(`npm ${args}`, { cwd, stdio: "inherit", shell: true });
  if (r.status !== 0) throw new Error(`npm ${args} falhou (código ${r.status}) em ${cwd}`);
}

/** Claude Code binary shipped with the Agent SDK inside the install home. */
export function claudeBin() {
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  const p = path.join(HOME, "node_modules", "@anthropic-ai", `claude-agent-sdk-${process.platform}-${process.arch}`, exe);
  return existsSync(p) ? p : null;
}

export function claudeVersion(bin) {
  const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** `claude auth status` JSON, or null when it can't be read. */
export function authStatus(bin) {
  const r = spawnSync(bin, ["auth", "status"], { encoding: "utf8", timeout: 30_000 });
  try { return JSON.parse(r.stdout); } catch { return null; }
}

export function login(bin) {
  return spawnSync(bin, ["auth", "login"], { stdio: "inherit" }).status === 0;
}

/**
 * Stops processes running from the install home (MCP server + its claude.exe
 * children) so node_modules can be replaced. Returns the number stopped.
 */
export function stopRunning() {
  if (process.platform !== "win32") return 0;
  const needle = (HOME + path.sep).toLowerCase().replace(/'/g, "''");
  const ps =
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${process.pid} -and ` +
    `(($_.CommandLine + ' ' + $_.ExecutablePath).Replace('/', '\\').ToLower().Contains('${needle}')) } | ` +
    `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $_.ProcessId }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  return r.stdout.split(/\r?\n/).filter((l) => /^\d+$/.test(l.trim())).length;
}

/** Asks the running Antigravity language server to restart the plugin's MCP server. */
export async function refreshServer() {
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!token) return false;
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS || "localhost:5387";
  try {
    const r = await fetch(`http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-codeium-csrf-token": token },
      body: JSON.stringify({ serverName: SERVER_NAME }),
    });
    return r.ok;
  } catch { return false; }
}

/** Starts the installed MCP server over stdio and checks initialize, tools/list and the UI resource. */
export function selfTest(server = SERVER, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [server, `--data=${path.join(os.tmpdir(), "claude-agy-selftest")}`], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = "", stderr = "";
    const out = {};
    const done = (err) => { clearTimeout(timer); p.stdin.end(); p.kill(); err ? reject(err) : resolve(out); };
    const timer = setTimeout(() => done(new Error(`sem resposta em ${timeoutMs / 1000}s. ${stderr.trim()}`)), timeoutMs);
    const send = (o) => p.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", done);
    p.on("exit", (code) => { if (!out.resourceBytes) done(new Error(`servidor saiu (código ${code}). ${stderr.trim()}`)); });
    p.stdout.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
        const m = JSON.parse(buf.slice(0, i));
        if (m.error) return done(new Error(m.error.message));
        if (m.id === 1) {
          out.version = m.result.serverInfo?.version;
          send({ method: "notifications/initialized" });
          send({ id: 2, method: "tools/list" });
        } else if (m.id === 2) {
          out.tools = m.result.tools.map((t) => t.name);
          send({ id: 3, method: "resources/read", params: { uri: "ui://claude-code/app.html" } });
        } else if (m.id === 3) {
          const c = m.result.contents[0];
          if (c.mimeType !== "text/html;profile=mcp-app" || !c.text) return done(new Error(`recurso da UI inválido (${c.mimeType})`));
          out.resourceBytes = c.text.length;
          return done();
        }
      }
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude.agy-selftest", version: pkg.version } } });
  });
}

export const log = {
  step: (s) => console.log(`\n== ${s}`),
  ok: (s) => console.log(`  [ok] ${s}`),
  warn: (s) => console.log(`  [!]  ${s}`),
  fail: (s) => console.log(`  [x]  ${s}`),
  info: (s) => console.log(`       ${s}`),
};
