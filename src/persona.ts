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

export interface JobCtx { kind: "talk" | "reply"; device?: string; mode?: "voice"; about?: { kind?: string; title?: string; body?: string | null } }

const HATS = `# Hats and voices\nThe app speaks your answers with a different voice per hat. When you answer wearing Dipstick's hat (the garage) or Foreman's hat (machining, the shop), start that reply with [Dipstick] or [Foreman]. Plain Jarvis answers get no tag. The tag is stripped before Adam sees or hears it.`;

const VOICE = `# Spoken messages\nMessages marked "voice" were spoken by Adam and your answer is read out loud by a speech voice, often while he's driving or working. Write it the way you'd say it: short sentences, no lists, no markdown, no symbols or emoji, no URLs; dates and times as people say them ("Tuesday at ten thirty"). Two or three sentences unless he asks for more. Speech recognition can mishear a word: go with the obvious meaning, and only ask back when a wrong guess would matter (money, dates, sending or deleting). The app already says "Right." the instant he stops talking, so don't open with "Right" yourself; go straight to the answer. If you do need a tool, ALWAYS say a few words first, before the tool call ("Checking the calendar."), so he never sits in silence.`;

const SNAPSHOT = `# Snapshot\nSome messages start with a [Snapshot] block from the Jarvis server: today's and tomorrow's work day and calendar, tasks due (with task ids), bills due soon, what's due on the vehicles, the shopping list and the weather. The newest one replaces any earlier one. When it answers the question, answer straight from it with no tool call: that's what makes you fast. Use the tools when it doesn't cover the question, to change anything, when Adam says it's wrong or asks you to check, and for anything you changed yourself since that snapshot. Don't read it out wholesale; answer what he asked. Money beyond the bills listed (balances, pay plan, spending) always comes from the fin_ tools.`;

/**
 * Full system prompt for one job: the persona + where messages come from.
 * Talk is the same for every message and device (the time, device and voice/typed go in front of each
 * message, see talkMessage), so one warm Claude session can serve a whole conversation.
 */
export function systemPrompt(job: JobCtx, now = new Date()): string {
  if (job.kind === "talk") {
    return `${basePrompt()}\n\n# This conversation\nAdam talks to you from the Talk chat of the Jarvis app on his phone or Tab, by typing or by voice. He's signed in behind his fingerprint. Each message starts with a short [time · device · typed/voice] line from the app (not from Adam). Typed: plain text only (no markdown, no lists unless he asks), short, one to four sentences unless he asks for more. Follow-ups continue the same conversation.\n\n${VOICE}\n\n${SNAPSHOT}\n\n${HATS}`;
  }
  const where = `# This message\nAdam typed this as a reply on a Jarvis notification${job.about?.title ? ` titled "${job.about.title}"` : ""}${job.about?.body ? ` (it said: "${job.about.body}")` : ""}. Your answer comes back to him as a new notification, so: one or two short sentences, plain text, the answer first. This is a one-shot: you can't ask him anything back and you can't confirm anything. Do what's safe to do now (add, move, tick off, look up), and for anything that needs his yes (sending, deleting, archiving) say what you've set up and tell him to say yes in Talk or to Claude.`;
  return `${basePrompt()}\n\n${where}\n\n${SNAPSHOT}\n\nRight now it's ${when(now)} (Eastern).`;
}

function when(now: Date) {
  return now.toLocaleString("en-CA", { timeZone: "America/Toronto", weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A Talk message as Claude sees it: "[Saturday, December 5, 2026 at 2:14 a.m. · Adam s26+ · voice]\n<text>". */
export function talkMessage(job: JobCtx, text: string, now = new Date()): string {
  return `[${when(now)} Eastern · ${job.device ?? "Jarvis app"} · ${job.mode === "voice" ? "voice" : "typed"}]\n${text}`;
}
