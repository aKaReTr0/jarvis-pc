/**
 * The brain (doc 13/15): Claude via the Agent SDK on Adam's Claude plan login (the same login as `claude.cmd`),
 * never an API key. The session gets NO built-in tools (no shell, files or web): only the Jarvis tools, through
 * the local MCP proxy (mcp.ts).
 *
 * Two ways to run a message:
 *  - cold (runBrain): one Claude Code process per message, `resume` for follow-ups. Used for notification
 *    replies, and as the fallback whenever a warm session can't be used.
 *  - warm (warm.ts): one long-lived Claude Code process per Talk conversation (streaming input), so follow-ups
 *    skip the start-up. Session 12: Adam found ~20 s per answer "pretty slow".
 * Both stream what Claude has said so far (onText) so the app can start speaking early.
 */
import { query, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { log } from "./log.js";

export interface BrainRequest {
  prompt: string;
  system: string;
  model: string;
  /** Claude session to continue (Talk follow-ups). */
  resume?: string;
  mcpUrl: string;
  mcpToken: string;
  maxTurns: number;
  cwd: string;
  timeoutMs?: number;
  /** Called with everything Claude has said so far (tags stripped), as it streams. */
  onText?: (soFar: string) => void;
}
export interface Timings { init_ms?: number; first_text_ms?: number; tools?: number; warm?: boolean }
export interface BrainResult {
  ok: boolean; text?: string; error?: string; sessionId?: string; model: string; turns?: number; authProblem?: boolean;
  /** Which hat answered (from a [Dipstick]/[Foreman] tag), for the app's voice. */
  persona?: Persona;
  /** Everything said this message, all turns (what the app speaks). */
  spoken?: string;
  timings?: Timings;
}
export type Persona = "jarvis" | "dipstick" | "foreman";

/** Never hand the brain an API key: plan auth only (doc 00 hard rule). */
export function cleanEnv(src: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...src };
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) delete env[k];
  return env;
}

export const AUTH = /(log ?in|logged out|sign in|oauth|credential|unauthori[sz]ed|invalid api key|401|subscription|credit|usage limit|rate limit)/i;
/** True if Claude Code reports it's using an API key (we refuse to run then). */
export const usesApiKey = (src: unknown) => /ANTHROPIC_API_KEY|apiKeyHelper/i.test(String(src ?? ""));

export interface SessionOpts { system: string; model: string; mcpUrl: string; mcpToken: string; maxTurns: number; cwd: string; resume?: string }

/**
 * Session 13 (speed): how hard the brain thinks. Haiku 5.5 defaults to medium effort with adaptive thinking, which
 * costs time before the first word; for Talk, low effort and no thinking start answering sooner. Tool search off:
 * with ~100 Jarvis tools Claude Code may defer them behind a search step, adding a turn before a tool runs.
 * Overridable in config.json: "effort", "thinking": "adaptive", "toolSearch": true.
 */
export interface Tuning { effort?: "low" | "medium" | "high" | "xhigh" | "max"; thinking: "disabled" | "adaptive"; toolSearch: boolean }
let tuning: Tuning = { effort: "low", thinking: "disabled", toolSearch: false };
export function setTuning(t: Partial<Tuning>) { tuning = { ...tuning, ...t }; }
export function getTuning(): Tuning { return tuning; }

export function brainOptions(req: SessionOpts, abort: AbortController): Options {
  return {
    model: req.model,
    systemPrompt: req.system,
    tools: [],
    mcpServers: { jarvis: { type: "http", url: req.mcpUrl, headers: { Authorization: `Bearer ${req.mcpToken}` } } },
    strictMcpConfig: true,
    settingSources: [],
    allowedTools: ["mcp__jarvis"],
    // Belt and braces: anything that isn't a Jarvis tool is refused.
    canUseTool: async (name: string, input: Record<string, unknown>) =>
      name.startsWith("mcp__jarvis__") ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "Only the Jarvis tools are available here." },
    maxTurns: req.maxTurns,
    cwd: req.cwd,
    resume: req.resume,
    env: { ...cleanEnv(), ...(tuning.toolSearch ? {} : { ENABLE_TOOL_SEARCH: "false" }) },
    ...(tuning.effort ? { effort: tuning.effort } : {}),
    thinking: { type: tuning.thinking },
    abortController: abort,
    // Text as it's written (stream events), so speech can start before the answer is finished.
    includePartialMessages: true,
    stderr: (d: string) => log("warn", "claude stderr", d.slice(0, 300)),
  } as Options;
}

// ---------- persona tags ----------
const TAG = /\[(jarvis|dipstick|foreman)\]\s*/gi;
/** Strips the [Dipstick]/[Foreman]/[Jarvis] tags the brain puts in front of an answer. */
export const stripTags = (s: string) => s.replace(TAG, "");
/** The last tag in the text, if any. */
export function tagOf(s: string | undefined): Persona | undefined {
  let last: Persona | undefined;
  for (const m of String(s ?? "").matchAll(TAG)) last = m[1].toLowerCase() as Persona;
  return last;
}

