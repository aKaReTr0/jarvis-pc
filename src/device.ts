/**
 * This PC as a Jarvis device (doc 18). Same scheme as the Android app (jarvis-core src/app/devices.ts):
 *   x-jarvis-device, x-jarvis-time, x-jarvis-nonce, x-jarvis-sig = base64url ECDSA P-256/SHA-256 (DER) over
 *   "JARVIS1\n" + METHOD + "\n" + path?query + "\n" + time + "\n" + nonce + "\n" + hex(sha256(body))
 */
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { dataDir, VERSION } from "./config.js";
import { protect, unprotect } from "./secure.js";

export class NeedsPairing extends Error {}
export class ApiError extends Error { constructor(msg: string, public status: number, public code?: string) { super(msg); } }

export interface Device { server: string; id: string; name: string; key: KeyObject }

const devFile = () => join(dataDir(), "device.json");
export const b64u = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const sha256Hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

export function canonical(method: string, pathAndQuery: string, time: string, nonce: string, bodyHashHex: string) {
  return `JARVIS1\n${method.toUpperCase()}\n${pathAndQuery}\n${time}\n${nonce}\n${bodyHashHex}`;
}

export function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  return { privateKey, publicJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y } };
}

export async function saveDevice(server: string, id: string, name: string, key: KeyObject) {
  const pkcs8 = key.export({ format: "der", type: "pkcs8" }) as Buffer;
  const box = await protect(pkcs8);
  writeFileSync(devFile(), JSON.stringify({ server, id, name, key: box, saved_at: new Date().toISOString() }, null, 2));
}

export async function loadDevice(): Promise<Device | null> {
  if (!existsSync(devFile())) return null;
  const d = JSON.parse(readFileSync(devFile(), "utf8"));
  const der = await unprotect(d.key);
  return { server: d.server, id: d.id, name: d.name, key: createPrivateKey({ key: der, format: "der", type: "pkcs8" }) };
}

export function forgetDevice() { if (existsSync(devFile())) unlinkSync(devFile()); }

export function signHeaders(dev: Pick<Device, "id" | "key">, method: string, pathAndQuery: string, body: string, now = Date.now()) {
  const time = String(Math.floor(now / 1000));
  const nonce = b64u(randomBytes(24));
  const msg = canonical(method, pathAndQuery, time, nonce, sha256Hex(body));
  const sig = sign("sha256", Buffer.from(msg, "utf8"), { key: dev.key, dsaEncoding: "der" });
  return {
    "x-jarvis-device": dev.id, "x-jarvis-time": time, "x-jarvis-nonce": nonce, "x-jarvis-sig": b64u(sig),
    "x-jarvis-app-version": `pc-${VERSION}`,
  };
}

/** Signed JSON request to jarvis-core. Throws NeedsPairing if the key was revoked. */
export async function call(dev: Device, method: "GET" | "POST", path: string, body?: unknown, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<any> {
  const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
  const url = new URL(dev.server + path);
  const headers: Record<string, string> = signHeaders(dev, method, url.pathname + url.search, raw);
  if (method !== "GET") headers["content-type"] = "application/json";
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 30_000);
  opts.signal?.addEventListener("abort", () => ctl.abort(), { once: true });
  try {
    const res = await fetch(url, { method, headers, body: method === "GET" ? undefined : raw, signal: ctl.signal });
    const text = await res.text();
    let data: any = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 200) }; }
    if (res.status === 401 && data.code === "pair") throw new NeedsPairing(data.error ?? "This PC was signed out of Jarvis.");
    if (!res.ok) throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data.code);
    return data;
  } finally {
    clearTimeout(timer);
  }
}
