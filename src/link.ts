/**
 * The PC link (doc 15): long-poll jarvis-core for the next job (held ~24 s), run it, post the result.
 * While a job runs, a heartbeat every 20 s ({claim:false}) keeps the PC "online" for the app.
 * Network trouble backs off 5 s → 60 s; a revoked key stops the loop and turns the link light red.
 */
import { VERSION } from "./config.js";
import { ApiError, call, NeedsPairing, type Device } from "./device.js";
import type { Job } from "./jobs.js";
import { log } from "./log.js";
import { lights, setLight, state } from "./status.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface LinkDeps {
  device: Device;
  run: (job: Job) => Promise<{ ok: boolean; text?: string; error?: string; meta: Record<string, unknown> }>;
  stopped: () => boolean;
}

export async function linkLoop(d: LinkDeps) {
  let backoff = 5000;
  let wasDown = false;
  while (!d.stopped()) {
    if (state.paused) { setLight("link", "warn", "paused from the tray"); await sleep(2000); continue; }
    try {
      const r = await call(d.device, "POST", "/pc/api/jobs/next", { version: VERSION, lights, hold_ms: 24000 }, { timeoutMs: 45_000 });
      state.brainEnabled = !!r.brain_enabled;
      setLight("link", "ok", state.brainEnabled ? "connected" : "connected · brain switch is off in the app");
      if (wasDown) log("info", "link back up");
      wasDown = false;
      backoff = 5000;
      if (r.job) await handle(d, r.job as Job);
    } catch (e: any) {
      if (e instanceof NeedsPairing) {
        setLight("link", "error", "this PC was signed out of Jarvis: run npm.cmd run pair");
        log("error", "device revoked or unknown; stopping the link", e.message);
        return;
      }
      if (e instanceof ApiError && e.code === "clock") setLight("link", "error", "PC clock is more than 5 minutes off");
      else setLight("link", "error", `can't reach jarvis-core (${e?.message ?? e}); retrying`);
      if (!wasDown) log("warn", "link down", e?.message ?? String(e));
      wasDown = true;
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
}

async function handle(d: LinkDeps, job: Job) {
  setLight("brain", "busy", `answering a ${job.kind} message`);
  let done = false;
  const beat = (async () => {
    while (!done) {
      await sleep(20_000);
      if (done) break;
      await call(d.device, "POST", "/pc/api/jobs/next", { version: VERSION, lights, claim: false }, { timeoutMs: 15_000 }).catch(() => {});
    }
  })();
  const t0 = Date.now();
  let res: Awaited<ReturnType<LinkDeps["run"]>>;
  try { res = await d.run(job); }
  catch (e: any) { res = { ok: false, error: `The PC app crashed on that one: ${e?.message ?? e}`, meta: {} }; log("error", "job crashed", e); }
  done = true;
  await beat.catch(() => {});
  state.jobsDone++;
  state.lastJob = { at: new Date().toISOString(), kind: job.kind, ok: res.ok, seconds: Math.round((Date.now() - t0) / 1000), model: res.meta?.model as string | undefined };
  // Post the answer; retry a few times so a blip doesn't lose it.
  for (let i = 0; i < 4; i++) {
    try { await call(d.device, "POST", `/pc/api/jobs/${job.id}/result`, res, { timeoutMs: 20_000 }); break; }
    catch (e: any) {
      if (e instanceof ApiError && e.status === 400) { log("warn", `result for ${job.id} refused`, e.message); break; }
      await sleep(2000 * (i + 1));
    }
  }
}