function join(a: string, b: string) {
  if (!a.trim()) return b.trimStart();
  if (!b.trim()) return a;
  return `${a.trimEnd()} ${b.trimStart()}`;
}

/**
 * Follows one message's stream: start-up time, time to first words, tool calls, and the text said so far
 * (all turns joined: "Right, checking." + the final answer). Works with or without stream events.
 */
export class Collector {
  readonly t0 = Date.now();
  initMs?: number;
  firstTextMs?: number;
  tools = 0;
  private done = "";
  private cur = "";
  private lastSent = "";
  constructor(private onText?: (soFar: string) => void) {}

  get raw() { return join(this.done, this.cur); }
  /** Said so far, tags stripped (and a tag still being written, like "[Dipst", held back). */
  get text() { return stripTags(this.raw).replace(/\s*\[[a-z]{0,9}$/i, "").trim(); }

  feed(m: any) {
    if (m?.type === "system" && m.subtype === "init" && this.initMs === undefined) this.initMs = Date.now() - this.t0;
    if (m?.type === "stream_event") {
      const e = m.event;
      if (e?.type === "content_block_start") this.cur = "";
      if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && typeof e.delta.text === "string") {
        this.cur += e.delta.text;
        this.changed();
      }
    }
    if (m?.type === "assistant") {
      const blocks: any[] = Array.isArray(m.message?.content) ? m.message.content : [];
      this.tools += blocks.filter((b) => b?.type === "tool_use").length;
      const t = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("");
      if (t.trim()) this.done = join(this.done, t);
      this.cur = "";
      this.changed();
    }
  }

  /** What goes to the app: the text so far, with the hat in front once one is known ("[dipstick] Oil's due…"),
   * so the app can pick the voice before the answer is finished. */
  get progress() {
    const t = this.text;
    const hat = tagOf(this.raw);
    return t && hat ? `[${hat}] ${t}` : t;
  }

  private changed() {
    const t = this.text;
    if (!t) return;
    if (this.firstTextMs === undefined) this.firstTextMs = Date.now() - this.t0;
    const p = this.progress;
    if (p !== this.lastSent) { this.lastSent = p; try { this.onText?.(p); } catch { /* never break the run */ } }
  }

  timings(warm: boolean): Timings {
    return { init_ms: this.initMs, first_text_ms: this.firstTextMs, tools: this.tools, warm };
  }
}

/** Turns a result message into a BrainResult. */
export function fromResult(m: any, c: Collector, model: string, sessionId: string | undefined, warm: boolean): BrainResult {
  sessionId = m.session_id ?? sessionId;
  if (m.subtype === "success" && !m.is_error && typeof m.result === "string" && m.result.trim()) {
    const text = stripTags(m.result).trim();
    const spoken = c.text || text;
    return {
      ok: true, text: text || spoken, sessionId, model, turns: m.num_turns,
      persona: tagOf(m.result) ?? tagOf(c.raw), spoken, timings: c.timings(warm),
    };
  }
  const err = m.subtype === "success" ? String(m.result ?? "No answer.") : (m.errors ?? []).join("; ") || m.subtype;
  return { ok: false, error: String(err).slice(0, 400), sessionId, model, turns: m.num_turns, authProblem: AUTH.test(String(err)), timings: c.timings(warm) };
}

export async function runBrain(req: BrainRequest, run: typeof query = query): Promise<BrainResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), req.timeoutMs ?? 150_000);
  let sessionId: string | undefined;
  const c = new Collector(req.onText);
  try {
    for await (const msg of run({ prompt: req.prompt, options: brainOptions(req, abort) }) as AsyncIterable<SDKMessage>) {
      const m = msg as any;
      c.feed(m);
      if (m.type === "system" && m.subtype === "init") {
        sessionId = m.session_id;
        const jarvis = (m.mcp_servers ?? []).find((s: any) => s.name === "jarvis");
        log("info", `brain session ${String(m.session_id).slice(0, 8)} model=${m.model} auth=${m.apiKeySource} jarvis-tools=${jarvis?.status ?? "missing"} (cold, init ${c.initMs} ms)`);
        // Plan auth only: if Claude Code says it's using an API key, stop before spending anything.
        if (usesApiKey(m.apiKeySource)) {
          abort.abort();
          return { ok: false, error: "Claude is set up with an API key on this PC. The brain only runs on the Claude plan login.", model: req.model, authProblem: true };
        }
      }
      if (m.type === "result") return fromResult(m, c, req.model, sessionId, false);
    }
    return { ok: false, error: "The brain stopped without an answer.", sessionId, model: req.model, timings: c.timings(false) };
  } catch (e: any) {
    const msg = abort.signal.aborted ? "The brain took too long (over 2.5 minutes)." : String(e?.message ?? e);
    return { ok: false, error: msg.slice(0, 400), sessionId, model: req.model, authProblem: AUTH.test(msg), timings: c.timings(false) };
  } finally {
    clearTimeout(timer);
  }
}
