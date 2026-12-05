/**
 * Warm brain sessions (session 12, speed): instead of starting a fresh Claude Code process for every Talk
 * message (~several seconds of start-up on Windows each time), each Talk conversation keeps one Claude Code
 * process open in the Agent SDK's streaming-input mode. Follow-ups are pushed into the same process, so they
 * skip start-up, MCP connection and re-reading the tool list.
 *
 * One spare session is kept ready (default model, no conversation yet) so even the first message of a new chat
 * or voice call is warm. An idle process costs no Claude credit: nothing is sent until a message arrives.
 *
 * Limits: at most 2 conversations warm + 1 spare; a conversation goes cold after 30 min idle (its Claude
 * session id is kept, so the next message resumes it cold). Anything odd (process died, setModel missing,
 * timeout) closes the session and the job falls back to the cold path (brain.ts).
 *
 * The brain's tools for a warm session go through /mcp/<session key>; before each message the pool points that
 * key at the job being answered, so jarvis-core still sees which job a tool call belongs to.
 */
import { randomBytes } from "node:crypto";
import { query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { brainOptions, Collector, fromResult, usesApiKey, type BrainResult, type SessionOpts } from "./brain.js";
import { log } from "./log.js";

/** Pushable async queue: the prompt stream of a warm session. */
class Inbox<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;
  push(x: T) {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: x, done: false }); else this.items.push(x);
  }
  close() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as any, done: true });
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift()!, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as any, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
    };
  }
}

export type QueryFn = typeof query;

export class WarmSession {
  readonly key = "ses_" + randomBytes(9).toString("base64url");
  model: string;
  sessionId?: string;
  lastUsed = Date.now();
  readonly createdAt = Date.now();
  dead = false;
  busy = false;
  private inbox = new Inbox<SDKUserMessage>();
  private abort = new AbortController();
  private q: any;
  private it: AsyncIterator<SDKMessage>;
  private uses = 0;

  private perMessageTurns: number;

  constructor(opts: Omit<SessionOpts, "mcpUrl"> & { mcpUrl: (key: string) => string }, run: QueryFn = query) {
    this.model = opts.model;
    // Claude Code may count max turns over the whole process, so the SDK gets a high ceiling and the
    // per-message limit is enforced here instead.
    this.perMessageTurns = opts.maxTurns;
    this.q = run({ prompt: this.inbox as AsyncIterable<SDKUserMessage>, options: brainOptions({ ...opts, maxTurns: 1000, mcpUrl: opts.mcpUrl(this.key) }, this.abort) });
    this.it = (this.q as AsyncIterable<SDKMessage>)[Symbol.asyncIterator]();
  }

  /** Sends one message and reads until its result. Never throws. */
  async ask(prompt: string, model: string, onText?: (s: string) => void, timeoutMs = 150_000): Promise<BrainResult> {
    if (this.dead) return { ok: false, error: "warm session closed", model };
    this.busy = true;
    this.lastUsed = Date.now();
    const c = new Collector(onText);
    let timer: NodeJS.Timeout | undefined;
    let turns = 0;
    try {
      if (model !== this.model) {
        if (typeof this.q?.setModel !== "function") throw new Error("setModel not available");
        await this.q.setModel(model);
        this.model = model;
      }
      this.inbox.push({ type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null, session_id: this.sessionId ?? "" } as SDKUserMessage);
      const timeout = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), timeoutMs); });
      for (;;) {
        const n = await Promise.race([this.it.next(), timeout]);
        if (n === "timeout") {
          try { await this.q?.interrupt?.(); } catch { /* closing anyway */ }
          this.close("timed out");
          return { ok: false, error: "The brain took too long (over 2.5 minutes).", model, sessionId: this.sessionId, timings: c.timings(true) };
        }
        if (n.done) { this.close("process ended"); return { ok: false, error: "warm session ended", model, sessionId: this.sessionId, timings: c.timings(true) }; }
        const m = n.value as any;
        c.feed(m);
        if (m.type === "assistant") turns++;
        if (turns > this.perMessageTurns * 2) {
          try { await this.q?.interrupt?.(); } catch { /* closing anyway */ }
          this.close("too many turns");
          return { ok: false, error: "The brain went round in circles on that one. Try asking another way.", model, sessionId: this.sessionId, timings: c.timings(true) };
        }
        if (m.type === "system" && m.subtype === "init") {
          this.sessionId = m.session_id ?? this.sessionId;
          if (usesApiKey(m.apiKeySource)) {
            this.close("API key in use");
            return { ok: false, error: "Claude is set up with an API key on this PC. The brain only runs on the Claude plan login.", model, authProblem: true };
          }
        }
        if (m.type === "result") {
          this.uses++;
          const r = fromResult(m, c, model, this.sessionId, true);
          this.sessionId = r.sessionId ?? this.sessionId;
          // A failed run inside a warm session: don't trust the process for the next one. Long chats get a
          // fresh process now and then (the next message resumes the same Claude session cold).
          if (!r.ok) this.close("run failed");
          else if (this.uses >= 40) this.close("40 messages, recycling");
          return r;
        }
      }
    } catch (e: any) {
      this.close(String(e?.message ?? e));
      return { ok: false, error: String(e?.message ?? e).slice(0, 300), model, sessionId: this.sessionId, timings: c.timings(true) };
    } finally {
      clearTimeout(timer);
      this.busy = false;
      this.lastUsed = Date.now();
    }
  }

  close(why: string) {
    if (this.dead) return;
    this.dead = true;
    log("info", `warm session ${this.key} closed (${why}) after ${this.uses} message(s)`);
    this.inbox.close();
    try { this.abort.abort(); } catch { /* already gone */ }
  }
}

