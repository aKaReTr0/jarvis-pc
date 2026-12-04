/**
 * The brain (doc 13/15): one job = one Claude Agent SDK run on Adam's Claude plan login (the same login as
 * `claude.cmd`), never an API key. The session gets NO built-in tools (no shell, files or web): only the
 * Jarvis tools, through the local MCP proxy (mcp.ts). Talk follow-ups resume the same Claude session.
 */
import { query, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { log } from "./log.js";

export interface BrainRequest {
  prompt: string;
  system: string;
  model: string;
  /** Claude session to continue (Talk follow-ups). */
  resume?: string;
  mcpUrl: string;
  mcpToken: string;
  maxTurns: number;
  cwd: string;
  timeoutMs?: number;
}
export interface BrainResult { ok: boolean; text?: string; error?: string; sessionId?: string; model: string; turns?: number; authProblem?: boolean }

/** Never hand the brain an API key: plan auth only (doc 00 hard rule). */
export function cleanEnv(src: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...src };
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) delete env[k];
  return env;
}

const AUTH = /(log ?in|logged out|sign in|oauth|credential|unauthori[sz]ed|invalid api key|401|subscription|credit|usage limit|rate limit)/i;

export function brainOptions(req: BrainRequest, abort: AbortController): Options {
  return {
    model: req.model,
    systemPrompt: req.system,
    tools: [],
    mcpServers: { jarvis: { type: "http", url: req.mcpUrl, headers: { Authorization: `Bearer ${req.mcpToken}` } } },
    strictMcpConfig: true,
    settingSources: [],
    allowedTools: ["mcp__jarvis"],
    // Belt and braces: anything that isn't a Jarvis tool is refused.
    canUseTool: async (name: string, input: Record<string, unknown>) =>
      name.startsWith("mcp__jarvis__") ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "Only the Jarvis tools are available here." },
    maxTurns: req.maxTurns,
    cwd: req.cwd,
    resume: req.resume,
    env: cleanEnv(),
    abortController: abort,
    stderr: (d: string) => log("warn", "claude stderr", d.slice(0, 300)),
  } as Options;
}

export async function runBrain(req: BrainRequest, run: typeof query = query): Promise<BrainResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), req.timeoutMs ?? 150_000);
  let sessionId: string | undefined;
  try {
    for await (const msg of run({ prompt: req.prompt, options: brainOptions(req, abort) }) as AsyncIterable<SDKMessage>) {
      const m = msg as any;
      if (m.type === "system" && m.subtype === "init") {
        sessionId = m.session_id;
        const jarvis = (m.mcp_servers ?? []).find((s: any) => s.name === "jarvis");
        log("info", `brain session ${String(m.session_id).slice(0, 8)} model=${m.model} auth=${m.apiKeySource} jarvis-tools=${jarvis?.status ?? "missing"}`);
        // Plan auth only: if Claude Code says it's using an API key, stop before spending anything.
        if (/ANTHROPIC_API_KEY|apiKeyHelper/i.test(String(m.apiKeySource ?? ""))) {
          abort.abort();
          return { ok: false, error: "Claude is set up with an API key on this PC. The brain only runs on the Claude plan login.", model: req.model, authProblem: true };
        }
      }
      if (m.type === "result") {
        sessionId = m.session_id ?? sessionId;
        if (m.subtype === "success" && !m.is_error && typeof m.result === "string" && m.result.trim()) {
          return { ok: true, text: m.result.trim(), sessionId, model: req.model, turns: m.num_turns };
        }
        const err = m.subtype === "success" ? String(m.result ?? "No answer.") : (m.errors ?? []).join("; ") || m.subtype;
        return { ok: false, error: String(err).slice(0, 400), sessionId, model: req.model, turns: m.num_turns, authProblem: AUTH.test(String(err)) };
      }
    }
    return { ok: false, error: "The brain stopped without an answer.", sessionId, model: req.model };
  } catch (e: any) {
    const msg = abort.signal.aborted ? "The brain took too long (over 2.5 minutes)." : String(e?.message ?? e);
    return { ok: false, error: msg.slice(0, 400), sessionId, model: req.model, authProblem: AUTH.test(msg) };
  } finally {
    clearTimeout(timer);
  }
}
