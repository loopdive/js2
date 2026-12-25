// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9239) JSON.stringify of plain data, which one writer puts into one buffer, and of every kind of value that writer
 * leaves to the general algorithm; JSON.parse with its kept names, exact numbers and direct properties. Each program
 * runs compiled and in the JS engine and answers a hash of what it wrote.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const HASH = `
function hash(s) { let h = s.length | 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; }
function text(f) { try { return String(f()); } catch (e) { return "error " + e.name; } }
function texts(values) { let all = ""; for (let i = 0; i < values.length; i++) all += i + ":" + text(() => JSON.stringify(values[i])) + "\\n"; return hash(all); }
function show(v) {
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  if (v === null || typeof v !== "object") return typeof v + String(v);
  let s = "";
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) s += show(v[i]) + ","; return "[" + s + "]"; }
  for (const k of Object.keys(v)) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    s += k + (d.writable && d.enumerable && d.configurable ? "" : "!") + show(v[k]) + ",";
  }
  return "{" + s + (Object.getPrototypeOf(v) === Object.prototype ? "}" : "?");
}
function parsed(all) { let s = ""; for (const t of all) s += text(() => show(JSON.parse(t))) + "\\n"; return hash(s); }`;

const parsing = (texts: readonly string[]): string => `return parsed(${JSON.stringify(texts)});`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "primitives and wrappers": `return texts([null, true, false, undefined, "", "a", new Number(3), Object("s"), Object(false), { n: new Number(3) }, Symbol("s"), () => 1]);`,
  numbers: `return texts([0, -0, 1, -7, 9, 10, 99, 100, 1.5, -2147483648, 2147483647, 2147483648, -2147483649, 1073741823, 1073741824, -1073741825, 123456789012, 1e21, 1e-7, -5e-324, 0.1, NaN, Infinity, -Infinity]);`,
  "strings with escapes": `let all = ""; for (let i = 0; i < 160; i++) all += String.fromCharCode(i); return texts([all, "\\ud800x", "x\\udc00", "\\ud83d\\ude00", "x".repeat(500) + "\\t", [all, all], { [all]: all }, "q\\"b\\\\s/", "\\u2028\\uffff"]);`,
  arrays: `const named = [1, 2]; named.x = 5; const holes = []; holes[3] = 1; const short = [1, 2]; short.length = 4; return texts([[], [1, 2, 3], [undefined, null], [() => 1], [[], [[]]], named, holes, short, ["a", [1.5, true]]]);`,
  "objects and the order of their names": `const again = { x: 1, y: 2 }; delete again.x; again.x = 3; const many = {}; for (let i = 0; i < 200; i++) { many["k" + i] = i; if (i % 3) delete many["k" + i]; } return texts([{}, { a: undefined }, { a: undefined, b: 1 }, { b: 1, a: 2, 2: 3, 1: 4 }, { "": 1, " k": 2 }, { a: 1, b: "x", c: [{ d: null }, {}] }, again, many, { f() {}, g: 1 }]);`,
  "objects that are not plain": `const hidden = {}; Object.defineProperty(hidden, "h", { value: 1, enumerable: false }); hidden.v = 2; hidden[Symbol("s")] = 1; return texts([{ get x() { return 9; } }, { a: 1, get x() { return 9; } }, Object.create({ z: 1 }), Object.freeze({ p: 1 }), Object.create(null), { __proto__: null, q: 1 }, new Map([[1, 2]]), new Set([1]), /x/g, hidden, Object.setPrototypeOf([1], Object.prototype), Object.setPrototypeOf(new Number(4), Object.prototype)]);`,
  "toJSON wherever it stands": `const own = [1, 2]; own.toJSON = () => "arr"; let a = texts([{ toJSON() { return 5; } }, [{ toJSON(k) { return "k" + k; } }], { a: 1, b: { toJSON: 3 } }, own]); for (const prototype of [Array.prototype, Object.prototype]) { prototype.toJSON = function () { return typeof this; }; a = (a * 31 + texts([{ a: [1] }, [2]])) | 0; delete prototype.toJSON; a = (a * 31 + texts([{ a: [1] }])) | 0; } return a;`,
  "side effects of a getter behind plain data": `let calls = 0; const o = { a: [1, { b: 2 }], get c() { calls++; return this.a.length; } }; const t = JSON.stringify([o, o]); return hash(t) * 8 + calls;`,
  "deep data and cycles": `const root = {}; let o = root; for (let i = 0; i < 300; i++) { o.n = { i }; o = o.n; } const cycle = { a: 1 }; cycle.self = [cycle]; const shared = { s: 1 }; return texts([root, cycle, [shared, shared]]);`,
  "texts too long for one buffer": `const a = "x".repeat(2 ** 24), b = "\\u0001".repeat(3000); return JSON.stringify([a, a, a, [a, { [a]: a }]]).length + JSON.stringify("y".repeat(2 ** 26)).length + texts([b, [b, { [b]: b + "\\n" }]]);`,
  "an object that had many names": `const o = { first: 1 }; for (let i = 0; i < 5000; i++) { o["k" + i] = i; delete o["k" + i]; } o.last = [o.first]; const m = {}; for (let i = 0; i < 40; i++) { m["k" + i] = i; if (i > 3) delete m["k" + (i - 2)]; } return texts([o, m, [m, o]]);`,
  "names met again": parsing([
    '[{"id":1,"name":"a"},{"name":"b","id":2},{"id":3,"idx":4,"":5}]',
    '{"a":1,"b":2,"a":3,"__proto__":4,"toString":5,"2":6,"1":7}',
    '{"\\u0061":1,"a":2,"é":3,"a\\nb":4,"𝄞":5}',
    `{${Array.from({ length: 200 }, (_, i) => `"k${i}":${i},"k${i % 7}":0`).join(",")}}`,
  ]),
  "numbers of every kind": parsing([
    "[0,-0,1,-1,1.5,-0.0,0.1,100000,2147483648,9007199254740991,9007199254740993,12345678901234567890]",
    "[0.12345678901234567,-0.12345678901234567,0.1234567890123456789,9999999999999999999,99999999999999999999.5]",
    "[1e21,1E+2,1e-7,1e4294967297,1e-4294967297,1.7976931348623157e308,1e400,5e-324,2e-324,123e-20]",
    `[0.${"0".repeat(40)}1,${"9".repeat(330)},0.${"0".repeat(330)}7]`,
  ]),
  "texts that are no JSON": parsing([
    ...["", " ", "nul", "01", "1.", "1e", "-", "-a", '"', "[1,]", "{", '{"a', '{"a\\', '{"a\\u12', '{"a\nb":1}'],
    ...['{"a":1,}', "{a:1}", '{"a" 1}', '{"a":1 "b":2}', '{"a":}', "{1:2}", '{"a":1}x'],
  ]),
  "what a program does with a parsed object": `const p = JSON.parse('{"a":1,"b":2,"a":3}'); p.c = 4; delete p.b; p.b = 5; p[2] = 1; const q = JSON.parse('{"a":1,"b":[1,2,{"c":3}],"a":7}', (k, v) => (typeof v === "number" ? v + 1 : v)); return hash(show(p) + JSON.stringify(q) + ("a" in p) + p.a);`,
};

