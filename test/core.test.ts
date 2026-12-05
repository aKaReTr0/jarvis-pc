/** Unit checks that run anywhere (CI runs them on windows-latest). No network, no Claude. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicKey, verify } from "node:crypto";

process.env.JARVIS_PC_HOME = mkdtempSync(join(tmpdir(), "jarvis-pc-test-"));
process.env.JARVIS_PC_QUIET = "1";

const { canonical, newKey, signHeaders, sha256Hex, saveDevice, loadDevice } = await import("../src/device.js");
const { handleMcpBody, handleMcpMessage } = await import("../src/mcp.js");
const { pickModel, systemPrompt, talkMessage } = await import("../src/persona.js");
const { cleanEnv, brainOptions, runBrain, Collector, stripTags, tagOf } = await import("../src/brain.js");
const { WarmPool } = await import("../src/warm.js");
const { progressSender, PROGRESS_MS } = await import("../src/link.js");
const { ApiError } = await import("../src/device.js");
const { runJob } = await import("../src/jobs.js");
const { startControl } = await import("../src/control.js");

test("signature matches jarvis-core's scheme (DER, verifiable with the public JWK)", () => {
  const { privateKey, publicJwk } = newKey();
  const body = JSON.stringify({ hold_ms: 24000 });
  const h = signHeaders({ id: "dev_test12345", key: privateKey }, "POST", "/pc/api/jobs/next", body, 1_796_400_000_000);
  assert.equal(h["x-jarvis-time"], "1796400000");
  assert.match(h["x-jarvis-nonce"], /^[A-Za-z0-9_-]{16,64}$/);
  assert.match(h["x-jarvis-sig"], /^[A-Za-z0-9_-]{40,200}$/);
  const msg = canonical("POST", "/pc/api/jobs/next", h["x-jarvis-time"], h["x-jarvis-nonce"], sha256Hex(body));
  assert.ok(msg.startsWith("JARVIS1\nPOST\n/pc/api/jobs/next\n"));
  const pub = createPublicKey({ key: publicJwk as any, format: "jwk" });
  const sig = Buffer.from(h["x-jarvis-sig"].replace(/-/g, "+").replace(/_/g, "/"), "base64");
  assert.ok(verify("sha256", Buffer.from(msg), { key: pub, dsaEncoding: "der" }, sig));
});

test("device key saves and loads (plain scheme off Windows)", async () => {
  const { privateKey } = newKey();
  await saveDevice("https://x.example", "dev_abcdefgh12", "Test PC", privateKey);
  const d = await loadDevice();
  assert.equal(d?.id, "dev_abcdefgh12");
  const h = signHeaders(d!, "GET", "/pc/api/tools", "");
  assert.ok(h["x-jarvis-sig"].length > 40);
});

const fakeTools = {
  list: async () => [{ name: "current_time", description: "time", inputSchema: { type: "object", properties: {} } }],
  call: async (name: string, args: unknown, jobId: string) =>
    name === "boom" ? { ok: false, error: "nope" } : { ok: true, result: { name, args, jobId } },
};

test("MCP proxy: initialize, list, call, notifications, batch, bad JSON", async () => {
  const init: any = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, fakeTools, "job_abcdefgh1");
  assert.equal(init.result.serverInfo.name, "jarvis");
  const list: any = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, fakeTools, "job_abcdefgh1");
  assert.equal(list.result.tools[0].name, "current_time");
  const call: any = await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "current_time", arguments: { a: 1 } } }, fakeTools, "job_abcdefgh1");
  assert.equal(call.result.isError, false);
  assert.deepEqual(JSON.parse(call.result.content[0].text), { name: "current_time", args: { a: 1 }, jobId: "job_abcdefgh1" });
  const err: any = await handleMcpMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "boom" } }, fakeTools, "job_abcdefgh1");
  assert.equal(err.result.isError, true);
  assert.equal(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, fakeTools, "job_abcdefgh1"), null);
  const batch = await handleMcpBody(JSON.stringify([{ jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 9, method: "ping" }]), fakeTools, "job_abcdefgh1");
  assert.equal(batch.status, 200);
  assert.equal(JSON.parse(batch.body!).length, 1);
  assert.equal((await handleMcpBody("{nope", fakeTools, "job_abcdefgh1")).status, 400);
  const thrown: any = await handleMcpMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "x" } }, { list: fakeTools.list, call: async () => { throw new Error("offline"); } }, "job_abcdefgh1");
  assert.equal(thrown.result.isError, true);
});

test("model choice: Haiku-level by default, bigger for money / machining / think about it", () => {
  const cfg = { model: "haiku", bigModel: "sonnet" };
  assert.equal(pickModel("add milk to the shopping list", cfg).model, "haiku");
  assert.equal(pickModel("what's on today?", cfg).model, "haiku");
  assert.equal(pickModel("how much fun money have I got", cfg).model, "sonnet");
  assert.equal(pickModel("spent $40 at Esso", cfg).model, "sonnet");
  assert.equal(pickModel("what rpm for a 1/2 endmill in 4140 at 350 sfm", cfg).model, "sonnet");
  assert.equal(pickModel("think about it and tell me", cfg).model, "sonnet");
});

test("system prompt: persona + where the message came from + time", () => {
  const t = systemPrompt({ kind: "talk", device: "Adam s26+" }, new Date("2026-12-05T15:00:00Z"));
  assert.match(t, /dark-humoured, unflappable British butler/);
  assert.match(t, /Talk chat of the Jarvis app/);
  assert.match(t, /\[Dipstick\] or \[Foreman\]/);
  assert.match(t, /read out loud/);
  // Talk prompt is the same for every message (one warm session serves the whole chat): no time, no device.
  assert.equal(t, systemPrompt({ kind: "talk", device: "Tab" }, new Date("2027-01-01T00:00:00Z")));
  assert.doesNotMatch(t, /verify_pin|passcode/i);
  const msg = talkMessage({ kind: "talk", device: "Adam s26+", mode: "voice" }, "what's on", new Date("2026-12-05T15:00:00Z"));
  assert.match(msg, /^\[Saturday, December 5, 2026.* · Adam s26\+ · voice\]\nwhat's on$/);
  assert.match(talkMessage({ kind: "talk" }, "hi"), / · typed\]\nhi$/);
  const r = systemPrompt({ kind: "reply", about: { title: "Order the oil filter", body: "Ranger" } });
  assert.match(r, /one-shot/);
  assert.match(r, /Order the oil filter/);
});

test("brain never gets an API key or built-in tools", async () => {
  const env = cleanEnv({ PATH: "x", ANTHROPIC_API_KEY: "sk-bad", ANTHROPIC_AUTH_TOKEN: "t", HOME: "h" });
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(env.PATH, "x");
  const o: any = brainOptions({ system: "s", model: "haiku", mcpUrl: "http://127.0.0.1:1/mcp/job_x", mcpToken: "tok", maxTurns: 5, cwd: "." }, new AbortController());
  assert.deepEqual(o.tools, []);
  assert.equal(o.strictMcpConfig, true);
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.mcpServers.jarvis.headers.Authorization, "Bearer tok");
  assert.equal(o.env.ANTHROPIC_API_KEY, undefined);
  assert.equal((await o.canUseTool("Bash", {})).behavior, "deny");
  assert.equal((await o.canUseTool("mcp__jarvis__hub_task_add", { title: "x" })).behavior, "allow");
});

function fakeQuery(msgs: any[]) {
  return (() => (async function* () { for (const m of msgs) yield m; })()) as any;
}

test("runBrain: success, error, API-key refusal", async () => {
  const req = { prompt: "hi", system: "s", model: "haiku", mcpUrl: "u", mcpToken: "t", maxTurns: 5, cwd: "." };
  const ok = await runBrain(req, fakeQuery([
    { type: "system", subtype: "init", session_id: "sess-1", model: "haiku", apiKeySource: "none", mcp_servers: [{ name: "jarvis", status: "connected" }] },
    { type: "result", subtype: "success", is_error: false, result: " Done, sir. ", session_id: "sess-1", num_turns: 2 },
  ]));
  assert.deepEqual([ok.ok, ok.text, ok.sessionId], [true, "Done, sir.", "sess-1"]);
  const bad = await runBrain(req, fakeQuery([{ type: "result", subtype: "error_during_execution", is_error: true, errors: ["Please run /login"], session_id: "s" }]));
  assert.equal(bad.ok, false);
  assert.equal(bad.authProblem, true);
  const key = await runBrain(req, fakeQuery([{ type: "system", subtype: "init", session_id: "s", apiKeySource: "ANTHROPIC_API_KEY", mcp_servers: [] }, { type: "result", subtype: "success", result: "spent money" }]));
  assert.equal(key.ok, false);
  assert.match(key.error!, /plan login/);
});

test("runJob: talk follow-ups resume the same Claude session; replies don't", async () => {
  const cfg = { server: "x", model: "haiku", bigModel: "sonnet", maxTurns: 8, warm: false, spare: false };
  const seen: any[] = [];
  const deps = {
    cfg, mcpToken: "t", mcpUrl: (id: string) => `http://127.0.0.1:47821/mcp/${id}`,
    brain: async (r: any) => { seen.push(r); return { ok: true, text: "Right, sorted.", sessionId: "sess-A", model: r.model, turns: 1 }; },
  };
  const a = await runJob({ id: "job_aaaaaaaa1", kind: "talk", input: { text: "add milk", conversation: "talk-1" } }, deps);
  assert.equal(a.result.ok, true);
  assert.equal(seen[0].resume, undefined);
  assert.equal(seen[0].mcpUrl, "http://127.0.0.1:47821/mcp/job_aaaaaaaa1");
  await runJob({ id: "job_aaaaaaaa2", kind: "talk", input: { text: "and bread", conversation: "talk-1" } }, deps);
  assert.equal(seen[1].resume, "sess-A");
  await runJob({ id: "job_aaaaaaaa3", kind: "reply", input: { text: "move it", about: { title: "Gym" } } }, deps);
  assert.equal(seen[2].resume, undefined);
  assert.match(seen[2].system, /one-shot/);
  const unknown = await runJob({ id: "job_aaaaaaaa4", kind: "mail_sort", input: {} }, deps);
  assert.equal(unknown.result.ok, false);
  const auth = await runJob({ id: "job_aaaaaaaa5", kind: "talk", input: { text: "hi" } }, { ...deps, brain: async (r: any) => ({ ok: false, error: "Please run /login", model: r.model, authProblem: true }) });
  assert.match(auth.result.error!, /claude\.cmd/);
});

test("control server: tokens required, status and MCP work", async () => {
  const actions: string[] = [];
  const server = await startControl({ port: 0, trayToken: "tray-tok", mcpToken: "mcp-tok", tools: fakeTools, onAction: (a) => actions.push(a) });
  const port = (server.address() as any).port;
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(`${base}/status`)).status, 401);
  const st = await fetch(`${base}/status`, { headers: { "x-tray-token": "tray-tok" } });
  assert.equal(st.status, 200);
  assert.ok(((await st.json()) as any).lights.brain);
  await fetch(`${base}/control/pause`, { method: "POST", headers: { "x-tray-token": "tray-tok" } });
  assert.deepEqual(actions, ["pause"]);
  const noAuth = await fetch(`${base}/mcp/job_abcdefgh1`, { method: "POST", body: "{}" });
  assert.equal(noAuth.status, 401);
  const mcp = await fetch(`${base}/mcp/job_abcdefgh1`, { method: "POST", headers: { authorization: "Bearer mcp-tok", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(((await mcp.json()) as any).result.tools.length, 1);
  const note = await fetch(`${base}/mcp/job_abcdefgh1`, { method: "POST", headers: { authorization: "Bearer mcp-tok" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  assert.equal(note.status, 202);
  server.close();
});

// ---------- session 12: streaming, persona tags, warm sessions, progress ----------

const delta = (t: string) => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
const start = () => ({ type: "stream_event", event: { type: "content_block_start" } });

test("Collector: text so far across turns, tags stripped, timings", () => {
  const seen: string[] = [];
  const c = new Collector((t) => seen.push(t));
  c.feed({ type: "system", subtype: "init", session_id: "s" });
  c.feed(start()); c.feed(delta("[Dip"));
  assert.equal(seen.length, 0, "a half-written tag is never sent");
  c.feed(delta("stick] Right, "));
  assert.deepEqual(seen, ["[dipstick] Right,"], "the hat goes in front so the app picks the voice early");
  c.feed(delta("checking."));
  c.feed({ type: "assistant", message: { content: [{ type: "text", text: "[Dipstick] Right, checking." }, { type: "tool_use", name: "mcp__jarvis__garage_whats_due" }] } });
  c.feed(start()); c.feed(delta("Oil's due "));
  c.feed(delta("in 400 miles."));
  c.feed({ type: "assistant", message: { content: [{ type: "text", text: "Oil's due in 400 miles." }] } });
  assert.equal(c.text, "Right, checking. Oil's due in 400 miles.");
  assert.equal(seen[seen.length - 1], "[dipstick] Right, checking. Oil's due in 400 miles.");
  assert.ok(seen.includes("[dipstick] Right, checking."));
  assert.equal(c.tools, 1);
  assert.equal(typeof c.initMs, "number");
  assert.equal(typeof c.firstTextMs, "number");
  assert.equal(stripTags("[Foreman] 1,146 rpm."), "1,146 rpm.");
  assert.equal(tagOf("[Dipstick] a [Foreman] b"), "foreman");
  assert.equal(tagOf("plain"), undefined);
});

test("runBrain: persona from the tag, spoken text and timings", async () => {
  const progress: string[] = [];
  const req = { prompt: "hi", system: "s", model: "haiku", mcpUrl: "u", mcpToken: "t", maxTurns: 5, cwd: ".", onText: (t: string) => progress.push(t) };
  const r = await runBrain(req, fakeQuery([
    { type: "system", subtype: "init", session_id: "s1", apiKeySource: "none", mcp_servers: [] },
    { type: "assistant", message: { content: [{ type: "text", text: "Checking." }, { type: "tool_use" }] } },
    { type: "assistant", message: { content: [{ type: "text", text: "[Foreman] 1,146 rpm, sir." }] } },
    { type: "result", subtype: "success", is_error: false, result: "[Foreman] 1,146 rpm, sir.", session_id: "s1", num_turns: 2 },
  ]));
  assert.equal(r.ok, true);
  assert.equal(r.text, "1,146 rpm, sir.");
  assert.equal(r.persona, "foreman");
  assert.equal(r.spoken, "Checking. 1,146 rpm, sir.");
  assert.equal(r.timings?.warm, false);
  assert.equal(r.timings?.tools, 1);
  assert.equal(progress[progress.length - 1], "[foreman] Checking. 1,146 rpm, sir.");
  assert.ok(progress.includes("Checking."), "before the tag shows up, plain text");
});

/** A fake streaming-input Claude: answers each pushed user message with its script entry. */
function fakeStreaming(script: ((text: string, n: number) => any[])[], log: any) {
  return ((a: any) => {
    log.calls = (log.calls ?? 0) + 1;
    log.options = a.options;
    const gen = (async function* () {
      let n = 0;
      yield { type: "system", subtype: "init", session_id: `sess-${log.calls}`, apiKeySource: "none", mcp_servers: [{ name: "jarvis", status: "connected" }] };
      for await (const m of a.prompt) {
        (log.prompts ??= []).push(m.message.content);
        const f = script[Math.min(n, script.length - 1)];
        for (const out of f(m.message.content, n)) yield out;
        n++;
      }
    })() as any;
    gen.setModel = async (m: string) => { (log.models ??= []).push(m); };
    gen.interrupt = async () => {};
    return gen;
  }) as any;
}

