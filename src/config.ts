/**
 * Paths and settings. Everything Jarvis keeps on the PC lives in %LOCALAPPDATA%\Jarvis:
 *   device.json     this PC's device id + its private key, encrypted with Windows DPAPI (secure.ts)
 *   config.json     optional overrides (server, model, bigModel, maxTurns, warm, spare, effort, thinking, toolSearch)
 *   sessions.json   Talk conversation -> Claude session id (so follow-ups remember the chat)
 *   logs\           jarvis-pc-YYYY-MM-DD.log, 14 days kept
 *   brain\          the brain's working folder (empty; it gets no file tools)
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const VERSION = "0.2.3";
export const DEFAULT_SERVER = "https://jarvis-core.adam-etherington19.workers.dev";
/** Fixed localhost port: the tray talks to it, the brain's tools go through it, and a second copy can't bind it. */
export const CONTROL_PORT = 47821;

export function dataDir(): string {
  const base = process.env.JARVIS_PC_HOME
    ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Jarvis") : join(homedir(), ".jarvis"));
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return base;
}
export const logsDir = () => ensure(join(dataDir(), "logs"));
export const brainDir = () => ensure(join(dataDir(), "brain"));
function ensure(p: string) { if (!existsSync(p)) mkdirSync(p, { recursive: true }); return p; }

export interface Config {
  server: string;
  /** Default brain model (Haiku-level, doc 13). */
  model: string;
  /** For money, machining maths and "think about it". */
  bigModel: string;
  maxTurns: number;
  /** Keep Talk conversations in a warm Claude process (session 12, speed). */
  warm: boolean;
  /** Keep one spare warm process ready for the next new conversation. */
  spare: boolean;
  /** Brain tuning (session 13): effort (default low), thinking (default disabled), tool search (default off). */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  thinking?: "disabled" | "adaptive";
  toolSearch?: boolean;
}

export function loadConfig(): Config {
  let file: Partial<Config> = {};
  const p = join(dataDir(), "config.json");
  if (existsSync(p)) {
    try { file = JSON.parse(readFileSync(p, "utf8")); } catch { /* bad file: defaults */ }
  }
  return {
    server: String(file.server ?? DEFAULT_SERVER).replace(/\/+$/, ""),
    model: String(file.model ?? "haiku"),
    bigModel: String(file.bigModel ?? "sonnet"),
    maxTurns: Number(file.maxTurns ?? 16),
    warm: file.warm !== false,
    spare: file.spare !== false,
    effort: (["low", "medium", "high", "xhigh", "max"] as const).includes(file.effort as any) ? file.effort : "low",
    thinking: file.thinking === "adaptive" ? "adaptive" : "disabled",
    toolSearch: file.toolSearch === true,
  };
}