/** Random data, written, read again and written once more. */
const RANDOM = `
let state = 0;
function next(n) { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return (state >>> 8) % n; }
const names = ["a", "b", "id", "name", "é", "x y", "q\\"", "0", "12", "", "a longer name of a property"];
function data(depth) {
  const kind = next(depth > 4 ? 7 : 10);
  if (kind === 0) return next(2) ? null : next(2) === 1;
  if (kind === 1) return next(8388608) - 4194304;
  if (kind === 2) return (next(8388608) * 8388608 + next(8388608)) / 2 ** next(80);
  if (kind === 3) return next(1000) / 8;
  if (kind < 7) return names[next(11)] + String.fromCharCode(next(300)) + next(50);
  if (kind === 7) { const a = []; for (let n = next(6); n > 0; n--) a.push(data(depth + 1)); return a; }
  const o = {}; for (let n = next(8); n > 0; n--) o[names[next(11)]] = data(depth + 1); return o;
}`;

describe.each(["wasmgc", "linear"] as const)("JSON of plain data on %s", (backend) => {
  const answersAsTheEngine = async (program: NumberProgram): Promise<void> => {
    const source = numberProgramSource(program);
    // The wider module, whose foreign references are no plain ones, validates only where every conversion is right.
    const built = await buildNumberProgram(source, backend, backend === "wasmgc");
    expect(built.value).toBe(expectedNumber(source));
  };
  it.each(Object.entries(PROGRAMS))("%s", (_name, body) => answersAsTheEngine([HASH, body]));

  it("random data there and back", () =>
    answersAsTheEngine([
      HASH + RANDOM,
      `let a = 0; for (let seed = 1; seed <= 300; seed++) { state = seed; const v = data(0), t = JSON.stringify(v), back = JSON.parse(t); a = (Math.imul(a, 31) + hash(t) + hash(show(back)) + hash(JSON.stringify(back))) | 0; } return a;`,
    ]));
});