export interface PoolOpts {
  system: string;
  defaultModel: string;
  mcpUrl: (key: string) => string;
  mcpToken: string;
  maxTurns: number;
  cwd: string;
  /** Keep a spare session ready for the next new conversation. */
  spare: boolean;
  idleMs?: number;
  maxWarm?: number;
}

export class WarmPool {
  private byConv = new Map<string, WarmSession>();
  private spareS: WarmSession | null = null;
  /** session key -> job currently being answered (for the MCP proxy). */
  private jobOf = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private o: PoolOpts, private run: QueryFn = query) {}

  /** The job a warm session's tool call belongs to (mcp proxy). */
  jobFor(key: string): string | undefined { return this.jobOf.get(key); }

  private make(model: string, resume?: string) {
    return new WarmSession({ system: this.o.system, model, mcpUrl: this.o.mcpUrl, mcpToken: this.o.mcpToken, maxTurns: this.o.maxTurns, cwd: this.o.cwd, resume }, this.run);
  }

  /** Starts the spare session if there isn't a live one. */
  fillSpare() {
    if (!this.o.spare) return;
    if (this.spareS && !this.spareS.dead && Date.now() - this.spareS.createdAt < 6 * 3600_000) return;
    this.spareS?.close("recycled");
    try { this.spareS = this.make(this.o.defaultModel); log("info", `spare brain session ${this.spareS.key} ready`); }
    catch (e) { this.spareS = null; log("warn", "couldn't start a spare brain session", e); }
  }

  /**
   * Answers one Talk message in its conversation's warm session. `resume` = the Claude session this
   * conversation had before (cold follow-up); a new warm process resumes it. Returns null when no warm
   * session could be had (caller goes cold).
   */
  async ask(a: { conv: string; jobId: string; prompt: string; model: string; resume?: string; onText?: (s: string) => void; timeoutMs?: number }): Promise<BrainResult | null> {
    this.sweep();
    let s = this.byConv.get(a.conv);
    if (s && (s.dead || (a.resume && s.sessionId && s.sessionId !== a.resume))) { s.close("stale"); s = undefined; }
    if (!s) {
      if (!a.resume && this.spareS && !this.spareS.dead) { s = this.spareS; this.spareS = null; }
      else { try { s = this.make(a.model, a.resume); } catch (e) { log("warn", "couldn't start a warm session", e); return null; } }
      this.byConv.set(a.conv, s);
      this.evict();
    }
    this.jobOf.set(s.key, a.jobId);
    try {
      return await s.ask(a.prompt, a.model, a.onText, a.timeoutMs);
    } finally {
      this.jobOf.delete(s.key);
      if (s.dead) this.byConv.delete(a.conv);
      // Refill the spare after the answer is out, not during it.
      setTimeout(() => this.fillSpare(), 2000).unref?.();
    }
  }

  /** Closes idle conversations (30 min) and keeps at most maxWarm open. */
  sweep() {
    const idle = this.o.idleMs ?? 30 * 60_000;
    for (const [k, s] of this.byConv) if (s.dead || (!s.busy && Date.now() - s.lastUsed > idle)) { s.close("idle"); this.byConv.delete(k); }
  }
  private evict() {
    const max = this.o.maxWarm ?? 2;
    const live = [...this.byConv.entries()].filter(([, s]) => !s.busy).sort((x, y) => x[1].lastUsed - y[1].lastUsed);
    while (this.byConv.size > max && live.length) { const [k, s] = live.shift()!; s.close("too many open"); this.byConv.delete(k); }
  }

  /** Periodic upkeep (every minute): idle sweep + spare. */
  start(ready: () => boolean) {
    const tick = () => { this.sweep(); if (ready()) this.fillSpare(); else this.dropSpare(); };
    tick();
    this.timer = setInterval(tick, 60_000);
    this.timer.unref?.();
  }
  dropSpare() { if (this.spareS) { this.spareS.close("brain off or paused"); this.spareS = null; } }
  closeAll() {
    if (this.timer) clearInterval(this.timer);
    this.dropSpare();
    for (const s of this.byConv.values()) s.close("shutting down");
    this.byConv.clear();
  }
  stats() { return { warm: this.byConv.size, spare: !!this.spareS && !this.spareS.dead }; }
}
