// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9213, #9392) Texts built from pieces, which grow in shared data, and the texts of whole numbers. Each program runs
 * compiled and in the JS engine; `hash` reads every character.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const HASH = `function hash(s) { let h = s.length | 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; }`;
const START = `const start = "start".repeat(20);`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "offsets and lone surrogates across short joins": `
    const source = ("æ\u0000😀Zβ" + "ab".repeat(34)).repeat(2);
    let sum = 0;
    for (let n = 0; n <= 65; n++) {
      const left = source.slice(3, 3 + n);
      for (const width of [0, 1, 2, 15, 16, 17, 63, 64, 65]) {
        const right = source.slice(1, 1 + width);
        const first = left + right;
        const second = right + left;
        sum = (Math.imul(sum, 31) + hash(first)) | 0;
        sum = (Math.imul(sum, 31) + hash(second)) | 0;
        sum = (Math.imul(sum, 31) + hash(left) + hash(right)) | 0;
      }
    }
    return sum;
  `,
  "several appends with a saved intermediate value": `
    let sum = 0;
    for (let i = 0; i < 80; i++) {
      let text = "";
      for (let j = 0; j < 5; j++) {
        if (text) text += (i + j) % 3 ? ":" : "";
        const prefix = text;
        text += "🍐abcdef".slice(j, j + i % 8);
        sum = (Math.imul(sum, 31) + hash(prefix)) | 0;
      }
      sum = (Math.imul(sum, 31) + hash(text)) | 0;
    }
    return sum;
  `,
  "older texts after the text grew": `${START} const old = []; let s = start; for (let i = 0; i < 200; i++) { s += "w" + i; old.push(s); } let a = 0; for (const o of old) a = (a * 17 + hash(o)) | 0; return a;`,
  "texts that grow from the same one": `${START} let s = start; for (let i = 0; i < 9; i++) s += i; let a = s, b = s; for (let i = 0; i < 50; i++) { a += "a" + i; b += "b" + i; } return hash(a) ^ (hash(b) >>> 1) ^ (hash(s) >>> 2);`,
  "a text longer than the largest tail": `let s = ""; for (let i = 0; i < 30000; i++) s += "p" + i + ";"; return hash(s);`,
  "texts that go on from a full tail": `${START} let s = start; for (let i = 0; i < 65; i++) s += "x"; let a = 0; for (let i = 0; i < 9; i++) { const t = s + "cd" + i; a = (a * 31 + hash(t + t)) | 0; } return a ^ hash(s);`,
  "pieces around the limits": `${START} let a = 0; for (const n of [0, 1, 15, 16, 17, 63, 64, 65, 66, 4096, 32768, 32769]) { let s = start; for (let i = 0; i < 5; i++) s += String.fromCharCode(97 + i).repeat(n); a = (a * 31 + hash(s)) | 0; } return a;`,
  "a text read between two pieces": `${START} let s = start, a = 0; for (let i = 0; i < 90; i++) { s += "k" + i; if (i % 7 === 0) a = (a * 31 + hash(s)) | 0; } return a;`,
  "pieces in front": `let s = ""; for (let i = 0; i < 500; i++) s = i + "," + s; return hash(s);`,
  "a text added to itself": `${START} let s = start; for (let i = 0; i < 6; i++) { s += "z"; s += s; } return hash(s);`,
  "ropes on both sides": `${START} const tree = (d) => (d ? tree(d - 1) + d + tree(d - 1) : start); return hash(tree(6));`,
  "a text in a field and in a closure": `${START} class Out { constructor() { this.s = start; } add(x) { this.s += x; return this; } } const o = new Out(); let t = start; const add = (x) => { t += x; }; for (let i = 0; i < 99; i++) { o.add("f" + i); add(i + "c"); } return hash(o.s) ^ (hash(t) >>> 1);`,
  "texts as keys": `${START} const o = {}, m = new Map(); let s = start; for (let i = 0; i < 40; i++) { s += i % 10; o[s] = i; m.set(s, i); } let k = start, a = 0; for (let i = 0; i < 40; i++) { k += i % 10; a += o[k] * 3 + m.get(k); } return a;`,
  "short texts by single characters": `const words = "the quick brown foxes, jumping; over 0123456789 lazy dogs"; let a = 0, w = ""; for (let r = 0; r < 3; r++) for (const c of words) { if (c === " ") { a = (a * 31 + hash(w)) | 0; w = ""; } else w += c; } return a ^ hash(w);`,
  "every prefix, and what goes on from it": `const all = [""]; for (let i = 0; i < 300; i++) all.push(all[i] + String.fromCharCode(97 + (i % 26))); let a = 0; for (const p of all) { const x = p + "1", y = p + "22", z = x + "3"; a = (a * 31 + hash(x) + hash(y) * 3 + hash(z) * 7 + hash(p)) | 0; } return a;`,
  "a prefix of every length with a piece of every length": `let a = 0; const letters = "abcdefghij".repeat(14); for (let i = 0; i < 135; i += 3) for (let j = 0; j < 68; j++) { const t = letters.slice(0, i) + letters.slice(j, j + j); const u = t + "-", v = t + "+"; a = (a * 31 + hash(u + v) + hash(t)) | 0; } return a;`,
  "parts, comparisons and searches of a text that goes on growing": `let s = "", a = 0; const parts = []; for (let i = 0; i < 700; i++) { s += "abc"[i % 3]; const cut = s.slice(i >> 1); if (i % 50 === 0) parts.push(cut, s); a = (a * 31 + (s === cut + "" ? 1 : 0) + s.lastIndexOf("ca") + (s < cut ? 1 : 2) + (s.charAt(i) + "z").length) | 0; } for (const p of parts) a = (a * 17 + hash(p) + hash(p.toUpperCase()) + hash(p + "!")) | 0; return a;`,
  "short texts that grew, as keys": `const o = {}, m = new Map(); let s = "k"; for (let i = 0; i < 90; i++) { s += i % 10; o[s] = i; m.set(s, i); } let a = 0; for (const k of Object.keys(o)) a = (a * 31 + o[k] + m.get(k) + hash(k)) | 0; let k = "k"; for (let i = 0; i < 90; i++) { k += i % 10; a = (a * 7 + (k in o ? 1 : 0) + m.get(k)) | 0; } return a;`,
  "splits of a text that goes on growing": `let s = "k", a = 0; for (let i = 0; i < 90; i++) { s += i % 5 === 4 ? "," : i % 10; for (let t = 0; t < 3; t++) { const parts = s.split(t === 1 ? "1" : ","); a = (a * 31 + parts.length + hash(parts[parts.length - 1]) + hash(parts[0])) | 0; } } return a;`,
  "numbers as texts": `let a = 0; for (const v of [0, -0, 1, 9, 10, 1023, 1024, 65535, 4294967295, 4294967296, 9007199254740991, 1e21, -1, -1024, 0.5, -2.25, 1e-7, NaN, Infinity, -Infinity]) for (let r = 0; r < 2; r++) a = (a * 31 + hash("" + v)) | 0; return a;`,
  "three to nine parts at once": `const f = (a, b, c) => hash(a + b + c + "|" + a + "|" + b + "|" + (c + a + b) + (a + "." + b + "." + c + "." + a + "." + b) + \`\${a}-\${b}\`); return f("x", 7, null) ^ (f(undefined, -0, "é") >>> 1) ^ (f(true, 2 ** 32, 0.5) >>> 2);`,
};