test("warm pool: spare adopted, follow-ups reuse the process, model switch, job mapping", async () => {
  const log: any = {};
  const keysSeen: string[] = [];
  let pool: any;
  const q = fakeStreaming([(text) => {
    keysSeen.push(String(pool.jobFor(String(log.options.mcpServers.jarvis.url).split("/").pop())));
    return [{ type: "assistant", message: { content: [{ type: "text", text: `ok ${text}` }] } }, { type: "result", subtype: "success", is_error: false, result: `ok ${text}`, session_id: "sess-1", num_turns: 1 }];
  }], log);
  pool = new WarmPool({ system: "s", defaultModel: "haiku", mcpUrl: (k: string) => `http://127.0.0.1:1/mcp/${k}`, mcpToken: "t", maxTurns: 5, cwd: ".", spare: true }, q);
  pool.fillSpare();
  assert.equal(log.calls, 1);
  assert.match(log.options.mcpServers.jarvis.url, /\/mcp\/ses_[A-Za-z0-9_-]{12}$/);
  const a = await pool.ask({ conv: "talk-1", jobId: "job_aaaaaaaa1", prompt: "one", model: "haiku" });
  assert.equal(a?.ok, true);
  assert.equal(a?.text, "ok one");
  assert.equal(a?.timings?.warm, true);
  assert.equal(log.calls, 1, "the spare was used, no new process");
  const b = await pool.ask({ conv: "talk-1", jobId: "job_aaaaaaaa2", prompt: "two", model: "sonnet", resume: "sess-1" });
  assert.equal(b?.text, "ok two");
  assert.equal(log.calls, 1, "follow-up in the same process");
  assert.deepEqual(log.models, ["sonnet"]);
  assert.deepEqual(keysSeen, ["job_aaaaaaaa1", "job_aaaaaaaa2"], "tools map to the job being answered");
  assert.equal(pool.jobFor("ses_whatever"), undefined);
  pool.closeAll();
});

