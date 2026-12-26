// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9450: a loop that only copies elements of one typed array to another is one copy of memory, and the loop it was where
// that would not be the same. The programs give their loops every kind of object, place and count and compare with node.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunctionVersions } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `var out = "", asked = 0;
function text(v) { return Object.is(v, -0) ? "-0" : typeof v === "string" ? '"' + v + '"' : String(v); }
function put(v) { out += text(v) + ";"; }
function show(o) { if (o === null || typeof o !== "object") return put(o); for (var i = -1; i < 9; i++) out += text(o[i]) + ","; out += ";"; }
function run(loop, to, from, a, b, c, d) {
  asked = 0;
  try { put(loop(to, from, a, b, c, d)); } catch (e) { put(e.name); }
  show(to); if (from !== to) show(from); put(asked);
}
var counted = { valueOf: function () { asked++; return 3; } };
var bytes = function () { return new Uint8Array([1, 2, 3, 4, 5, 6, 250, 255]); };
`;

/** A store at a key of any kind may give an object a `length`, so the loops that end at one are in other programs. */
const UP_TO = `function upTo(to, from, o, p, i, n) { while (i < n) { to[o + i] = from[p + i]; i = i + 1; } return i; }
`;
const LENGTHS = `function whole(to, from) { var i = 0; for (; i < from.length; i++) to[i] = from[i]; return i; }
function filled(to, from, p) { var i = 0; for (; to.length > i; ++i) { to[i] = from[i + p]; } return i; }
`;

/** Objects that are no typed arrays, or not only one. */
const OTHERS = `function others() {
  return [[1, 2, 3], [], [1, , "x"], { length: 2, 0: 7 }, "abc", 5, null, undefined, new Float64Array([0.5, 1.5]), new DataView(new ArrayBuffer(4)),
    { get length() { asked++; return 2; }, get 0() { asked++; return 9; }, set 0(v) { asked++; } },
    new Proxy(bytes(), { get: function (t, k) { asked++; return t[k]; }, set: function (t, k, v) { asked++; t[k] = v; return true; } })];
}
`;

const ROWS: readonly (readonly [title: string, source: string])[] = [
  [
    "places in and out of the arrays, and what is no place",
    `var places = [0, -0, 1, 3, -1, 0.5, 8, 1e300, -1e300, 4294967296, NaN, "1", undefined];
for (var k = 0; k < places.length; k++) {
  run(upTo, new Uint8Array(6), bytes(), places[k], 0, 0, 4);
  run(upTo, new Uint8Array(6), bytes(), 0, places[k], 0, 4);
  if (places[k] !== -1e300) run(upTo, new Uint8Array(6), bytes(), 1, 2, places[k], 3); // -1e300 + 1 is -1e300
}`,
  ],
  [
    "ends",
    `var ends = [0, 1, 4, 8, 9, 3.5, -2, -0, NaN, null, undefined, "3", counted, true];
for (var k = 0; k < ends.length; k++) {
  run(upTo, new Uint8Array(8), bytes(), 0, 0, 0, ends[k]);
  run(upTo, new Uint8Array(8), bytes(), 1, 0, 0, ends[k]);
  run(upTo, new Uint8Array(8), bytes(), 0, 0, 2, ends[k]);
  run(upTo, new Uint8Array(8), bytes(), 3, 3, -3, ends[k]);
}`,
  ],
  [
    "one array on itself, and two views of one buffer",
    `var shifts = [0, 1, 2, 3, 4, 5];
for (var k = 0; k < shifts.length; k++) {
  var a = bytes(); run(upTo, a, a, shifts[k], 0, 0, 3);
  var b = bytes(); run(upTo, b, b, 0, shifts[k], 0, 3);
  var c = bytes(); run(upTo, c.subarray(shifts[k]), c, 0, 1, 0, 3); show(c);
  var d = new Uint16Array([1, 2, 3, 4, 5, 6, 7, 8]); run(upTo, d.subarray(2), d.subarray(shifts[k]), 0, 0, 0, 3); show(d);
}`,
  ],
  [
    "every pair of kinds",
    `var kinds = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
