/**
 * Start with Windows: `npm.cmd run startup:on` / `npm.cmd run startup:off`.
 * Adds/removes HKCU\Software\Microsoft\Windows\CurrentVersion\Run\JarvisPC, which runs
 * scripts\start-hidden.vbs (starts `node dist\src\main.js` with no console window). Current user only.
 */
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const NAME = "JarvisPC";

function main() {
  if (process.platform !== "win32") { console.log("Start-with-Windows only works on Windows."); return; }
  const mode = process.argv[2];
  if (mode === "on") {
    const cmd = `wscript.exe "${join(root, "scripts", "start-hidden.vbs")}"`;
    execFileSync("reg.exe", ["add", KEY, "/v", NAME, "/t", "REG_SZ", "/d", cmd, "/f"], { stdio: "ignore" });
    console.log("Jarvis now starts with Windows (tray icon by the clock). Turn it off with: npm.cmd run startup:off");
  } else if (mode === "off") {
    try { execFileSync("reg.exe", ["delete", KEY, "/v", NAME, "/f"], { stdio: "ignore" }); } catch { /* wasn't set */ }
    console.log("Jarvis no longer starts with Windows.");
  } else {
    console.log("Use: npm.cmd run startup:on  or  npm.cmd run startup:off");
  }
}
main();
