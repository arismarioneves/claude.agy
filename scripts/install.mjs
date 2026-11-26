// Installs or updates claude.agy for the current user (run through install.bat).
//   repo/dist + plugin/  ->  %USERPROFILE%\.claude.agy\  (runtime: dist + production node_modules)
//                        ->  %USERPROFILE%\.gemini\config\plugins\claude-code\  (Antigravity plugin)
// `--uninstall` removes both. Claude login (~/.claude) is never touched.
import { cp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import {
  ROOT, HOME, SERVER, PLUGIN_DIR, SERVER_NAME, MIN_NODE, pkg, slash, nodeMajor, npm,
  claudeBin, claudeVersion, authStatus, login, stopRunning, refreshServer, selfTest, log,
} from "./lib.mjs";

const interactive = process.stdin.isTTY && !process.argv.includes("--yes");

async function ask(question, def = true) {
  if (!interactive) return def;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`  ${question} ${def ? "[S/n]" : "[s/N]"} `)).trim().toLowerCase();
  rl.close();
  return a ? a.startsWith("s") || a.startsWith("y") : def;
}

const readOr = (p, def = "") => readFile(p, "utf8").catch(() => def);

async function install() {
  const updating = existsSync(SERVER);
  console.log(`claude.agy v${pkg.version}: ${updating ? "atualização" : "instalação"}`);
  console.log(`  destino: ${HOME}`);
  if (!existsSync(path.join(ROOT, "dist", "server.js"))) throw new Error("dist/server.js não existe: rode `npm run build` antes.");

  log.step("1/5 Arquivos do servidor");
  const lock = await readFile(path.join(ROOT, "package-lock.json"), "utf8");
  const depsChanged = lock !== (await readOr(path.join(HOME, "package-lock.json"))) || !existsSync(path.join(HOME, "node_modules"));
  if (updating && depsChanged) {
    const n = stopRunning();
    if (n) log.warn(`${n} processo(s) do claude.agy encerrado(s) para trocar as dependências`);
  }
  await mkdir(HOME, { recursive: true });
  await rm(path.join(HOME, "dist"), { recursive: true, force: true });
  await cp(path.join(ROOT, "dist"), path.join(HOME, "dist"), { recursive: true });
  await writeFile(path.join(HOME, "package.json"), await readFile(path.join(ROOT, "package.json")));
  await writeFile(path.join(HOME, "package-lock.json"), lock);
  log.ok("dist/ copiado");

  log.step("2/5 Dependências de produção");
  if (depsChanged) {
    try { npm("install --omit=dev --no-audit --no-fund --loglevel=error", HOME); }
    catch (e) {
      log.fail("Feche o Antigravity (ou pare o servidor em MCP Servers) e rode o install.bat de novo.");
      throw e;
    }
    log.ok("node_modules atualizado");
  } else log.ok("sem mudanças");

  log.step("3/5 Plugin do Antigravity");
  await cp(path.join(ROOT, "plugin"), PLUGIN_DIR, { recursive: true, force: true });
  const manifest = JSON.parse(await readFile(path.join(ROOT, "plugin", "plugin.json"), "utf8"));
  await writeFile(path.join(PLUGIN_DIR, "plugin.json"), JSON.stringify({ ...manifest, version: pkg.version }, null, 2) + "\n");
  await writeFile(path.join(PLUGIN_DIR, "mcp_config.json"), JSON.stringify({
    mcpServers: { "claude-code": { command: "node", args: [slash(SERVER), "--data=${PLUGIN_DATA}"] } },
  }, null, 2) + "\n");
  log.ok(PLUGIN_DIR);

  log.step("4/5 Autoteste do servidor MCP");
  const t = await selfTest();
  log.ok(`v${t.version}: ${t.tools.length} ferramentas, UI ${(t.resourceBytes / 1024).toFixed(0)} KB`);

  log.step("5/5 Login do Claude");
  const bin = claudeBin();
  if (!bin) throw new Error("binário do Claude Code não encontrado em node_modules (instalação do Agent SDK incompleta).");
  log.ok(`Claude Code ${claudeVersion(bin) ?? "?"}`);
  let st = authStatus(bin);
  if (!st?.loggedIn && interactive && (await ask("Você não está logado no Claude. Fazer login agora?"))) {
    login(bin);
    st = authStatus(bin);
  }
  if (st?.loggedIn) log.ok(`logado: ${st.email ?? st.authMethod}${st.orgName ? ` (${st.orgName})` : ""}`);
  else log.warn(`sem login. Rode depois: "${bin}" auth login`);

  console.log("\nPronto.");
  if (await refreshServer()) console.log(`  Servidor ${SERVER_NAME} reiniciado no Antigravity.`);
  else if (updating) console.log(`  Reinicie o servidor ${SERVER_NAME} em MCP Servers (ou reabra o Antigravity) para carregar a versão nova.`);
  else console.log("  No Antigravity: \"+\" do painel lateral (ou barra lateral) > Claude Code.");
}

async function uninstall() {
  console.log("Remove o claude.agy deste usuário:");
  log.info(HOME);
  log.info(PLUGIN_DIR);
  log.info("O login do Claude (~/.claude) e as sessões salvas são mantidos.");
  if (!(await ask("Confirmar desinstalação?", false))) return console.log("Cancelado.");
  const n = stopRunning();
  if (n) log.warn(`${n} processo(s) encerrado(s)`);
  for (const dir of [PLUGIN_DIR, HOME]) {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
    log.ok(`removido ${dir}`);
  }
  console.log("\nDesinstalado.");
}

if (nodeMajor() < MIN_NODE) throw new Error(`Node.js ${MIN_NODE}+ necessário (atual: ${process.versions.node}).`);
try {
  await (process.argv.includes("--uninstall") ? uninstall() : install());
} catch (e) {
  console.error(`\n[ERRO] ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
}
