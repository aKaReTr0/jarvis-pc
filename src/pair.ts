/**
 * One-time pairing: `npm.cmd run pair`. Asks for the APP_PASSPHRASE (same as pairing a phone), makes this
 * PC's own key, and registers it with jarvis-core as kind "pc". After that the passphrase is never needed
 * again; the key is kept encrypted with Windows DPAPI. Re-running it replaces the old pairing.
 */
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { loadConfig, VERSION } from "./config.js";
import { loadDevice, newKey, saveDevice } from "./device.js";

async function ask(q: string, hidden = false): Promise<string> {
  let muted = false;
  const out = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stdout.write(chunk); cb(); } });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) => {
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(a.trim()); });
    muted = hidden;
  });
}

async function main() {
  const cfg = loadConfig();
  const existing = await loadDevice().catch(() => null);
  if (existing) console.log(`This PC is already paired as "${existing.name}" (${existing.id}). Pairing again replaces it; sign the old one out from the app (Settings → Devices).`);
  const name = (await ask(`Name for this PC [${hostname()}]: `)) || hostname();
  const passphrase = await ask("Jarvis passphrase (APP_PASSPHRASE, hidden): ", true);
  if (!passphrase) { console.log("No passphrase, nothing done."); process.exit(1); }
  const { privateKey, publicJwk } = newKey();
  const res = await fetch(`${cfg.server}/app/api/devices/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase, name: name.slice(0, 40), kind: "pc", app_version: `pc-${VERSION}`, public_key: publicJwk }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.device?.id) {
    console.log(`Pairing failed: ${data?.error ?? `HTTP ${res.status}`}`);
    process.exit(1);
  }
  await saveDevice(cfg.server, data.device.id, name, privateKey);
  console.log(`Paired. This PC is "${name}" (${data.device.id}) and shows in the app under Settings → Devices.`);
  console.log("Start Jarvis with:  npm.cmd start   (or turn on start-with-Windows: npm.cmd run startup:on)");
}

main().catch((e) => { console.error("Pairing failed:", e?.message ?? e); process.exit(1); });
