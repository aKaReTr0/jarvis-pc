/** Plain-text daily logs in %LOCALAPPDATA%\Jarvis\logs, 14 days kept. Never logs secrets or message text in full. */
import { appendFileSync, readdirSync, unlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { logsDir } from "./config.js";

let lastPrune = 0;

function file() {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return join(logsDir(), `jarvis-pc-${day}.log`);
}

function prune() {
  if (Date.now() - lastPrune < 6 * 3600_000) return;
  lastPrune = Date.now();
  try {
    for (const f of readdirSync(logsDir())) {
      const p = join(logsDir(), f);
      if (Date.now() - statSync(p).mtimeMs > 14 * 86400_000) unlinkSync(p);
    }
  } catch { /* best effort */ }
}

export function log(level: "info" | "warn" | "error", msg: string, extra?: unknown) {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${msg}${extra !== undefined ? " " + safe(extra) : ""}`;
  if (process.env.JARVIS_PC_QUIET !== "1") (level === "error" ? console.error : console.log)(line);
  try { appendFileSync(file(), line + "\n"); } catch { /* disk full etc. */ }
  prune();
}

function safe(x: unknown) {
  try {
    const s = x instanceof Error ? `${x.name}: ${x.message}` : JSON.stringify(x);
    return s.length > 600 ? s.slice(0, 600) + "…" : s;
  } catch { return String(x); }
}

/** First words of a message, for the log only. */
export const gist = (s: string, n = 60) => (s.length > n ? s.slice(0, n) + "…" : s).replace(/\s+/g, " ");
