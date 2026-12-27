// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8482 — the hash index of Map, Set and the weak collections on the standalone Prepared path. Each compile takes
// seconds, so the sub-checks are batched. Every collection here outgrows the eight entries that are scanned.
import { expect, it, vi } from "vitest";
import * as binaryEmitter from "../src/emit/binary.js";
import { OBJECT_FIELD_COUNT, OPTIONAL_OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import type { WasmFunction, WasmModule } from "../src/wasm/model/module-records.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const SLOW = 600_000;

it.each([
  [
    // §7.2.10 SameValue, §24.5.1 CanonicalizeKeyedCollectionKey.
    "a key of every kind is found by an equal key, and by no other",
    `var s1 = Symbol("a"), s2 = Symbol("a"), g = function* () {};
var keys = [undefined, null, true, false, 0, NaN, 1.5, -1.5, Infinity, -Infinity, 1e300, 5e-324, "", "0", "a", "ab", s1, s2,
  Symbol.iterator, {}, function () {}, [1], new Date(0), /x/, g, Promise.resolve(1), new Map(), new Set(), Math, Object,
  Object.prototype, new String("a"), new Number(1), new ArrayBuffer(2), Object.freeze({}), "null", "undefined", "true"];
var m = new Map(), wrong = [];
for (var i = 0; i < keys.length; i++) m.set(keys[i], i);
for (var i = 0; i < keys.length; i++) if (m.get(keys[i]) !== i || !m.has(keys[i])) wrong.push(i);
var out = [m.size === keys.length, wrong.length, m.get(-0), m.get(0 / 0), m.get("a" + "b"), m.has({}), m.has(Symbol("a")), m.has("b"), m.has(2)].join();`,
  ],
  [
    "removing, adding again and clearing keep the insertion order and the size",
    `var r = [], m = new Map(), s = new Set(), t = [];
for (var i = 0; i < 50; i++) m.set(i, i);
for (var i = 0; i < 50; i += 2) { m.delete(i); m.set(i, i + 100); }
m.forEach(function (v, k) { t.push(k + ":" + v); });
r.push(m.size, t.join("/"));
for (var i = 0; i < 40; i++) s.add(i);
s.clear();
r.push(s.size, s.has(3));
for (var i = 0; i < 40; i++) s.add("k" + i);
r.push(s.size, s.has("k39"), s.has(39));
for (var i = 0; i < 3000; i++) { m.set(i, i); if (m.size > 50) m.delete(m.keys().next().value); }
r.push(m.size, m.keys().next().value, m.get(2999), m.has(2949));
var out = r.join();`,
  ],
  [
    // §24.1.3.5 step 4: the length is read again in each step, so a new entry is visited and a removed one is not.
    "an iteration sees the entries removed, added and cleared during it",
    `var r = [], m = new Map(), n = new Map(), s = new Set();
for (var i = 0; i < 30; i++) { m.set(i, i); n.set(i, i); }
for (var i = 0; i < 12; i++) s.add(i);
m.forEach(function (v, k) { r.push(k); m.delete(k); if (k < 5) m.set("n" + k, 1); });
n.forEach(function (v, k) { r.push(k); if (k === 4) { n.clear(); n.set("x", 1); n.set("y", 1); } });
var it = s.values();
r.push(it.next().value, it.next().value);
for (var i = 0; i < 6; i++) s.delete(i);
r.push(it.next().value);
s.add("z");
for (var v = it.next(); !v.done; v = it.next()) r.push(v.value);
var out = r.concat([m.size, n.size, s.size, it.next().done]).join();`,
  ],
  [
    // The entry set again is a new one at the end, though it takes the slot of the removed one in the index.
    "a key removed and set again in turn, with open iterators, a clear and the index made anew in between",
    `var r = [], m = new Map(), s = new Set(), n = 0;
for (var i = 0; i < 20; i++) { m.set(i, i); s.add("k" + i); }
var open = m.keys(), late = s.values();
r.push(open.next().value, open.next().value, late.next().value);
m.forEach(function (v, k) {
  r.push(k + ":" + v);
  if (n++ < 60) { m.delete(7); m.set(7, "seven" + n); if (n % 3 === 0) { s.delete("k3"); s.add("k3"); } }
  if (n === 20) for (var i = 100; i < 170; i++) m.set(i, i);
});
for (var k = open.next(); !k.done; k = open.next()) { r.push(k.value); if (r.length < 200) { m.delete(k.value); m.set(k.value, "again"); } }
for (var v of s) { r.push(v); if (n++ < 100) { s.delete(v); s.add(v); } }
r.push(late.next().value, m.size, s.size, m.get(7), m.get(100), s.has("k3"));
m.clear();
r.push(open.next().done, m.has(7), m.size);
for (var i = 0; i < 20; i++) m.set(i, -i);
for (var i = 0; i < 50; i++) { m.delete(i % 4); if (m.has(i % 4)) r.push("wrong"); m.set(i % 4, i); }
var out = r.concat(Array.from(m).map(String), Array.from(s)).join();`,
  ],
  [
    // No program can choose a hash, but undefined, null, true and false share one.
    "different keys with one hash, removed and set again in every order",
    `var keys = [undefined, null, true, false], r = [], m = new Map(), x = 5;
for (var i = 0; i < 12; i++) m.set(i, i);
for (var i = 0; i < 400; i++) {
  x = (x * 16807) % 2147483647;
  var k = keys[x % 4];
  if (x % 3 === 0) r.push(m.delete(k)); else m.set(k, i);
  r.push(keys.map(function (q) { return m.has(q) ? m.get(q) : "-"; }).join("/"), m.size);
}
var out = r.concat(Array.from(m.keys()).map(String)).join();`,
  ],
  [
    "random operations agree with a model at every step",
    `var m = new Map(), model = [], x = 7, wrong = 0, live = 0;
for (var i = 0; i < 97; i++) model[i] = -1;
for (var i = 0; i < 6000; i++) {
  x = (x * 16807) % 2147483647;
  var k = x % 97;
  if (Math.floor(x / 1024) % 3 === 0) { if (m.delete(k) !== (model[k] >= 0)) wrong++; if (model[k] >= 0) live--; model[k] = -1; }
  else { if (model[k] < 0) live++; m.set(k, i); model[k] = i; }
  if (m.size !== live || (m.has(k) ? m.get(k) : -1) !== model[k]) wrong++;
}
var out = [wrong, m.size].join();`,
  ],
  [
    "a weak collection finds its objects; an object with private elements is a key too",
    `var w = new WeakMap(), ws = new WeakSet(), o = [], r = [], found = 0;
class A { #x = 5; #m() { return this.#x; } go() { return this.#m(); } }
for (var i = 0; i < 60; i++) { if (i % 3 === 0) o[i] = new A(); else if (i % 3 === 1) o[i] = {}; else o[i] = function () {}; w.set(o[i], i); ws.add(o[i]); }
for (var i = 0; i < 60; i++) if (w.get(o[i]) === i && ws.has(o[i]) && (i % 3 !== 0 || o[i].go() === 5)) found++;
var out = [found, w.delete(o[59]), w.has(o[59]), w.has({}), Reflect.ownKeys(o[1]).length].join();`,
  ],
  [
    // §10.5: a Proxy is an object of its own as a key, and looking it up is no operation on it.
    "a Proxy is a key by its identity, and none of its traps runs",
    `var runs = [], handler = new Proxy({}, { get: function (t, name) { runs.push(name); return undefined; } });
var target = {}, m = new Map(), w = new WeakMap(), ws = new WeakSet(), p = [], found = 0;
for (var i = 0; i < 30; i++) { p[i] = new Proxy(i % 2 ? target : function () {}, handler); m.set(p[i], i); w.set(p[i], i); ws.add(p[i]); }
for (var i = 0; i < 30; i++) if (m.get(p[i]) === i && w.get(p[i]) === i && ws.has(p[i])) found++;
var out = [found, m.has(target), w.has(target), m.delete(p[3]), m.has(p[3]), m.get(p[5]), w.delete(p[3]), w.has(p[3]), w.get(p[5]), m.size, runs.length].join();`,
  ],
  [
    // §6.1.6.2.14 BigInt::sameValue.
    "a BigInt is a key by its value, narrow or wide, and no Number's",
    `var m = new Map(), t = ["0", "1", "-1", "255", "9223372036854775807", "-9223372036854775808", "9223372036854775808",
  "-9223372036854775809", "18446744073709551616", "18446744073709551617", "-18446744073709551616", "340282366920938463463374607431768211456"], r = [];
for (var i = 0; i < t.length; i++) m.set(BigInt(t[i]), i);
for (var i = 0; i < t.length; i++) r.push(m.get(BigInt(t[i])));
m.set(1n, "one"); m.set(18446744073709551617n, "wide");
var out = r.concat([m.size, m.get(BigInt("1")), m.get(0n), m.get(340282366920938463463374607431768211456n), m.get(BigInt("-18446744073709551616")), m.get(BigInt("18446744073709551617")),
  m.has(1), m.has("1"), m.has(2n), m.has(36893488147419103232n), m.delete(BigInt("255")), m.has(255n), m.size]).join();`,
  ],
  [
    // `string-sample-hash.ts` reads only parts of a string over 64 code units at first, and nothing of one over 4096.
    "strings that differ in one place anywhere, at every length, are different keys; slices and ropes are equal ones",
    `var m = new Map(), n = 0, wrong = 0, lengths = [1, 2, 63, 64, 65, 66, 67, 200, 4095, 4096, 4097];
var A = "a".repeat(5000), key = function (length, at) { return A.slice(0, at) + "b" + A.slice(0, length - at - 1); };
for (var pass = 0; pass < 2; pass++) for (var l = 0; l < lengths.length; l++) {
  var length = lengths[l], step = Math.ceil(length / 40);
  for (var at = 0; at < length; at += step) {
    var k = key(length, at), id = length * 5000 + at;
    if (pass === 0) { if (m.has(k)) wrong++; m.set(k, id); n++; }
    else if (m.get(k) !== id || m.get(("-" + k + "-").slice(1, -1)) !== id) wrong++;
  }
  if (m.has(A.slice(0, length))) wrong++;
}
var out = [wrong, m.size === n, n].join();`,
  ],
])("%s", (_, source) => agreesWithNode(source), SLOW);

it.each(["union", "intersection", "difference", "symmetricDifference", "isSubsetOf", "isSupersetOf", "isDisjointFrom"])(
  // §24.2.4: what a method adds and removes is found, or not found, by the later look-ups in its answer and its receiver.
  "Set.prototype.%s keeps the index in step with the entries",
  (name) =>
    agreesWithNode(
      `var pool = [], log = [];
for (var i = 0; i < 14; i++) pool.push(i, "k" + i, { i: i });
function some(step, from) { var s = new Set(); for (var i = from; i < pool.length; i += step) s.add(pool[i]); return s; }
function show(s) { var t = []; s.forEach(function (k) { t.push(pool.indexOf(k)); }); return t.join("."); }
function held(s) { return pool.map(function (k) { return s.has(k) ? 1 : 0; }).join(""); }
function use(s) {
  log.push(s.size, show(s), held(s));
  for (var i = 0; i < pool.length; i += 3) s.delete(pool[i]);
  log.push(s.size, held(s));
  for (var i = 0; i < pool.length; i++) s.add(pool[i]);
  log.push(s.size, show(s), held(s));
}
function meddling(own) {
  var calls = 0;
  return { size: 100, keys: function () { return pool.slice(5, 30).values(); }, has: function (k) {
    if (++calls <= 12) { own.delete(pool[calls * 2]); own.add("new" + calls); own.add(pool[calls * 3]); }
    return ${name === "isSubsetOf"} || (${name !== "isDisjointFrom"} && calls % 2 === 0);
  } };
}
[function () { return some(3, 0); }, function () { return some(11, 1); }, function () { return some(1, 0); }, meddling].forEach(function (other) {
  var own = some(2, 1), answer = own.${name}(other(own));
  if (answer instanceof Set) use(answer); else log.push(answer);
  use(own);
  log.push(own.has("new1"), own.has("new12"), own.has("new13"));
});
var out = log.join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

/** §24.1.3.7-8 as a script, for the node this suite runs on, which has no upsert. */
const UPSERT = `[Map, WeakMap].forEach(function (Collection) {
  Collection.prototype.getOrInsert = function (key, value) { if (!this.has(key)) this.set(key, value); return this.get(key); };
  Collection.prototype.getOrInsertComputed = function (key, make) {
    if (this.has(key)) return this.get(key);
    var value = make(key);
    this.set(key, value);
    return value;
  };
});`;

it.each([
  [
    "getOrInsert",
    `for (var i = 0; i < 40; i++) r.push(m.getOrInsert(keys[i], i), w.getOrInsert(objects[i], i));
for (var i = 0; i < 40; i++) r.push(m.getOrInsert(keys[i], -1), w.getOrInsert(objects[i], -1));`,
  ],
  [
    // The callback makes the index, fills it so that it is made anew, adds the key itself, or drops the index.
    "getOrInsertComputed",
    `function make(i) { return function (key) {
  if (i === 2) for (var j = 100; j < 110; j++) m.set(j, j);
  if (i === 5) for (var j = 110; j < 180; j++) m.set(j, j);
  if (i === 9) { m.set(key, "early"); w.set(objects[i], "early"); }
  if (i === 20) m.clear();
  if (i === 21) { for (var j = 0; j < 12; j++) m.set("again" + j, j); m.set(key, 1); m.delete(key); }
  return i;
}; }
for (var i = 0; i < 40; i++) r.push(m.getOrInsertComputed(keys[i], make(i)), m.size, w.getOrInsertComputed(objects[i], make(-i)));
for (var i = 0; i < 40; i++) r.push(m.getOrInsertComputed(keys[i], make(-1)), w.getOrInsertComputed(objects[i], make(-1)));`,
  ],
])(
  "%s keeps the index in step with the entries",
  (_, calls) =>
    agreesWithNode(
      `var m = new Map(), w = new WeakMap(), keys = [], objects = [], r = [];
for (var i = 0; i < 40; i++) { objects.push({}); keys.push(i % 3 === 0 ? i : i % 3 === 1 ? "k" + i : objects[i]); }
${calls}
var order = [];
m.forEach(function (v, k) { order.push(keys.indexOf(k) + ":" + v); });
for (var i = 0; i < 40; i += 2) r.push(m.delete(keys[i]), w.delete(objects[i]));
for (var i = 0; i < 40; i++) r.push(m.has(keys[i]), m.get(keys[i]), w.has(objects[i]));
var out = r.concat(order, [m.size]).join();`,
      true,
      runnerOptions(),
      (source) => freshRealmOut(`${UPSERT}\n${source}`),
    ),
  SLOW,
);

// The bodies are neutral operations, which linear memory lowers too (#8381).
it.each([
  [
    "keys of every kind",
    `var keys = [undefined, null, true, false, 0, NaN, 1.5, -1e300, "", "0", "ab", Symbol("a"), Symbol.iterator, {}, function () {},
  [1], Object.freeze({}), Math, "a".repeat(100), "a".repeat(5000), 12n, -(2n ** 70n), new Proxy({}, {})];
var m = new Map(), s = new Set(), wrong = [];
for (var i = 0; i < keys.length; i++) { m.set(keys[i], i); s.add(keys[i]); }
for (var i = 0; i < keys.length; i++) { if (typeof keys[i] === "function") keys[i].named = 1; if (m.get(keys[i]) !== i || !s.has(keys[i])) wrong.push(i); }
print(wrong.join() + "|" + m.size + s.size);
print([m.get(-0), m.get("a" + "b"), m.get(6n * 2n), m.get("aa".repeat(50)), m.has({}), m.has([1]), m.has("b"), m.has(2)].join());`,
  ],
  [
    "keys removed, added again and cleared",
    `var m = new Map(), s = new Set(), t = [];
for (var i = 0; i < 300; i++) m.set(i, i);
for (var i = 0; i < 300; i += 2) { m.delete(i); m.set(i, i + 100); }
for (var i = 0; i < 300; i++) { m.delete(7); m.set(7, i); }
m.forEach(function (v, k) { if (k % 50 < 2) t.push(k + ":" + v); });
print(m.size + t.join("/") + m.get(7));
for (var i = 0; i < 40; i++) s.add("k" + i);
s.clear(); s.add("k3");
print([s.size, s.has("k3"), s.has("k4")].join());
for (var i = 0; i < 2000; i++) { m.set("n" + i, i); if (m.size > 50) m.delete(m.keys().next().value); }
print([m.size, m.keys().next().value, m.get("n1999"), m.has("n1949")].join());`,
  ],
  [
    // Both optional fields of an ordinary object, in the header of an array too.
    "arrays (#8536), objects and functions as keys that hold private elements",
    `class Same { constructor(o) { return o; } }
class Mark extends Same { #at; constructor(o, at) { super(o); this.#at = at; } static at(o) { return o.#at; } }
var m = new Map(), w = new WeakMap(), keys = [];
for (var i = 0; i < 30; i++) {
  var a = i % 5 === 0 ? {} : i % 5 === 1 ? function () {} : i % 5 === 2 ? [i, "x" + i] : i % 5 === 3 ? [] : new Array(i);
  if (Array.isArray(a)) for (var j = 0; j < i; j++) a.push(j * 2);
  keys.push(a); m.set(a, i); w.set(a, -i); new Mark(a, i * 3);
}
for (var i = 0; i < 30; i++) { keys[i][50] = i; keys[i].named = i; }
for (var i = 0; i < 30; i += 4) { m.delete(keys[i]); w.delete(keys[i]); w.set(keys[i], "again"); }
for (var i = 0; i < 30; i += 10) print([0, 1, 2, 3, 4].map(function (n) { var k = keys[i + n]; return [m.get(k), w.get(k), Mark.at(k), k.length, k[1], k[50]].join(); }).join(";"));
print(m.size + "" + m.has([]));`,
  ],
])("%s, on both backends", (_, body) => printsAsNode(body, ["wasmgc", "linear"]), SLOW);

/** The module `source` compiles to, before it is encoded. */
async function emittedModule(source: string): Promise<WasmModule> {
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileAfterRpc(source, runnerOptions());
    expect(result.errors.map(({ message }) => message)).toEqual([]);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    return lastEmitted(emission)!;
  } finally {
    emission.mockRestore();
  }
}

/** The optional fields of the ordinary object in the module `source` compiles to. */
async function optionalFields(source: string) {
  const object = (await emittedModule(source)).types.find((type) => type.kind === "struct" && type.name === "$Object");
  if (object?.kind !== "struct") throw new Error("no ordinary object");
  return object.fields.slice(OBJECT_FIELD_COUNT).map(({ name }) => name);
}

/** How many keys the run of `source` compares, and how many steps it takes to hash the keys it looks for. */
async function work(source: string) {
  const module = structuredClone(await emittedModule(source));
  const only = (name: RegExp): WasmFunction => {
    const [found, ...others] = module.functions.filter((fn) => name.test(fn.name ?? ""));
    if (!found || others.length) throw new Error(`not one function ${name}`);
    return found;
  };
  only(/^__object_is$/).body.unshift(...counter(module, "comparisons"));
  const step = counter(module, "hashSteps");
  walkInstructionDag(only(/^__realm_key_hash$/).body, (op) => {
    if (op.op === "loop") op.body.unshift(...step);
  });
  const binary = Uint8Array.from(binaryEmitter.emitBinary(module));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary));
  (exports.__module_init as () => void)();
  const count = (name: string): number => (exports[name] as WebAssembly.Global).value;
  return { comparisons: count("comparisons"), hashSteps: count("hashSteps") };
}

it(
  "a look-up compares the keys with an equal hash only, not every entry",
  async () => {
    const { comparisons } = await work(`var m = new Map(), s = new Set();
for (var i = 0; i < 1000; i++) { m.set(i + 0.25, i); s.add("k" + i); }
for (var i = 0; i < 1000; i++) if (m.get(i + 0.25) !== i || !s.has("k" + i) || m.has(i + 0.5) || s.has("n" + i)) throw 1;`);
    // The 2,000 hits compare one key each. A scan takes about 1,000 comparisons for each of the 6,000 look-ups.
    expect(comparisons).toBeGreaterThanOrEqual(2000);
    expect(comparisons).toBeLessThan(2500);
  },
  SLOW,
);

it(
  "(#9273) the same small integer or string is found without a comparison",
  async () => {
    const { comparisons } = await work(`var m = new Map(), keys = [];
for (var i = 0; i < 500; i++) { keys[i] = "k" + i; m.set(i, i).set(keys[i], i); }
for (var i = 0; i < 500; i++) if (m.get(i) !== i || m.get(keys[i]) !== i) throw 1;`);
    expect(comparisons).toBeLessThan(50);
  },
  SLOW,
);

it.each([
  ["Map", "set(i + 0.25, i)", "set(7.25, i)"],
  ["Set", "add(i + 0.25)", "add(7.25)"],
])(
  "a key of a %s removed and set again in turn stays at one slot of the index",
  async (name, fill, again) => {
    const rounds = 1000;
    const { comparisons } = await work(`var m = new ${name}();
for (var i = 0; i < 1000; i++) m.${fill};
for (var i = 0; i < ${rounds}; i++) { m.delete(7.25); m.${again}; if (!m.has(7.25)) throw 1; }`);
    // Three look-ups a round, each past the one slot. With a slot for each round they take hundreds of thousands.
    expect(comparisons).toBeGreaterThanOrEqual(2 * rounds);
    expect(comparisons).toBeLessThanOrEqual(3 * rounds + 100);
  },
  SLOW,
);

it(
  "long strings that differ only where none is read at first do not stay with one hash",
  async () => {
    const { comparisons } = await work(`var m = new Map(), A = "a".repeat(150), B = "b".repeat(150);
for (var i = 100; i < 500; i++) m.set(A + i + B, i);
for (var i = 100; i < 500; i++) if (m.get(A + i + B) !== i) throw 1;`);
    // A scan takes 160,000.
    expect(comparisons).toBeGreaterThanOrEqual(400);
    expect(comparisons).toBeLessThan(2000);
  },
  SLOW,
);

it(
  "a key removed and set again in turn is not taken for many keys with one hash",
  async () => {
    const looks = 100;
    const { hashSteps } =
      await work(`var m = new Map(), L = "abcdefghijklmnopqrstuvwxyz".repeat(200), k = L.slice(20, 4020);
for (var i = 0; i < 12; i++) m.set(L.slice(i, 4000 + i), i);
for (var i = 0; i < 40; i++) { m.set(k, i); m.delete(k); }
for (var i = 0; i < ${looks}; i++) if (m.get(L.slice(i % 12, 4000 + i % 12)) !== i % 12) throw 1;`);
    // The 12 keys, 80 look-ups by the one removed and set again, and the others: 152 steps each, or 2,000 if read whole.
    expect(hashSteps).toBeGreaterThan(looks);
    expect(hashSteps).toBeLessThan((12 + 12 + 80 + looks) * 200);
  },
  SLOW,
);

it(
  "a long string is hashed in few steps, and a very long one in none",
  async () => {
    const looks = 100;
    const { hashSteps } = await work(`var m = new Map(), L = "abcdefghijklmnopqrstuvwxyz".repeat(1000), t = 0;
for (var i = 0; i < 12; i++) m.set(L.slice(i, 4000 + i), i);
for (var i = 0; i < ${looks}; i++) { if (m.get(L.slice(i % 12, 4000 + i % 12)) !== i % 12 || m.has(L.slice(i, 20000 + i))) throw 1; }`);
    // Reading the keys whole would take 2,000 steps of two code units for each of them.
    expect(hashSteps).toBeGreaterThan(looks);
    expect(hashSteps).toBeLessThan((looks + 24) * 200);
  },
  SLOW,
);

const PRIVATE = `class A { #m() { return 1; } go() { return this.#m(); } } new A().go();\n`;
const COLLECTION = `var m = new Map(); m.set({}, 1);\n`;
const { privateElements, identityHash } = OPTIONAL_OBJECT_FIELD;

it.each([
  ["neither", `var o = {}; o["a" + String(1)] = 1;`, []],
  ["private elements", PRIVATE, [privateElements]],
  ["a collection", COLLECTION, [identityHash]],
  ["both", PRIVATE + COLLECTION, [privateElements, identityHash]],
])(
  "an ordinary object has the optional fields the program needs: %s",
  async (_, source, optional) => {
    expect(await optionalFields(source)).toEqual(optional);
  },
  SLOW,
);