for (var k = 0; k < kinds.length; k++) for (var m = 0; m < kinds.length; m++) {
  var from = new kinds[m]([1.5, -1, 300, 70000, -0]);
  run(upTo, new kinds[k](5), from, 0, 0, 0, 5);
}`,
  ],
  [
    "objects that are no typed arrays",
    `${OTHERS}for (var k = 0; k < others().length; k++) {
  run(upTo, others()[k], bytes(), 1, 0, 0, 2); run(upTo, bytes(), others()[k], 0, 1, 0, 2); run(upTo, others()[k], others()[k], 0, 0, 0, 2);
}`,
  ],
  [
    "a detached buffer and empty arrays",
    `var gone = bytes(); gone.buffer.transfer();
run(upTo, gone, bytes(), 0, 0, 0, 3); run(upTo, bytes(), gone, 0, 0, 0, 3); run(upTo, new Uint8Array(0), bytes(), 0, 0, 0, 3);`,
  ],
  [
    "loops that do more, or something else",
    `run(function (to, from) { for (var i = 0; i < 4; i++) to[i] = from[i] + 1; return i; }, bytes(), bytes());
run(function (to, from) { for (var i = 0; i < 8; i += 2) to[i] = from[i]; return i; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 0; i <= 3; i++) to[i] = from[i]; return i; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 3; i >= 0; i--) to[i] = from[i]; return i; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 0; i < 4; i++) to[from[i]] = from[i]; return i; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 0; i < 4; i++) to[7 - i] = from[i]; return i; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 0; i < 4; i++) { to[i] = from[i]; from = to; } return i; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 0; i < 9; i++) { if (i === 3) break; to[i] = from[i]; } return i; }, new Uint8Array(8), bytes());
run(function (to, from) { var i = 0, n = 0; while (i < 4) { to[i] = from[i]; i++; n++; } return i + "/" + n; }, new Uint8Array(8), bytes());
run(function (to, from) { var i = 0; do { to[i] = from[i]; i++; } while (i < 0); return i; }, new Uint8Array(8), bytes());
run(function (to, from) { var i = 0; while (i < 4) { i++; to[i] = from[i]; } return i; }, new Uint8Array(8), bytes());
run(function (to, from) { var last; for (var i = 0; i < 4; i++) last = to[i] = from[i]; return last; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 0; i < i + 1 && i < 5; i++) to[i] = from[i]; return i; }, new Uint8Array(8), bytes());
run(function (to, from) { for (var i = 0; i < 4; i++) to[i + i] = from[i]; return i; }, new Uint8Array(8), bytes());`,
  ],
  [
    "sums that lose a part on the way",
    `run(function (to, from, a, b) { for (var i = 0; i < 3; i++) to[a + b + i] = from[i]; return i; }, new Uint8Array(8), bytes(), 1e300, -1e300);
run(function (to, from, a, b) { for (var i = 0; i < 3; i++) to[a + i + b] = from[i]; return i; }, new Uint8Array(8), bytes(), 9007199254740992, -9007199254740992);
run(function (to, from, a, b) { for (var i = 0; i < 3; i++) to[a + b + i] = from[i]; return i; }, new Uint8Array(8), bytes(), "1", 1);
run(function (to, from, a, b) { for (var i = 0; i < 3; i++) to[i] = from[a * b - 2 + i]; return i; }, new Uint8Array(8), bytes(), 2, 1.5);`,
  ],
  [
    "counters, places and ends that are kept as integers",
    `function part(to, from, o, p, n) { for (var i = 0; i < n; i++) to[o + i] = from[p + i]; return i; }
