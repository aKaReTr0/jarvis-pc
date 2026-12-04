/**
 * Jarvis PC tray app (doc 15), Stage 2 milestone 1: tray icon + status lights, the PC link to jarvis-core
 * (long-poll) and the v1.1 brain (Claude Agent SDK on Adam's plan) with the Jarvis tools.
 * Start: `npm.cmd start` (or start-with-Windows: `npm.cmd run startup:on`). Pair first: `npm.cmd run pair`.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { CONTROL_PORT, loadConfig, logsDir, VERSION } from "./config.js";
import { startControl } from "./control.js";
import { call, loadDevice } from "./device.js";
import { cachedSource, type ToolDef } from "./mcp.js";
import { runBrain } from "./brain.js";
import { runJob } from "./jobs.js";
import { linkLoop } from "./link.js";
import { log } from "./log.js";
import { setLight, state } from "./status.js";
import { startTray } from "./tray.js";

let quitting = false;

async function main() {
  const cfg = loadConfig();
  const trayToken = randomBytes(24).toString("hex");
  const mcpToken = randomBytes(24).toString("hex");
  const noTray = process.argv.includes("--no-tray") || process.platform !== "win32";

  const device = await loadDevice().catch((e) => { log("error", "couldn't read this PC's key", e); return null; });

  const tools = cachedSource(
    async () => {
      if (!device) return [];
      const r = await call(device, "GET", "/pc/api/tools");
      return (r.tools ?? []) as ToolDef[];
    },
    async (name, args, jobId) => {
      if (!device) return { ok: false, error: "This PC isn't paired." };
      return call(device, "POST", `/pc/api/tools/${encodeURIComponent(name)}`, { args, job_id: jobId }, { timeoutMs: 60_000 });
    },
  );

  // Binding the fixed port doubles as the single-instance lock.
  try {
    await startControl({
      port: CONTROL_PORT, trayToken, mcpToken, tools,
      onAction: (a) => {
        if (a === "pause") { state.paused = true; setLight("brain", "warn", "paused from the tray"); log("info", "paused from the tray"); }
        if (a === "resume") { state.paused = false; setLight("brain", "ok", "ready"); log("info", "resumed from the tray"); }
        if (a === "logs" && process.platform === "win32") spawn("explorer.exe", [logsDir()], { detached: true, stdio: "ignore" }).unref();
        if (a === "quit") shutdown("quit from the tray");
      },
    });
  } catch (e: any) {
    if (e?.code === "EADDRINUSE") { log("warn", "Jarvis is already running on this PC; this copy is closing."); process.exit(0); }
    throw e;
  }
  log("info", `jarvis-pc ${VERSION} started (node ${process.version})`);
  const tray = noTray ? null : startTray(CONTROL_PORT, trayToken, () => quitting);
  process.on("exit", () => tray?.stop());

  if (!device) {
    setLight("link", "error", "not paired yet: run npm.cmd run pair");
    setLight("brain", "off", "waiting for pairing");
    log("warn", "not paired: run npm.cmd run pair, then start again");
    return; // keep the tray up so the lights explain what's wrong
  }
  state.device = { id: device.id, name: device.name, server: device.server };
  setLight("brain", "ok", "ready");

  await linkLoop({
    device,
    stopped: () => quitting,
    run: async (job) => {
      const { result, brain } = await runJob(job, {
        cfg, mcpToken, mcpUrl: (id) => `http://127.0.0.1:${CONTROL_PORT}/mcp/${id}`,
        brain: (req) => runBrain(req),
      });
      if (brain?.ok) setLight("brain", "ok", `last answer in ${result.meta.seconds}s (${brain.model})`);
      else if (brain?.authProblem) setLight("brain", "error", "can't get into Claude: run claude.cmd and sign in");
      else setLight("brain", "warn", `last job failed: ${(result.error ?? "").slice(0, 60)}`);
      if (state.paused) setLight("brain", "warn", "paused from the tray");
      return result;
    },
  });
}

function shutdown(why: string) {
  if (quitting) return;
  quitting = true;
  log("info", `shutting down (${why})`);
  setTimeout(() => process.exit(0), 300);
}
process.on("SIGINT", () => shutdown("Ctrl+C"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => log("error", "unhandled", e));

main().catch((e) => { log("error", "jarvis-pc crashed on start", e); process.exit(1); });