test("warm pool: a failed run closes the session; runJob goes cold only if nothing happened", async () => {
  const log: any = {};
  const q = fakeStreaming([() => [{ type: "result", subtype: "error_during_execution", is_error: true, errors: ["boom"], session_id: "sess-1" }]], log);
  const pool = new WarmPool({ system: "s", defaultModel: "haiku", mcpUrl: (k: string) => `x/${k}`, mcpToken: "t", maxTurns: 5, cwd: ".", spare: false }, q);
  const cfg = { server: "x", model: "haiku", bigModel: "sonnet", maxTurns: 8, warm: true, spare: false };
  let cold = 0;
  const deps: any = { cfg, mcpToken: "t", mcpUrl: (id: string) => `u/${id}`, warm: pool, brain: async (r: any) => { cold++; return { ok: true, text: "cold answer", sessionId: "sess-C", model: r.model, turns: 1, timings: { warm: false } }; } };
  const r = await runJob({ id: "job_bbbbbbbb1", kind: "talk", input: { text: "hi", conversation: "talk-w" } }, deps);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.text, "cold answer");
  assert.equal(cold, 1);

  // A warm run that already used a tool and then failed must NOT be re-run cold (no double task).
  const log2: any = {};
  const q2 = fakeStreaming([() => [
    { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__jarvis__hub_task_add" }] } },
    { type: "result", subtype: "error_max_turns", is_error: true, errors: ["max turns"], session_id: "sess-1" },
  ]], log2);
  const pool2 = new WarmPool({ system: "s", defaultModel: "haiku", mcpUrl: (k: string) => `x/${k}`, mcpToken: "t", maxTurns: 5, cwd: ".", spare: false }, q2);
  cold = 0;
  const r2 = await runJob({ id: "job_bbbbbbbb2", kind: "talk", input: { text: "add milk", conversation: "talk-x", mode: "voice" } }, { ...deps, warm: pool2 });
  assert.equal(r2.result.ok, false);
  assert.equal(cold, 0);
  assert.equal(r2.result.meta.mode, "voice");
  assert.match(log2.prompts[0], / · voice\]\nadd milk$/);

  // Replies never use the warm pool.
  cold = 0;
  await runJob({ id: "job_bbbbbbbb3", kind: "reply", input: { text: "move it" } }, { ...deps, warm: pool2 });
  assert.equal(cold, 1);
  pool.closeAll(); pool2.closeAll();
});

