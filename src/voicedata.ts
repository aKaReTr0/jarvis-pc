/**
 * Jarvis voice training data (session 12): reads the training script out loud in Adam's ElevenLabs Jarvis voice
 * and saves one WAV per line + a transcript, ready to fine-tune a free Piper voice that runs on the phone.
 *
 *   npm.cmd run voice:data                          (asks for the ElevenLabs API key; the whole script is ~33,000 credits)
 *   npm.cmd run voice:data -- --max-chars 10000     (spend less in one go)
 *
 * Safe to stop and re-run: lines already saved are skipped, nothing is spent twice. It refuses to spend into the
 * last 15,000 credits (those are for the live ElevenLabs Jarvis until it's cancelled).
 * Output (default %USERPROFILE%\JarvisVoice): wavs\jv0001.wav … (22,050 Hz, 16-bit mono) and metadata.csv
 * ("jv0001|text", the LJSpeech layout Piper training reads). The key is never stored.
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_VOICE = "Afo2YF3zXd0mbu8YPBU5"; // Adam's Jarvis voice (2026-12-05)
const API = "https://api.elevenlabs.io";
const RATE = 22050;
const RESERVE = 15_000;

// ---------- the script ----------

/** Lines from a corpus file (skips blanks and # comments). */
export function readCorpus(path: string): string[] {
  return readFileSync(path, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/** Small seeded random, so the generated lines (and their ids) are the same on every run. */
function rng(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
/** Numbers in words (as Jarvis says them), 0 – 999,999. Written out so the voice and the transcript agree. */
export function words(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " and " + words(n % 100) : "");
  return words(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? (n % 1000 < 100 ? " and " : ", ") + words(n % 1000) : "");
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ORD = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first"];
const SHOPS = ["Tim Hortons", "Canadian Tire", "Princess Auto", "the Esso", "Costco", "No Frills", "the Beer Store", "Home Depot", "Amazon", "the LCBO", "Shoppers", "Metro"];
const CARDS = ["the Brim", "the CIBC Visa", "chequing", "the Visa"];
const BILLS = ["hydro", "the phone bill", "car insurance", "the internet", "rent", "the gas bill", "Netflix", "the gym"];
const TOOLS = ["half-inch end mill", "three-quarter drill", "quarter-inch carbide drill", "two-inch face mill", "boring bar", "parting tool", "spot drill", "reamer"];
const METALS = ["forty-one forty", "six oh six one aluminium", "three oh four stainless", "mild steel", "brass", "cast iron", "tool steel", "Delrin"];

/** Generated lines: money, times, dates, mileage and shop numbers, all said the way Jarvis says them. */
export function generated(count = 180): string[] {
  const r = rng(20261205);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const money = () => { const d = Math.floor(r() * (r() < 0.5 ? 60 : 1500)) + 1; const c = Math.floor(r() * 100); return `${words(d)} dollar${d === 1 ? "" : "s"}${c ? ` and ${words(c)} cent${c === 1 ? "" : "s"}` : ""}`; };
  const time = () => { const h = 1 + Math.floor(r() * 12); const m = pick([0, 0, 15, 30, 45, 10, 20, 5]); const ap = pick(["in the morning", "in the afternoon", "in the evening", "", ""]); const mm = m === 0 ? "o'clock" : m < 10 ? `oh ${words(m)}` : words(m); return `${words(h)} ${mm}${ap ? " " + ap : ""}`; };
  const date = () => `${pick(DAYS)} the ${ORD[1 + Math.floor(r() * 31)]}`;
  const date2 = () => `${pick(MONTHS)} ${ORD[1 + Math.floor(r() * 28)]}`;
  const T: (() => string)[] = [
    () => `Logged ${money()} at ${pick(SHOPS)}, on ${pick(CARDS)}.`,
    () => `${cap(pick(BILLS))} is ${money()}, due ${date()}.`,
    () => `You've got ${money()} left in fun money until payday.`,
    () => `The balance on ${pick(CARDS)} is ${money()}.`,
    () => `Your meeting is at ${time()}.`,
    () => `I've set a reminder for ${time()}, ${date()}.`,
    () => `That's booked for ${date2()} at ${time()}.`,
    () => `The Ranger's at ${words(150000 + Math.floor(r() * 90000))} kilometres.`,
    () => `Next oil change at ${words(200000 + Math.floor(r() * 30) * 1000)} kilometres.`,
    () => `For a ${pick(TOOLS)} in ${pick(METALS)}, run about ${words(200 + Math.floor(r() * 30) * 100)} R P M.`,
    () => `Hold it to plus or minus ${pick(["half a thou", "one thou", "two thou", "five tenths", "a thou and a half"])}.`,
    () => `The part measures ${words(Math.floor(r() * 9) + 1)} point ${[0, 0, 0].map(() => { const d = Math.floor(r() * 10); return d ? words(d) : "oh"; }).join(" ")} inches.`,
    () => `It's ${pick(["minus", "plus", ""])} ${words(Math.floor(r() * 30))} degrees in Lindsay right now.`,
    () => `You have ${words(1 + Math.floor(r() * 9))} tasks due ${pick(["today", "tomorrow", "this week", "on " + pick(DAYS)])}.`,
    () => `${cap(pick(["Number", "Item", "Task", "Order"]))} ${words(1 + Math.floor(r() * 99))} of ${words(100 + Math.floor(r() * 400))}.`,
  ];
  const out = new Set<string>();
  let guard = 0;
  while (out.size < count && guard++ < count * 20) out.add(pick(T)().replace(/\s+/g, " ").replace(/ ,/g, ","));
  return [...out];
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The whole script, interleaved (short, long, generated) so any first slice is a balanced mix. Ids are stable. */
export function script(dir: string): { id: string; text: string }[] {
  const lists = [readCorpus(join(dir, "corpus.txt")), readCorpus(join(dir, "corpus-long.txt")), generated()];
  const all: string[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) all.push(l[i]);
  return all.map((text, i) => ({ id: `jv${String(i + 1).padStart(4, "0")}`, text }));
}

// ---------- audio ----------

/** Raw 16-bit mono PCM → WAV. */
export function wav(pcm: Buffer, rate = RATE): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function ask(q: string, hidden = false): Promise<string> {
  let muted = false;
  const out = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stdout.write(chunk); cb(); } });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) => {
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(a.trim()); });
    muted = hidden;
  });
}

