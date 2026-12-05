import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generated, script, wav, words } from "../src/voicedata.js";

const dir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "voice-training");

test("numbers in words", () => {
  assert.equal(words(0), "zero");
  assert.equal(words(42), "forty-two");
  assert.equal(words(305), "three hundred and five");
  assert.equal(words(1206), "one thousand, two hundred and six");
  assert.equal(words(204300), "two hundred and four thousand, three hundred");
  assert.equal(words(2050), "two thousand and fifty");
});

test("generated lines are stable, unique and digit-free", () => {
  const a = generated(), b = generated();
  assert.deepEqual(a, b);
  assert.equal(new Set(a).size, a.length);
  assert.ok(a.length >= 150);
  for (const l of a) assert.doesNotMatch(l, /\d/, l);
});

test("script: interleaved, stable ids, nothing with digits or pipes", () => {
  const s = script(dir);
  assert.ok(s.length > 400, `${s.length} lines`);
  assert.equal(s[0].id, "jv0001");
  assert.equal(new Set(s.map((x) => x.id)).size, s.length);
  for (const l of s) { assert.doesNotMatch(l.text, /\d|\|/, l.text); assert.ok(l.text.length < 400); }
  assert.deepEqual(script(dir), s);
});

test("wav header", () => {
  const w = wav(Buffer.alloc(441), 22050);
  assert.equal(w.toString("ascii", 0, 4), "RIFF");
  assert.equal(w.readUInt32LE(24), 22050);
  assert.equal(w.readUInt32LE(40), 441);
  assert.equal(w.length, 485);
});
