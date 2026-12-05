/**
 * The PC link (doc 15): long-poll jarvis-core for the next job (held ~12 s, checked every 0.5 s), run it, post the result.
 * While a job runs, a heartbeat every 20 s ({claim:false}) keeps the PC "online" for the app.
 * Network trouble backs off 5 s → 60 s; a revoked key stops the loop and turns the link light red.
 */
import { VERSION } from "./config.js";
import { ApiError, call, NeedsPairing, type Device } from "./device.js";
import type { Job, JobAnswer } from "./jobs.js";
import { log } from "./log.js";
import { lights, setLight, state } from "./status.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface LinkDeps {
  device: Device;
  run: (job: Job, progress: (text: string) => void) => Promise<JobAnswer>;
  stopped: () => boolean;
  /** Post function (tests swap it). */
  post?: typeof call;
  /** Heartbeat interval while busy (tests shorten it). */
  beatMs?: number;
}

/**
 * Sends "what the brain has said so far" to jarvis-core at most every `everyMs`, newest text wins, one request
 * in flight at a time. flush() sends the last text (before the result goes). An older jarvis-core without the
 * progress route answers 404: then it stops trying for this job.
 */
/**
 * How often the brain's text so far goes to jarvis-core (session 13: was 600 ms). The phone speaks a sentence
 * as soon as it's complete, so a slower cadence showed up as ~0.3–1 s of "voice" wait on Adam's ⏱ lines.
 */
export const PROGRESS_MS = 250;
/** Long-poll hold. ≤12 s makes jarvis-core check for a job every 0.5 s instead of every 1 s (session 13). */
export const HOLD_MS = 12_000;
export function progressSender(send: (text: string) => Promise<unknown>, everyMs = PROGRESS_MS) {
  let pending: string | null = null;
  let sent = "";
  let last = 0;
  let inflight: Promise<unknown> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let off = false;
  const go = async () => {
    timer = null;
    if (off || inflight || pending === null || pending === sent) return;
    const t = pending;
    last = Date.now();
    inflight = send(t).then(() => { sent = t; }, (e: any) => { if (e instanceof ApiError && e.status === 404) off = true; }).finally(() => { inflight = null; });
    await inflight;
    if (pending !== sent && !off) schedule();
  };
  const schedule = () => { if (!timer) timer = setTimeout(go, Math.max(0, everyMs - (Date.now() - last))); };
  return {
    push(text: string) { if (off) return; pending = text; schedule(); },
    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (inflight) await inflight.catch(() => {});
      await go();
    },
  };
}

export async function linkLoop(d: LinkDeps) {
  let backoff = 5000;
  let wasDown = false;
  while (!d.stopped()) {
    if (state.paused) { setLight("link", "warn", "paused from the tray"); await sleep(2000); continue; }
    try {
      const r = await call(d.device, "POST", "/pc/api/jobs/next", { version: VERSION, lights, hold_ms: HOLD_MS }, { timeoutMs: 45_000 });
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

export async function handle(d: LinkDeps, job: Job) {
  setLight("brain", "busy", `answering a ${job.kind} message`);
  const post = d.post ?? call;
  // Heartbeat while busy (so jarvis-core still sees the PC online). A plain interval: it must never hold up
  // the answer. (Session 12 found the old loop's 20 s sleep was awaited before posting every result, which
  // was the ~20 s Adam saw on every answer.)
  const beat = setInterval(() => {
    post(d.device, "POST", "/pc/api/jobs/next", { version: VERSION, lights, claim: false }, { timeoutMs: 15_000 }).catch(() => {});
  }, d.beatMs ?? 20_000);
  const t0 = Date.now();
  const prog = progressSender((text) => post(d.device, "POST", `/pc/api/jobs/${job.id}/progress`, { text }, { timeoutMs: 10_000 }));
  let res: JobAnswer;
  try { res = await d.run(job, (t) => prog.push(t)); }
  catch (e: any) { res = { ok: false, error: `The PC app crashed on that one: ${e?.message ?? e}`, meta: {} }; log("error", "job crashed", e); }
  clearInterval(beat);
  // The last words go up before the result, so the app's partial has the whole thing (one quick request).
  if (res.ok) await prog.flush().catch(() => {});
  state.jobsDone++;
  state.lastJob = { at: new Date().toISOString(), kind: job.kind, ok: res.ok, seconds: Math.round((Date.now() - t0) / 1000), model: res.meta?.model as string | undefined };
  // Post the answer; retry a few times so a blip doesn't lose it.
  for (let i = 0; i < 4; i++) {
    try { await post(d.device, "POST", `/pc/api/jobs/${job.id}/result`, res, { timeoutMs: 20_000 }); break; }
    catch (e: any) {
      if (e instanceof ApiError && e.status === 400) { log("warn", `result for ${job.id} refused`, e.message); break; }
      await sleep(2000 * (i + 1));
    }
  }
}