function arg(name: string, def: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const corpusDir = join(here, "..", "..", "voice-training");
  const out = arg("out", join(homedir(), "JarvisVoice"));
  const voice = arg("voice", DEFAULT_VOICE);
  const model = arg("model", "eleven_multilingual_v2");
  const maxChars = Number(arg("max-chars", "35000"));
  const lines = script(corpusDir);
  mkdirSync(join(out, "wavs"), { recursive: true });

  const todo = lines.filter((l) => !existsSync(join(out, "wavs", `${l.id}.wav`)));
  const total = lines.reduce((s, l) => s + l.text.length, 0);
  console.log(`Jarvis voice data → ${out}`);
  console.log(`Script: ${lines.length} lines, ${total} characters. Already saved: ${lines.length - todo.length}. This run may spend up to ${maxChars} credits.`);

  const key = process.env.ELEVENLABS_API_KEY || await ask("ElevenLabs API key (hidden, not stored): ", true);
  if (!key) { console.log("No key, nothing done."); process.exit(1); }
  const headers = { "xi-api-key": key, "content-type": "application/json" };

  const sub = await fetch(`${API}/v1/user/subscription`, { headers });
  if (!sub.ok) { console.log(`ElevenLabs said ${sub.status}: ${(await sub.text()).slice(0, 200)}. Check the key.`); process.exit(1); }
  const s: any = await sub.json();
  const left = Number(s.character_limit) - Number(s.character_count);
  const budget = Math.min(maxChars, left - RESERVE);
  console.log(`Credits left this month: ${left}. Keeping ${RESERVE} for the live Jarvis. Spending at most ${Math.max(0, budget)} now.`);
  if (budget <= 0) { console.log("Not enough credits to spare this month. Run it again after the plan resets."); return; }

  let spent = 0, saved = 0;
  for (const l of todo) {
    if (spent + l.text.length > budget) break;
    let tries = 0;
    for (;;) {
      const r = await fetch(`${API}/v1/text-to-speech/${voice}?output_format=pcm_22050`, {
        method: "POST", headers, body: JSON.stringify({ text: l.text, model_id: model }),
      });
      if (r.ok) {
        writeFileSync(join(out, "wavs", `${l.id}.wav`), wav(Buffer.from(await r.arrayBuffer())));
        spent += l.text.length; saved++;
        console.log(`${l.id}  ${spent}/${budget}  ${l.text.slice(0, 70)}`);
        break;
      }
      const body = (await r.text()).slice(0, 200);
      if ((r.status === 429 || r.status >= 500) && tries++ < 5) { console.log(`  busy (${r.status}), waiting…`); await new Promise((res) => setTimeout(res, 5000 * tries)); continue; }
      console.log(`Stopped: ElevenLabs said ${r.status}: ${body}`);
      writeMeta(out, lines);
      process.exit(1);
    }
  }
  writeMeta(out, lines);
  const have = lines.filter((l) => existsSync(join(out, "wavs", `${l.id}.wav`))).length;
  console.log(`\nDone: ${saved} new clips (${spent} credits). ${have} of ${lines.length} lines saved in total.`);
  if (have < lines.length) console.log("Run it again after the plan resets to finish the rest.");
}

/** metadata.csv for every saved clip (rewritten each run, so it always matches the wavs folder). */
function writeMeta(out: string, lines: { id: string; text: string }[]) {
  const rows = lines.filter((l) => existsSync(join(out, "wavs", `${l.id}.wav`))).map((l) => `${l.id}|${l.text}`);
  writeFileSync(join(out, "metadata.csv"), rows.join("\n") + "\n", "utf8");
}

if (/voicedata\.js$/i.test(process.argv[1] ?? "")) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
