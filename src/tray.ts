/** Starts the tray icon (tray/tray.ps1, Windows Forms via Windows PowerShell), hidden, and restarts it if it dies. */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logsDir } from "./config.js";
import { log } from "./log.js";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tray", "tray.ps1");

export function startTray(port: number, token: string, quitting: () => boolean): { stop(): void } {
  let child: ChildProcess | null = null;
  let restarts = 0;
  const launch = () => {
    child = spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script,
      "-Port", String(port), "-Token", token, "-LogsDir", logsDir()], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr?.on("data", (d) => log("warn", "tray", String(d).slice(0, 300)));
    child.on("exit", (code) => {
      child = null;
      if (quitting()) return;
      log("warn", `tray icon exited (${code})`);
      if (restarts++ < 5) setTimeout(launch, 5000);
    });
  };
  launch();
  return { stop() { child?.kill(); } };
}
