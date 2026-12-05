/**
 * The device's private key is encrypted with Windows DPAPI (current user), so it's useless if copied off
 * this Windows account (doc 18). Node has no DPAPI, so PowerShell does it; the secret goes to that child process
 * in an environment variable (visible only to it), never on the command line.
 * On other systems (CI, tests) the key is stored as plain base64 with a warning.
 */
import { spawn } from "node:child_process";

const isWin = process.platform === "win32";

function ps(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, env: { ...process.env, JARVIS_DPAPI_IN: input }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`DPAPI failed (${code}): ${err.trim().slice(0, 200)}`))));
  });
}

const PROTECT = `Add-Type -AssemblyName System.Security; $in = $env:JARVIS_DPAPI_IN;
$b = [Convert]::FromBase64String($in);
$e = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);
[Console]::Out.Write([Convert]::ToBase64String($e))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security; $in = $env:JARVIS_DPAPI_IN;
$b = [Convert]::FromBase64String($in);
$d = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);
[Console]::Out.Write([Convert]::ToBase64String($d))`;

export async function protect(plain: Buffer): Promise<{ scheme: "dpapi" | "plain"; data: string }> {
  if (!isWin) return { scheme: "plain", data: plain.toString("base64") };
  return { scheme: "dpapi", data: await ps(PROTECT, plain.toString("base64")) };
}

export async function unprotect(box: { scheme: string; data: string }): Promise<Buffer> {
  if (box.scheme === "plain") return Buffer.from(box.data, "base64");
  if (box.scheme !== "dpapi") throw new Error(`Unknown key scheme ${box.scheme}`);
  return Buffer.from(await ps(UNPROTECT, box.data), "base64");
}
