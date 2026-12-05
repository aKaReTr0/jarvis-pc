/**
 * Runs one job from jarvis-core through the brain and builds the answer to post back.
 * Talk jobs carry a conversation id from the app: follow-ups continue the same Claude session (6 h idle limit),
 * in a warm process when one is available (warm.ts), otherwise cold with `resume`.
 * Notification replies are one-shots and always run cold.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brainDir, dataDir, type Config } from "./config.js";
import { pickModel, systemPrompt, talkMessage, type JobCtx } from "./persona.js";
import type { BrainRequest, BrainResult } from "./brain.js";
import type { WarmPool } from "./warm.js";
import { gist, log } from "./log.js";
import { markGiven, snapshotBlock, type Snapshot } from "./context.js";

export interface Job { id: string; kind: "talk" | "reply" | string; input: any; attempt?: number }
export interface JobAnswer { ok: boolean; text?: string; error?: string; persona?: string; meta: Record<string, unknown> }

const SESSION_IDLE_MS = 6 * 3600_000;
type Sessions = Record<string, { session: string; at: number }>;
const sessFile = () => join(dataDir(), "sessions.json");
function readSessions(): Sessions {
  try { return existsSync(sessFile()) ? JSON.parse(readFileSync(sessFile(), "utf8")) : {}; } catch { return {}; }
}
function writeSessions(s: Sessions) {
  const now = Date.now();
  for (const k of Object.keys(s)) if (now - s[k].at > SESSION_IDLE_MS) delete s[k];
  try { writeFileSync(sessFile(), JSON.stringify(s)); } catch { /* best effort */ }
}

export interface RunDeps {
  cfg: Config;
  mcpUrl: (jobId: string) => string;
  mcpToken: string;
  brain: (req: BrainRequest) => Promise<BrainResult>;
  /** Warm sessions for Talk (optional; off in config = cold every time). */
  warm?: WarmPool | null;
  /** What the brain has said so far (posted to jarvis-core for the app's voice). */
  progress?: (text: string) => void;
  /** The latest "what's going on" snapshot (context.ts), if there is one. */
  snapshot?: () => Snapshot | null;
}

export async function runJob(job: Job, deps: RunDeps): Promise<{ result: JobAnswer; brain: BrainResult | null }> {
  if (job.kind !== "talk" && job.kind !== "reply") {
    return { result: { ok: false, error: `This PC app doesn't know "${job.kind}" jobs yet. Update jarvis-pc.`, meta: {} }, brain: null };
  }
  const text = String(job.input?.text ?? "").trim();
  if (!text) return { result: { ok: false, error: "Empty message.", meta: {} }, brain: null };

  const ctx: JobCtx = { kind: job.kind, device: job.input?.device, about: job.input?.about, mode: job.input?.mode === "voice" ? "voice" : undefined };
  const { model, why } = pickModel(text, deps.cfg);
  const conv = job.kind === "talk" && job.input?.conversation ? String(job.input.conversation) : null;
  const sessions = readSessions();
  const resume = conv && sessions[conv] && Date.now() - sessions[conv].at < SESSION_IDLE_MS ? sessions[conv].session : undefined;
  // Session 13 (speed): the snapshot goes in front when this conversation hasn't seen this one yet, so common
  // questions are answered without tool calls.
  const snap = deps.snapshot?.() ?? null;
  const block = snapshotBlock(snap, conv);
  const prompt = block + (job.kind === "talk" ? talkMessage(ctx, text) : text);
  const system = systemPrompt(ctx);
  log("info", `job ${job.id} ${job.kind}${ctx.mode ? "/voice" : ""} model=${model} (${why})${resume ? " resume" : ""}: ${gist(text)}`);

  const t0 = Date.now();
  const cold = (res?: string) => deps.brain({
    prompt, system, model, resume: res, onText: deps.progress,
    mcpUrl: deps.mcpUrl(job.id), mcpToken: deps.mcpToken, maxTurns: deps.cfg.maxTurns, cwd: brainDir(),
  });

  let r: BrainResult | null = null;
  // Talk: the conversation's warm session first (speed). Anything wrong with it → cold, same conversation.
  if (job.kind === "talk" && conv && deps.warm) {
    r = await deps.warm.ask({ conv, jobId: job.id, prompt, model, resume, onText: deps.progress });
    // Only when nothing happened yet: no tool ran (no double task) and nothing was said (the app may be speaking it).
    if (r && !r.ok && !r.authProblem && Date.now() - t0 < 60_000 && !r.timings?.tools && r.timings?.first_text_ms === undefined) {
      log("warn", `warm session failed (${r.error}); answering cold`);
      r = await cold(r.sessionId ?? resume);
    }
  }
  if (!r) r = await cold(resume);
  // A resumed session that's gone (cleared, other PC): try once fresh.
  // Only if that failed fast: jarvis-core hands a job out again after 4 minutes.
  if (!r.ok && resume && Date.now() - t0 < 60_000 && /session|resume|not found/i.test(r.error ?? "")) {
    log("warn", `resume failed, starting fresh: ${r.error}`);
    r = await cold(undefined);
  }
  const seconds = Math.round((Date.now() - t0) / 1000);
  if (conv && r.sessionId) { sessions[conv] = { session: r.sessionId, at: Date.now() }; writeSessions(sessions); }
  if (r.ok && block) markGiven(conv, snap);
  const meta: Record<string, unknown> = { model: r.model, seconds, turns: r.turns, ...(ctx.mode ? { mode: ctx.mode } : {}), ...(r.timings ?? {}), ...(block ? { snapshot: true } : {}) };
  const t = r.timings;
  log(r.ok ? "info" : "error",
    `job ${job.id} ${r.ok ? "answered" : "failed"} in ${seconds}s (${t?.warm ? "warm" : "cold"}, start ${t?.init_ms ?? "-"} ms, first words ${t?.first_text_ms ?? "-"} ms, ${t?.tools ?? 0} tool calls, ${r.turns ?? "?"} turns${r.persona ? `, ${r.persona}` : ""})`,
    r.ok ? undefined : r.error);
  return {
    // text = the final answer (chat bubble, old apps). What was said along the way ("Right, checking.") already
    // went to jarvis-core as progress; the app speaks that.
    result: r.ok ? { ok: true, text: r.text, persona: r.persona, meta } : { ok: false, error: friendlyError(r), meta },
    brain: r,
  };
}

function friendlyError(r: BrainResult) {
  if (r.authProblem) return `The PC brain can't get into Claude right now (${r.error}). On the PC run claude.cmd once and sign in with your Claude account.`;
  return `The PC brain fell over: ${r.error ?? "no answer"}`;
}