test("runJob: persona and timings go into the answer", async () => {
  const cfg = { server: "x", model: "haiku", bigModel: "sonnet", maxTurns: 8, warm: false, spare: false };
  const r = await runJob({ id: "job_cccccccc1", kind: "talk", input: { text: "when's the oil due", conversation: "talk-p" } }, {
    cfg, mcpToken: "t", mcpUrl: (id: string) => `u/${id}`,
    brain: async (q: any) => ({ ok: true, text: "400 miles.", persona: "dipstick", sessionId: "s", model: q.model, turns: 2, timings: { init_ms: 800, first_text_ms: 1500, tools: 1, warm: false } }),
  });
  assert.equal(r.result.persona, "dipstick");
  assert.equal(r.result.meta.init_ms, 800);
  assert.equal(r.result.meta.first_text_ms, 1500);
  assert.equal(r.result.meta.warm, false);
});

test("progress sender: throttled, newest wins, flush, stops after a 404", async () => {
  const sent: string[] = [];
  const p = progressSender(async (t) => { sent.push(t); }, 50);
  p.push("a"); p.push("ab"); p.push("abc");
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(sent, ["abc"]);
  p.push("abcd");
  await p.flush();
  assert.deepEqual(sent, ["abc", "abcd"]);
  await p.flush();
  assert.deepEqual(sent, ["abc", "abcd"], "nothing new, nothing sent");

  const tries: string[] = [];
  const old = progressSender(async (t) => { tries.push(t); throw new ApiError("not found", 404); }, 10);
  old.push("x");
  await old.flush();
  old.push("y");
  await old.flush();
  assert.deepEqual(tries, ["x"], "an old jarvis-core without the route isn't hammered");
});