/** Random steps over a pool of texts: joining, growing, cutting, reading and using them as keys. */
const RANDOM = `
let state = 0;
function next(n) { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return (state >>> 8) % n; }
function steps(seed) {
  state = seed; let a = 0; const pool = ["", "a", "é😀", "0123456789abcdef0", "q".repeat(70), "w".repeat(300)];
  for (let step = 0; step < 60; step++) {
    const i = next(6), j = next(6), k = next(6), op = next(7);
    if (op === 0) pool[i] = pool[j] + pool[k];
    else if (op === 1) { let s = pool[j]; const n = next(300); for (let t = 0; t < n; t++) s += "w" + t + ";"; pool[i] = s; }
    else if (op === 2) { let s = pool[j]; const old = []; for (let t = 0; t < 40; t++) { s += pool[k].slice(0, next(30)); if (t % 7 === 0) old.push(s); } pool[i] = s; for (const o of old) a = (Math.imul(a, 17) + hash(o)) | 0; pool[k] = old[2] + "!"; }
    else if (op === 3) { let s = pool[j]; for (let t = 0; t < 30; t++) s = t + s; pool[i] = s; }
    else if (op === 4) pool[i] = pool[j].slice(next(20), 5 + next(400));
    else if (op === 5) { let s = pool[i], u = s; for (let t = 0; t < 25; t++) { s += "s" + t; if (t & 1) u = s + "u"; u += "v"; } pool[i] = u; pool[j] = s; }
    else { const o = {}; o[pool[j]] = 1; o[pool[k]] = 2; a = (a + Object.keys(o).length * 3 + (o[pool[j] + ""] | 0)) | 0; }
    for (let t = 0; t < 6; t++) if (pool[t].length > 6000) pool[t] = pool[t].slice(1000, 1400);
  }
  for (const s of pool) a = (Math.imul(a, 31) + hash(s)) | 0;
  return a;
}`;

describe.each(["wasmgc", "linear"] as const)("texts built from pieces on %s", (backend) => {
  const answersAsTheEngine = async (program: NumberProgram): Promise<void> => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  };
  it.each(Object.entries(PROGRAMS))("%s", (_name, body) => answersAsTheEngine([HASH, body]));

  it("random steps", () =>
    answersAsTheEngine([
      HASH + RANDOM,
      `let a = 0; for (let seed = 1; seed <= 60; seed++) a = (Math.imul(a, 31) + steps(seed)) | 0; return a;`,
    ]));
});
