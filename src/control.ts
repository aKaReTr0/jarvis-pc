/**
 * Local-only HTTP server on 127.0.0.1:47821 (never reachable from outside the PC):
 *   GET  /status            the tray polls this for the lights           (x-tray-token)
 *   POST /control/<action>  pause | resume | quit | logs                 (x-tray-token)
 *   POST /mcp/<job id>      the brain's Jarvis tools (mcp.ts)            (Authorization: Bearer <mcp token>)
 *   POST /mcp/<session key> same, for a warm session (warm.ts): mapped to the job it's answering now
 * Both tokens are random per run. Binding the fixed port is also the single-instance lock.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { handleMcpBody, type ToolSource } from "./mcp.js";
import { snapshot } from "./status.js";

export interface ControlDeps {
  port: number;
  trayToken: string;
  mcpToken: string;
  tools: ToolSource;
  onAction: (action: "pause" | "resume" | "quit" | "logs") => void;
  /** Warm brain sessions use /mcp/<session key>: which job that key is answering right now. */
  jobFor?: (key: string) => string | undefined;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function body(req: IncomingMessage, limit = 1_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { s += c; if (s.length > limit) { reject(new Error("too big")); req.destroy(); } });
    req.on("end", () => resolve(s));
    req.on("error", reject);
  });
}
function send(res: ServerResponse, status: number, data?: string) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(data ?? "");
}

export function startControl(d: ControlDeps): Promise<Server> {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const p = url.pathname;
      const mt = p.match(/^\/mcp\/((?:job|ses)_[A-Za-z0-9_-]{8,40})$/);
      if (mt) {
        const auth = String(req.headers.authorization ?? "");
        if (!same(auth, `Bearer ${d.mcpToken}`)) return send(res, 401, JSON.stringify({ error: "unauthorized" }));
        if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); return res.end(); }
        // A warm session's key stands for whichever job it's answering; between jobs the key itself goes up,
        // and jarvis-core refuses confirm_action without a real running job.
        const job = mt[1].startsWith("ses_") ? (d.jobFor?.(mt[1]) ?? mt[1]) : mt[1];
        const r = await handleMcpBody(await body(req), d.tools, job);
        return send(res, r.status, r.body);
      }
      const tok = String(req.headers["x-tray-token"] ?? "");
      if (!same(tok, d.trayToken)) return send(res, 401, JSON.stringify({ error: "unauthorized" }));
      if (p === "/status" && req.method === "GET") return send(res, 200, JSON.stringify(snapshot()));
      const ma = p.match(/^\/control\/(pause|resume|quit|logs)$/);
      if (ma && req.method === "POST") {
        send(res, 200, JSON.stringify({ ok: true }));
        d.onAction(ma[1] as "pause" | "resume" | "quit" | "logs");
        return;
      }
      return send(res, 404, JSON.stringify({ error: "not found" }));
    } catch (e: any) {
      return send(res, 500, JSON.stringify({ error: String(e?.message ?? e) }));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(d.port, "127.0.0.1", () => { server.off("error", reject); resolve(server); });
  });
}