test("control server: warm session keys map to their job", async () => {
  const seen: string[] = [];
  const tools = { list: fakeTools.list, call: async (_n: string, _a: unknown, jobId: string) => { seen.push(jobId); return { ok: true, result: {} }; } };
  const server = await startControl({ port: 0, trayToken: "a", mcpToken: "m", tools, onAction: () => {}, jobFor: (k) => (k === "ses_abcdefghijkl" ? "job_mapped0001" : undefined) });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const callTool = (key: string) => fetch(`${base}/mcp/${key}`, { method: "POST", headers: { authorization: "Bearer m" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "current_time" } }) });
  await callTool("ses_abcdefghijkl");
  await callTool("ses_zzzzzzzzzzzz");
  await callTool("job_direct0001");
  assert.deepEqual(seen, ["job_mapped0001", "ses_zzzzzzzzzzzz", "job_direct0001"]);
  server.close();
});

test("link: the answer is posted straight away, not after the heartbeat (the ~20 s bug)", async () => {
  const { handle } = await import("../src/link.js");
  const calls: { path: string; at: number }[] = [];
  const t0 = Date.now();
  const post = (async (_d: any, _m: string, path: string) => { calls.push({ path, at: Date.now() - t0 }); return {}; }) as any;
  await handle({ device: {} as any, stopped: () => false, post, beatMs: 30_000,
    run: async (_job, progress) => { progress("Right."); return { ok: true, text: "Right.", meta: {} }; } },
    { id: "job_ffffffff1", kind: "talk", input: { text: "hi" } });
  const result = calls.find((c) => c.path.endsWith("/result"));
  assert.ok(result, "result posted");
  assert.ok(result!.at < 1000, `result took ${result!.at} ms`);
  assert.ok(calls.some((c) => c.path.endsWith("/progress")), "progress flushed before the result");
  assert.ok(calls.findIndex((c) => c.path.endsWith("/progress")) < calls.findIndex((c) => c.path.endsWith("/result")));
});

