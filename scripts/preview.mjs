// Local preview of the chat UI outside Antigravity.
// Hosts dist/app.html in an iframe through the MCP Apps AppBridge and forwards its
// tool calls to a real dist/server.js over stdio (real Claude sessions, real costs).
//   npm run build && npm run preview [-- --port=5199 --cwd=C:\algum\projeto --theme=light]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { ROOT } from "./lib.mjs";

const arg = (name, def) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const PORT = Number(arg("port", "5199"));
const CWD = path.resolve(arg("cwd", ROOT));
const THEME = arg("theme", "dark");
const APP_HTML = path.join(ROOT, "dist", "app.html");

const PALETTES = {
  dark: {
    "--color-background-primary": "#141414", "--color-background-secondary": "#1c1c1c", "--color-background-tertiary": "#2a2a2a",
    "--color-text-primary": "#e6e6e6", "--color-text-secondary": "#a8a8a8", "--color-text-tertiary": "#707070",
    "--color-border-primary": "#303030",
  },
  light: {
    "--color-background-primary": "#ffffff", "--color-background-secondary": "#f4f4f5", "--color-background-tertiary": "#e9e9ec",
    "--color-text-primary": "#1f1f1f", "--color-text-secondary": "#5f6368", "--color-text-tertiary": "#80868b",
    "--color-border-primary": "#dadce0",
  },
};

const client = new Client({ name: "claude.agy-preview", version: "0" }, { capabilities: { roots: {} } });
client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [{ uri: pathToFileURL(CWD).href, name: path.basename(CWD) }] }));
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [path.join(ROOT, "dist", "server.js"), `--data=${path.join(os.tmpdir(), "claude-agy-preview")}`],
  stderr: "inherit",
}));

const hostJs = (await build({
  stdin: {
    contents: `
      import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
      const iframe = document.getElementById("app");
      const bridge = new AppBridge(null, { name: "claude.agy preview", version: "0" }, { serverTools: {}, openLinks: {} },
        { hostContext: { theme: ${JSON.stringify(THEME)}, styles: { variables: ${JSON.stringify(PALETTES[THEME] ?? PALETTES.dark)} }, displayMode: "inline" } });
      bridge.oncalltool = async (params) => (await fetch("/tool", { method: "POST", body: JSON.stringify(params) })).json();
      bridge.onopenlink = async ({ url }) => { console.log("openLink", url); return {}; };
      await bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow));
      iframe.src = "/app.html";`,
    resolveDir: ROOT,
    loader: "js",
  },
  bundle: true, write: false, format: "esm", platform: "browser", target: "es2022", logLevel: "warning",
})).outputFiles[0].text;

const hostHtml = `<!doctype html><html><head><meta charset="utf-8"><title>claude.agy preview</title>
<style>html,body{margin:0;height:100%;background:${(PALETTES[THEME] ?? PALETTES.dark)["--color-background-primary"]}}
iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><iframe id="app"></iframe><script type="module">${hostJs}</script></body></html>`;

createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === "/tool") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const result = await client.callTool(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } else if (req.url === "/app.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(await readFile(APP_HTML));
    } else if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(hostHtml);
    } else res.writeHead(404).end();
  } catch (e) {
    res.writeHead(500, { "Content-Type": "application/json" })
      .end(JSON.stringify({ isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] }));
  }
}).listen(PORT, () => console.log(`preview: http://localhost:${PORT}  (cwd: ${CWD})`));
