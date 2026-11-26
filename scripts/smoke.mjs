// Smoke test: verifies the Agent SDK can reuse the local Claude Code login.
import { query } from "@anthropic-ai/claude-agent-sdk";

const q = query({
  prompt: "Reply with exactly: pong",
  options: { model: "haiku", maxTurns: 1, cwd: process.cwd(), tools: [] },
});
for await (const m of q) {
  if (m.type === "system" && m.subtype === "init") console.log("init model:", m.model, "apiKeySource:", m.apiKeySource);
  if (m.type === "result") console.log("result:", m.subtype, JSON.stringify(m.result ?? m.errors), "cost:", m.total_cost_usd);
}
try { console.log("models:", (await q.supportedModels?.())?.map(x => x.value).join(", ")); } catch {}