function after(to, from, o, n) { var i = 1; while (n > i) { to[i] = from[o + 2147483646 + i]; i++; } return i; }
function product(to, from, o, n) { for (var i = 0; i < 3; i++) to[i] = from[(o * n - 6 | 0) + i]; return i; }
function row(o, p, n) { var a = new Uint8Array(6), b = bytes(); put(part(a, b, o, p, n)); show(a); put(after(a, b, o, n)); show(a); put(product(a, b, o, n)); show(a); }
row(0, 0, 4); row(2, 1, 5); row(3, 2, 2); row(-1, 0, 3); row(0, -2, 4); row(2147483646, 0, 4); row(-2147483646, 5, 3); row(1, 1, 0); row(1, 1, -5);
var big = 0; function step(to, from) { var i = big; for (; i < 4; i++) to[i] = from[i]; return i; }
run(step, new Uint8Array(6), bytes()); big = 2; run(step, new Uint8Array(6), bytes()); big = -1; run(step, new Uint8Array(6), bytes()); big = 7; run(step, new Uint8Array(6), bytes());`,
  ],
  [
    "variables of the program, and a store that calls it",
    `var target = new Uint8Array(8), start = 2;
function outer(from) { for (var i = 0; i < from.length; i++) target[start + i] = from[i]; return i; }
run(outer, bytes()); show(target); start = 0; run(outer, bytes()); show(target);
target = { set 1(v) { start = 5; target = []; } }; run(outer, bytes()); put(start);`,
  ],
];
/** Programs with {@link LENGTHS}, and whether its loops are tried. */
const LENGTH_ROWS: readonly (readonly [title: string, source: string, isTried: boolean])[] = [
  [
    "kinds of arrays, and places that the source has not",
    `var kinds = [Int8Array, Uint8Array, Uint8ClampedArray, Float32Array, Float64Array], places = [0, -0, 1, -1, 2, 3, 0.5, NaN, "1", undefined];
for (var k = 0; k < kinds.length; k++) for (var m = 0; m < kinds.length; m++) {
  var from = new kinds[m]([1.5, -1, 300, 70000, -0]);
  run(whole, new kinds[k](6), from); run(whole, new kinds[k](3), from); run(filled, new kinds[k](3), from, 1);
}
for (var k = 0; k < places.length; k++) run(filled, new Uint8Array(6), bytes(), places[k]);
var a = bytes(); run(whole, a, a); run(filled, a, a, 0); run(filled, a.subarray(2), a, 1); show(a); run(whole, a.subarray(1), a.subarray(0, 5)); show(a);`,
    true,
  ],
  [
    "objects that are no typed arrays",
    `${OTHERS}for (var k = 0; k < others().length; k++) {
  run(whole, bytes(), others()[k]); run(whole, others()[k], bytes()); run(whole, others()[k], others()[k]); run(filled, others()[k], bytes(), 1);
}`,
    false,
  ],
  [
    "detached and empty arrays, and views of a buffer that changes its size",
    `var gone = bytes(); gone.buffer.transfer();
run(whole, bytes(), gone); run(filled, gone, bytes(), 0); run(whole, new Uint8Array(0), bytes()); run(whole, bytes(), new Uint8Array(0));
var buffer = new ArrayBuffer(8, { maxByteLength: 16 }), all = new Uint8Array(buffer), part = new Uint8Array(buffer, 2, 4);
run(whole, all, bytes()); buffer.resize(12); run(whole, part, all);
buffer.resize(5); run(whole, part, bytes()); run(whole, all, bytes()); run(whole, bytes(), part); buffer.resize(16); run(whole, bytes(), part); run(filled, part, all, 0);`,
    true,
  ],
  [
    "BigInt arrays",
    `run(whole, new BigInt64Array(4), new BigInt64Array([1n, -2n, 3n])); run(whole, new BigUint64Array(4), new BigInt64Array([1n, -2n, 3n]));
run(whole, new BigInt64Array(4), bytes()); run(whole, bytes(), new BigInt64Array([1n])); run(filled, new BigInt64Array(4), new BigInt64Array([1n, -2n, 3n, 4n, 5n]), 1);`,
    true,
  ],
  [
    "lengths that the program answers for",
    `var a = bytes(), b = new Uint8Array(4);
