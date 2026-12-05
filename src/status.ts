/**
 * The six status lights in the tray window (doc 15): brain, link, gateway, sorter, backups, fallback.
 * Only brain and link are live in this milestone; the others say which Stage 2 step brings them.
 */
import { VERSION } from "./config.js";

export type LightState = "ok" | "busy" | "warn" | "error" | "off";
export interface Light { state: LightState; note?: string }
export const LIGHT_NAMES = ["brain", "link", "gateway", "sorter", "backups", "fallback"] as const;
export type LightName = (typeof LIGHT_NAMES)[number];

export const lights: Record<LightName, Light> = {
  brain: { state: "off", note: "starting" },
  link: { state: "off", note: "starting" },
  gateway: { state: "off", note: "comes in Stage 2 step 4 (mail)" },
  sorter: { state: "off", note: "comes in Stage 2 step 4 (mail)" },
  backups: { state: "off", note: "comes in Stage 2 step 4 (weekly D1 export)" },
  fallback: { state: "off", note: "comes in Stage 2 step 3 (local model)" },
};

export const state = {
  paused: false,
  startedAt: new Date().toISOString(),
  device: null as null | { id: string; name: string; server: string },
  lastJob: null as null | { at: string; kind: string; ok: boolean; seconds: number; model?: string },
  jobsDone: 0,
  brainEnabled: false,
};

export function setLight(name: LightName, s: LightState, note?: string) { lights[name] = { state: s, note }; }

export function snapshot() {
  return { version: VERSION, lights, ...state };
}
