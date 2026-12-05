/**
 * Runs one job from jarvis-core through the brain and builds the answer to post back.
 * Talk jobs carry a conversation id from the app: follow-ups resume the same Claude session (6 h idle limit).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brainDir, dataDir, type Config } from "./config.js";
import { pickModel, systemPrompt, type JobCtx } from "./persona.js";
import type { BrainRequest, BrainResult } from "./brain.js";
import { gist, log } from "./log.js";

export interface Job { id: string; kind: "talk" | "reply" | string; input: any; attempt?: number }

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
}

export async function runJob(job: Job, deps: RunDeps): Promise<{ result: { ok: boolean; text?: string; error?: string; meta: Record<string, unknown> }; brain: BrainResult | null }> {
  if (job.kind !== "talk" && job.kind !== "reply") {
    return { result: { ok: false, error: `This PC app doesn't know "${job.kind}" jobs yet. Update jarvis-pc.`, meta: {} }, brain: null };
  }
  const text = String(job.input?.text ?? "").trim();
  if (!text) return { result: { ok: false, error: "Empty message.", meta: {} }, brain: null };

  const ctx: JobCtx = { kind: job.kind, device: job.input?.device, about: job.input?.about };
  const { model, why } = pickModel(text, deps.cfg);
  const conv = job.kind === "talk" && job.input?.conversation ? String(job.input.conversation) : null;
  const sessions = readSessions();
  const resume = conv && sessions[conv] && Date.now() - sessions[conv].at < SESSION_IDLE_MS ? sessions[conv].session : undefined;
  log("info", `job ${job.id} ${job.kind} model=${model} (${why})${resume ? " resume" : ""}: ${gist(text)}`);

  const t0 = Date.now();
  let r = await deps.brain({
    prompt: text, system: systemPrompt(ctx), model, resume,
    mcpUrl: deps.mcpUrl(job.id), mcpToken: deps.mcpToken, maxTurns: deps.cfg.maxTurns, cwd: brainDir(),
  });
  // A resumed session that's gone (cleared, other PC): try once fresh.
  // Only if that failed fast: jarvis-core hands a job out again after 4 minutes.
  if (!r.ok && resume && Date.now() - t0 < 60_000 && /session|resume|not found/i.test(r.error ?? "")) {
    log("warn", `resume failed, starting fresh: ${r.error}`);
    r = await deps.brain({ prompt: text, system: systemPrompt(ctx), model, mcpUrl: deps.mcpUrl(job.id), mcpToken: deps.mcpToken, maxTurns: deps.cfg.maxTurns, cwd: brainDir() });
  }
  const seconds = Math.round((Date.now() - t0) / 1000);
  if (conv && r.sessionId) { sessions[conv] = { session: r.sessionId, at: Date.now() }; writeSessions(sessions); }
  const meta = { model: r.model, seconds, turns: r.turns };
  log(r.ok ? "info" : "error", `job ${job.id} ${r.ok ? "answered" : "failed"} in ${seconds}s`, r.ok ? undefined : r.error);
  return {
    result: r.ok ? { ok: true, text: r.text, meta } : { ok: false, error: friendlyError(r), meta },
    brain: r,
  };
}

function friendlyError(r: BrainResult) {
  if (r.authProblem) return `The PC brain can't get into Claude right now (${r.error}). On the PC run claude.cmd once and sign in with your Claude account.`;
  return `The PC brain fell over: ${r.error ?? "no answer"}`;
}
