// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8482 — the hash index of Map, Set and the weak collections on the standalone Prepared path. Each compile takes
// seconds, so the sub-checks are batched. Every collection here outgrows the eight entries that are scanned.
import { expect, it, vi } from "vitest";
import * as binaryEmitter from "../src/emit/binary.js";
import { OBJECT_FIELD_COUNT, OPTIONAL_OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
])("%s", (_, source) => agreesWithNode(source), SLOW);

/** The optional fields of the ordinary object in the module `source` compiles to. */
async function optionalFields(source: string) {
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileAfterRpc(source, runnerOptions());
    expect(result.errors.map(({ message }) => message)).toEqual([]);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    const module = emission.mock.calls.at(-1)![0];
    const object = module.types.find((type) => type.kind === "struct" && type.name === "$Object");
    if (object?.kind !== "struct") throw new Error("no ordinary object");
    return object.fields.slice(OBJECT_FIELD_COUNT).map(({ name }) => name);
  } finally {
    emission.mockRestore();
  }
}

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
