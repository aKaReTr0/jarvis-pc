/**
 * Session 13 (speed): the "what's going on" snapshot from jarvis-core (/pc/api/context: calendar, work day,
 * tasks due, bills due soon, garage, shopping list, weather), kept fresh in the background so it's never on the
 * critical path. Talk messages carry it whenever it changed since that conversation last saw it, and the brain
 * answers common questions from it without a single tool call.
 *
 * Refresh: every 60 s while Adam's been talking in the last 15 min, every 5 min otherwise, and straight after
 * each answered job (jarvis-core rebuilds only if a tool wrote something, otherwise it's its 60 s cache).
 * Only while the brain switch is on and the tray isn't paused. A failed fetch keeps the last good one.
 */
import { log } from "./log.js";

export interface Snapshot { text: string; at: number }

export interface ContextTiming { activeEveryMs: number; idleEveryMs: number; activeWindowMs: number; maxUseAgeMs: number }
const DEFAULTS: ContextTiming = { activeEveryMs: 60_000, idleEveryMs: 300_000, activeWindowMs: 15 * 60_000, maxUseAgeMs: 15 * 60_000 };

export class ContextCache {
  private snap: Snapshot | null = null;
  private fetchedAt = 0;
  private lastTalk = 0;
  private busy: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private failures = 0;
  private t: ContextTiming;

  constructor(private fetchSnap: (maxAgeSec: number) => Promise<Snapshot>, timing: Partial<ContextTiming> = {}, private now = () => Date.now()) {
    this.t = { ...DEFAULTS, ...timing };
  }

  /** The snapshot to hand the brain, or null when there's none or it's too old to trust. */
  current(): Snapshot | null {
    if (!this.snap || this.now() - this.fetchedAt > this.t.maxUseAgeMs) return null;
    return this.snap;
  }

  /** A Talk or reply job just came in or finished: refresh more often for a while. */
  talked() { this.lastTalk = this.now(); }

  due(): boolean {
    if (!this.snap) return true;
    const every = this.now() - this.lastTalk < this.t.activeWindowMs ? this.t.activeEveryMs : this.t.idleEveryMs;
    return this.now() - this.fetchedAt >= every;
  }

  refresh(maxAgeSec = 60): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = (async () => {
      try {
        const s = await this.fetchSnap(maxAgeSec);
        if (s && typeof s.text === "string" && s.text.trim()) { this.snap = { text: s.text, at: Number(s.at) || 0 }; this.fetchedAt = this.now(); }
        if (this.failures) log("info", "snapshot fetch working again");
        this.failures = 0;
      } catch (e: any) {
        // An older jarvis-core without /pc/api/context answers 404: keep quiet about it after the first time.
        if (this.failures++ === 0) log("warn", "snapshot fetch failed (answers will use tools)", e?.message ?? String(e));
      } finally { this.busy = null; }
    })();
    return this.busy;
  }

  start(enabled: () => boolean, tickMs = 15_000) {
    if (this.timer) return;
    this.timer = setInterval(() => { if (enabled() && this.due()) void this.refresh(); }, tickMs);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

/** Which snapshot each conversation has already been given (conversation id → snapshot time). */
const given = new Map<string, number>();

/**
 * The snapshot block to put in front of a message, or "" when this conversation already has this snapshot.
 * conv = null (a one-shot reply job) always gets it. Call markGiven() once the answer worked, so a failed job
 * doesn't leave the conversation without it.
 */
export function snapshotBlock(snap: Snapshot | null, conv: string | null): string {
  if (!snap) return "";
  if (conv && given.get(conv) === snap.at) return "";
  return `[Snapshot from the Jarvis server, replaces any earlier one]\n${snap.text}\n[End of snapshot]\n\n`;
}
export function markGiven(conv: string | null, snap: Snapshot | null) {
  if (!conv || !snap) return;
  given.set(conv, snap.at);
  if (given.size > 50) given.delete(given.keys().next().value as string);
}
/** Tests only. */
export function resetGiven() { given.clear(); }
