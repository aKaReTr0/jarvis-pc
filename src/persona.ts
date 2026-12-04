/**
 * The brain's persona (prompts/jarvis.md = the live ElevenLabs Jarvis prompt minus phone-only bits) and the
 * model choice (doc 13): Haiku-level by default, the bigger model for money, machining maths or "think about it".
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
let cached: string | null = null;
export function basePrompt(): string {
  if (cached === null) cached = readFileSync(join(root, "prompts", "jarvis.md"), "utf8");
  return cached;
}

const BIG = [
  /\bthink (about|it through|hard|carefully)\b/i, /\bwork (it )?out\b/i, /\bcalculate\b/i,
  // money
  /\$\s?\d/, /\b(money|bills?|budget|payday|pay plan|paycheque|visa|brim|cibc|simplii|meridian|owe|owing|net worth|balance|interest|spent|spend|afford)\b/i,
  // machining maths
  /\b(rpm|sfm|ipr|ipm|feeds?|speeds?|chip ?load|tap drill|thread|tolerance|thou|mm|surface finish|depth of cut|taper|radius|chamfer)\b/i,
];

export function pickModel(text: string, cfg: { model: string; bigModel: string }): { model: string; why: string } {
  const hit = BIG.find((r) => r.test(text));
  return hit ? { model: cfg.bigModel, why: `matched ${hit.source.slice(0, 40)}` } : { model: cfg.model, why: "default" };
}

export interface JobCtx { kind: "talk" | "reply"; device?: string; about?: { kind?: string; title?: string; body?: string | null } }

/** Full system prompt for one job: the persona + where this message came from + the current time. */
export function systemPrompt(job: JobCtx, now = new Date()): string {
  const when = now.toLocaleString("en-CA", { timeZone: "America/Toronto", weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  const where = job.kind === "talk"
    ? `# This conversation\nAdam is typing to you in the Talk chat of the Jarvis app${job.device ? ` on his ${job.device}` : ""}. He's signed in behind his fingerprint. Plain text only (no markdown, no lists unless he asks), short: one to four sentences unless he asks for more. Follow-ups in this chat continue the same conversation.`
    : `# This message\nAdam typed this as a reply on a Jarvis notification${job.about?.title ? ` titled "${job.about.title}"` : ""}${job.about?.body ? ` (it said: "${job.about.body}")` : ""}. Your answer comes back to him as a new notification, so: one or two short sentences, plain text, the answer first. This is a one-shot: you can't ask him anything back and you can't confirm anything. Do what's safe to do now (add, move, tick off, look up), and for anything that needs his yes (sending, deleting, archiving) say what you've set up and tell him to say yes in Talk or to Claude.`;
  return `${basePrompt()}\n\n${where}\n\nRight now it's ${when} (Eastern).`;
}