test("progress goes out at least every 0.3 s (session 13: phone speaks sooner)", () => {
  assert.ok(PROGRESS_MS <= 300, `PROGRESS_MS is ${PROGRESS_MS}`);
});

// ===== session 13: snapshot for the brain, faster pickup =====
const { ContextCache, snapshotBlock, markGiven, resetGiven } = await import("../src/context.js");
const { HOLD_MS } = await import("../src/link.js");

test("snapshot: each conversation gets it once per version; replies always; failures don't mark it", async () => {
  resetGiven();
  const cfg = { server: "x", model: "haiku", bigModel: "sonnet", maxTurns: 8, warm: false, spare: false };
  let snap: any = { text: "Calendar today: 10:00 dentist.", at: 100 };
  const seen: any[] = [];
  let fail = false;
  const deps = {
    cfg, mcpToken: "t", mcpUrl: (id: string) => `http://127.0.0.1:47821/mcp/${id}`, snapshot: () => snap,
    brain: async (r: any) => { seen.push(r); return fail ? { ok: false, error: "boom", model: r.model } : { ok: true, text: "Dentist at ten.", sessionId: "s1", model: r.model, turns: 1 }; },
  };
  fail = true;
  await runJob({ id: "job_ssssssss0", kind: "talk", input: { text: "what's on", conversation: "talk-s" } }, deps);
  fail = false;
  const a = await runJob({ id: "job_ssssssss1", kind: "talk", input: { text: "what's on", conversation: "talk-s" } }, deps);
  assert.match(seen.at(-1).prompt, /^\[Snapshot from the Jarvis server/, "still sent after a failed job");
  assert.match(seen.at(-1).prompt, /10:00 dentist[\s\S]*\[End of snapshot\][\s\S]*what's on$/);
  assert.equal(a.result.meta.snapshot, true);
  await runJob({ id: "job_ssssssss2", kind: "talk", input: { text: "and tomorrow", conversation: "talk-s" } }, deps);
  assert.doesNotMatch(seen.at(-1).prompt, /Snapshot/, "same snapshot isn't repeated in a conversation");
  snap = { text: "Calendar today: nothing.", at: 200 };
  await runJob({ id: "job_ssssssss3", kind: "talk", input: { text: "now?", conversation: "talk-s" } }, deps);
  assert.match(seen.at(-1).prompt, /Calendar today: nothing/, "a new snapshot is sent");
  await runJob({ id: "job_ssssssss4", kind: "reply", input: { text: "move it" } }, deps);
  await runJob({ id: "job_ssssssss5", kind: "reply", input: { text: "and that" } }, deps);
  assert.match(seen.at(-1).prompt, /Snapshot/, "replies always get it");
  snap = null;
  await runJob({ id: "job_ssssssss6", kind: "talk", input: { text: "hi", conversation: "talk-n" } }, deps);
  assert.equal(seen.at(-1).prompt.startsWith("["), true);
  assert.doesNotMatch(seen.at(-1).prompt, /Snapshot/, "no snapshot = plain message");
  assert.match(systemPrompt({ kind: "talk" }), /# Snapshot/);
  assert.match(systemPrompt({ kind: "talk" }), /no filler openers/);
  assert.equal(snapshotBlock(null, "x"), "");
  markGiven(null, { text: "x", at: 1 }); // no-op
});

test("snapshot cache: refreshes when due, keeps the last good one, goes stale after 15 min", async () => {
  let now = 1_000_000;
  let n = 0;
  let broken = false;
  const c = new ContextCache(async (age) => { n++; if (broken) throw new Error("404"); return { text: `snap ${n} age ${age}`, at: n }; }, {}, () => now);
  assert.equal(c.due(), true);
  await c.refresh();
  assert.equal(c.current()?.text, "snap 1 age 60");
  assert.equal(c.due(), false);
  now += 61_000;
  assert.equal(c.due(), false, "idle: every 5 min");
  c.talked();
  assert.equal(c.due(), true, "talking: every minute");
  broken = true;
  await c.refresh();
  assert.equal(c.current()?.text, "snap 1 age 60", "a failed fetch keeps the last good one");
  now += 16 * 60_000;
  assert.equal(c.current(), null, "too old to trust");
  assert.ok(HOLD_MS <= 12_000, "short hold = 0.5 s pickup on jarvis-core");
});

test("brain tuning: low effort, no thinking, no tool search by default; config can undo it", async () => {
  const { brainOptions, setTuning } = await import("../src/brain.js");
  const req = { system: "s", model: "haiku", mcpUrl: "u", mcpToken: "t", maxTurns: 4, cwd: "." };
  const o: any = brainOptions(req, new AbortController());
  assert.equal(o.effort, "low");
  assert.deepEqual(o.thinking, { type: "disabled" });
  assert.equal(o.env.ENABLE_TOOL_SEARCH, "false");
  setTuning({ effort: undefined, thinking: "adaptive", toolSearch: true });
  const o2: any = brainOptions(req, new AbortController());
  assert.equal(o2.effort, undefined);
  assert.deepEqual(o2.thinking, { type: "adaptive" });
  assert.equal(o2.env.ENABLE_TOOL_SEARCH, undefined);
  setTuning({ effort: "low", thinking: "disabled", toolSearch: false });
});
