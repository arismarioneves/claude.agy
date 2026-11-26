// Diagnoses an installed claude.agy: Node, files, plugin wiring, Claude login, MCP server.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { HOME, SERVER, PLUGIN_DIR, MIN_NODE, slash, nodeMajor, claudeBin, claudeVersion, authStatus, selfTest, log } from "./lib.mjs";

let failed = 0;
const check = (cond, okMsg, failMsg) => { if (cond) log.ok(okMsg); else { log.fail(failMsg); failed++; } return cond; };

console.log("claude.agy doctor");
check(nodeMajor() >= MIN_NODE, `Node.js ${process.versions.node}`, `Node.js ${process.versions.node} (precisa ${MIN_NODE}+)`);
check(existsSync(SERVER), `servidor: ${SERVER}`, `servidor ausente: ${SERVER} (rode install.bat)`);

const cfgPath = path.join(PLUGIN_DIR, "mcp_config.json");
let cfgArgs = [];
try { cfgArgs = JSON.parse(readFileSync(cfgPath, "utf8")).mcpServers["claude-code"].args; } catch { /* checked below */ }
check(cfgArgs[0] === slash(SERVER), `plugin: ${PLUGIN_DIR}`, `plugin ausente ou apontando para outro lugar (${cfgArgs[0] ?? cfgPath})`);

const bin = claudeBin();
if (check(!!bin, `Claude Code ${bin ? claudeVersion(bin) : ""}`, `binário do Claude Code ausente em ${HOME}\\node_modules`)) {
  const st = authStatus(bin);
  check(!!st?.loggedIn, `logado: ${st?.email ?? st?.authMethod}`, `sem login (rode: "${bin}" auth login)`);
}

if (existsSync(SERVER)) {
  try {
    const t = await selfTest();
    log.ok(`MCP v${t.version}: ${t.tools.length} ferramentas, UI ${(t.resourceBytes / 1024).toFixed(0)} KB`);
  } catch (e) { log.fail(`MCP: ${e instanceof Error ? e.message : e}`); failed++; }
}

console.log(failed ? `\n${failed} problema(s).` : "\nTudo certo.");
process.exitCode = failed ? 1 : 0;
