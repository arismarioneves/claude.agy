// Builds dist/server.js (MCP server, deps resolved from node_modules at runtime)
// and dist/app.html (single self-contained HTML document required by MCP Apps CSP).
import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const { version } = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
const define = { __VERSION__: JSON.stringify(version) };
await mkdir(DIST, { recursive: true });

await build({
  entryPoints: [path.join(ROOT, "src/server.ts")],
  outfile: path.join(DIST, "server.js"),
  bundle: true,
  packages: "external",
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: "inline",
  define,
  logLevel: "warning",
});

const appJs = await build({
  entryPoints: [path.join(ROOT, "src/app/app.ts")],
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "es2022",
  minify: true,
  define,
  logLevel: "warning",
});
const js = appJs.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = await readFile(path.join(ROOT, "src/app/styles.css"), "utf8");
const html = (await readFile(path.join(ROOT, "src/app/index.html"), "utf8"))
  .replace("/*__CSS__*/", () => css)
  .replace("/*__JS__*/", () => js);
if (html.includes("/*__CSS__*/") || html.includes("/*__JS__*/")) throw new Error("placeholders não substituídos em index.html");
await writeFile(path.join(DIST, "app.html"), html);

console.log(`v${version}: dist/server.js + dist/app.html (${(html.length / 1024).toFixed(0)} KB)`);
