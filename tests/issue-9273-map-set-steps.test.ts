// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9273 — Map and Set: a Set keeps its keys once, a key is first compared as a reference and an int32 has one hash,
// and a program that iterates the entries of a Map, but writes no array, has what iterates them. Each compile takes
// seconds, so the sub-checks are batched.
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 300_000;

const STEPS: Readonly<Record<string, string>> = {
  // A small integer, the same number in a box, and one that a computation boxes anew.
  "a number is one key however it is held": `var m = new Map(), s = new Set(), r = [], big = [1073741823, 1073741824, -1073741824, -1073741825, 2147483647, -2147483648, 2147483648, -2147483649, 4294967296, 0.5];
for (var i = 0; i < 40; i++) { m.set(i, i); s.add(i / 2); }
for (var i = 0; i < 40; i++) r.push(m.get(i * 0.5 * 2), s.has(i * 0.25 * 2), m.has(i + 0.1));
for (var b of big) { m.set(b, "b" + b); s.add(b); }
for (var b of big) r.push(m.get(b / 3 * 3), m.get(b * 2 / 2), s.has(b + 0.0), m.has(b + 0.25));
print(r.join()); r = [];
r.push(m.get(-0), Object.is(Array.from(new Set([-0]))[0], 0), m.set(NaN, "nan").get(0 / 0), s.add(NaN).has(+"x"), m.size, s.size);
print(r.join());`,
  "a Set keeps each key once, also while it is changed during an iteration": `var s = new Set(), r = [], o = {}, f = function () {};
for (var i = 0; i < 20; i++) s.add("k" + i).add(i).add(i);
s.add(o).add(f).add(null).add(undefined).add(o);
s.forEach(function (v, k, own) { if (v !== k || own !== s) r.push("wrong"); if (typeof v === "number") { s.delete(v); if (v < 3) s.add("new" + v); } });
r.push(s.size, s.has(o), s.has({}), s.has(3), s.has("new2"), s.has(undefined));
for (var pair of s.entries()) if (pair[0] !== pair[1]) r.push("wrong");
print(r.join()); r = [];
s.delete(o); s.delete("k5");
for (var v of s) r.push(typeof v === "string" ? v : typeof v);
s.clear(); r.push(s.size, s.has(null));
for (var i = 0; i < 12; i++) s.add(i);
r.push(Array.from(s).join("/"), Array.from(s.values()).length, Array.from(s.keys()).length);
print(r.join());`,
  "a Map keeps a value apart from its key": `var m = new Map(), w = new WeakMap(), ws = new WeakSet(), r = [], k = {}, l = {};
m.set("a", "b").set("b", "a").set("a", "c").set(1, 1).set(1, 2).set(k, l).set(l, k);
w.set(k, 1).set(l, k); ws.add(k);
r.push(m.get("a"), m.get("b"), m.get(1), m.get(k) === l, m.get(l) === k, w.get(k), w.get(l) === k, ws.has(k), ws.has(l));
print(r.join()); r = [];
m.delete("a"); w.delete(k); ws.delete(k);
r.push(m.has("a"), m.get("a"), w.has(k), w.get(k), ws.has(k), m.size);
for (var v of m.values()) r.push(typeof v);
print(r.join());`,
};

it.each(Object.entries(STEPS))("%s, on both backends", (_name, body) => printsAsNode(body, ["wasmgc", "linear"]), SLOW);

/** Programs that write no array: `run(n)` iterates entries. */
const ENTRIES: Readonly<Record<string, string>> = {
  "one entry of a Set, without a Map": `const s = new Set(); for (let i = 1; i < n; i++) s.add(i); const [k, v] = s.entries().next().value; sum = k + v;`,
  "an object made of the entries": `const o = Object.fromEntries(m); for (const k in o) sum += k * o[k];`,
  "a pattern in the head of the loop": `for (const [k, v] of m) sum += k * v;`,
  "the entries by name": `for (const [k, v] of m.entries()) sum += k * v;`,
  "a pattern over an entry in a variable": `for (const e of m) { const [k, v] = e; sum += k * v; }`,
  "the entries of a Set": `for (const [k, v] of new Set(m.values()).entries()) sum += k * v;`,
  "a rest element": `for (const [k, ...rest] of m) sum += k * rest.length + rest[0];`,
};

const FILL = `const m = new Map(); for (let i = 0; i < n; i++) m.set(i, i * 3);`;

describe("a program without an array iterates", () => {
  it.each(Object.entries(ENTRIES))("%s", async (_name, loop) => {
    const body = `let sum = 0; ${loop.includes("new Set();") ? "" : FILL} ${loop} return sum;`;
    const files = {
      "lib.js": `export function total(n) { ${body} }`,
      "main.ts": `import { total } from "./lib.js"; export function run(n: number): number { return Number(total(n)); }`,
    };
    const result = await compileMulti(files, "main.ts", {
      ...laneOptions("wasmgc"),
      allowJs: true,
      skipSemanticDiagnostics: true,
      exceptionKindExport: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    expect((exports.run as (n: number) => number)(9)).toBe(new Function("n", body)(9));
  });
});