Object.defineProperty(b, "length", { get: function () { asked++; return asked < 3 ? 4 : 0; } });
run(whole, a, b); run(filled, b, a, 0);
var c = new Uint8Array(4); Object.setPrototypeOf(c, null); run(whole, bytes(), c);
Object.defineProperty(Object.getPrototypeOf(Uint8Array.prototype), "length", { get: function () { asked++; return 2; } });
run(whole, new Uint8Array(5), bytes());`,
    false,
  ],
  [
    "a length that is deleted by a key which is calculated",
    `var name = "len" + "gth"; delete Object.getPrototypeOf(Uint8Array.prototype)[name]; run(whole, new Uint8Array(4), bytes());`,
    false,
  ],
  [
    "a length out of the descriptors of an array",
    `var own = bytes(); Object.defineProperties(own, Object.getOwnPropertyDescriptors(["x"])); run(whole, new Uint8Array(4), own);`,
    false,
  ],
];

const optionsOf = (backend: "wasmgc" | "linear") => ({ ...runnerOptions(), ...laneOptions(backend) });

describe.each(["wasmgc", "linear"] as const)("#9450 loops that copy on %s", (backend) => {
  const agrees = (source: string) => agreesWithNode(source, false, optionsOf(backend), freshRealmOut);
  it.each(ROWS)("up to a count: %s", async (_, source) => agrees(PRELUDE + UP_TO + source), SLOW);
  it.each(LENGTH_ROWS)("up to a length: %s", async (_, source) => agrees(PRELUDE + LENGTHS + source), SLOW);
});

/** The functions among `names` that try to copy at once in the program `source`. */
async function tryingIn(source: string, names: readonly string[]): Promise<readonly string[]> {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const calls = (name: string) => watCallTargets(result.wat!, watFunctionVersions(result.wat!, name));
  return names.filter((name) => calls(name).some((target) => target.includes("typed-array-copy")));
}

/** Whether `loop` in a function of two typed arrays and Numbers tries to copy at once. */
async function triesCopy(loop: string, beside = ""): Promise<boolean> {
  const source = `var out = ""; ${beside}
function f(to, from, p, q, n) { ${loop} }
f(new Uint8Array(4), new Uint8Array(4), 0, 0, 4); f([], {}, "a", "b", 1); out += "x";`;
  return (await tryingIn(source, ["f"])).length > 0;
}

describe("#9450 the loops that are tried", () => {
  // Without this the programs above may compare the loop as it was with node.
  it(
    "up to a count",
    async () => {
      const source = `${PRELUDE}${UP_TO}run(upTo, bytes(), bytes(), 0, 0, 0, 3); run(upTo, [], "a", "b", null, "c", {});`;
      expect(await tryingIn(source, ["upTo"])).toEqual(["upTo"]);
    },
    SLOW,
  );
  it.each(LENGTH_ROWS)(
    "up to a length: %s",
    async (_, source, isTried) => {
      const names = ["whole", "filled"].filter((name) => source.includes(name));
      expect(await tryingIn(PRELUDE + LENGTHS + source, names)).toEqual(isTried ? names : []);
    },
    SLOW,
  );
  it(
    "copy one element after the other and count up",
    async () => {
      expect(await triesCopy("var i = 0; while (i < n) { to[p + i] = from[q + i]; i = i + 1; }")).toBe(true);
      expect(await triesCopy("for (let i = 0; i < from.length; i++) to[i] = from[i];")).toBe(true);
      expect(await triesCopy("for (let i = 0; i < to.length; ++i) to[i] = from[p + q * 2 + i];")).toBe(true);
      expect(await triesCopy("for (let i = 0; i < 4; i++) to[i] = from[i];")).toBe(true);
      expect(await triesCopy("for (var i = 0; i < n; i++) to[i] = from[i]; return i;")).toBe(true);
      expect(await triesCopy("for (let i = 0; i < n; i++) to[i] = from[i] + 1;")).toBe(false);
      expect(await triesCopy("for (let i = 0; i < n; i += 2) to[i] = from[i];")).toBe(false);
      expect(await triesCopy("for (let i = 0; i < from.length; i++) to[i] = from[i];", "({ length: 1 });")).toBe(false);
    },
    SLOW,
  );
});
