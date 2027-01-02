// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { PLACE } from "../src/backend/wasmgc/program/wide-record-layout.js";
import { collectWideFieldProfile, wideFieldCounts } from "../src/backend/wasmgc/program/wide-field-profile.js";
import { chooseFixedKeys } from "../src/backend/wasmgc/program/wide-record-fixed-fields.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import * as emitter from "../src/emit/binary.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

afterEach(() => vi.restoreAllMocks());

// The constructor crosses the wide record threshold. The method is read at the same site throughout.
const fieldCount = 16;
const fields = Array.from({ length: fieldCount }, (_, i) => `this.f${i} = n + ${i};`).join(" ");
const setup = `"use strict";
var out = "", calls = 0;
class Row {
  constructor(n) { ${fields} }
  run() { return this.f0; }
}
function make(C, n) { return new C(n); }
function call(row) { out += row.run() + ";"; }
function read(row) { out += String(row.run) + ";"; }
function plus() { return this.f0 + 1; }
function minus() { return this.f0 - 1; }
function key(i) { return ["r", "f"][i] + "un"; }
var a = make(Row, 10), b = make(Row, 20), p = Row.prototype;
`;

const reads = 100;
const program =
  setup +
  `
for (var i = 0; i < ${reads}; i++) call(i % 2 ? a : b);
p.run = plus; call(a);
var own = make(Row, 5);
own.run = minus; call(own); call(b);
Object.defineProperty(p, "run", {
  configurable: true,
  get() { calls++; throw this.f1; }
});
try { call(b); } catch (e) { out += e + ":" + calls + ";"; }
Object.defineProperty(p, "run", {configurable: true, writable: true, value: plus});
for (var i = 1; i >= 0; i--) {
  a[key(i)] = minus;
  call(a); call(b);
}
delete a.run; call(a);
delete p.run; read(b);
Object.setPrototypeOf(p, {run: minus}); call(b);
p[key(0)] = plus; call(b);
Object.defineProperty(p, "run", {
  configurable: true,
  get() { calls++; out += this.f1 + ":"; return minus; }
});
call(b); out += calls + ";";
Object.defineProperty(p, "run", {configurable: true, value: null});
read(b);
Object.setPrototypeOf(b, {run: plus}); call(b);
Object.setPrototypeOf(b, null); read(b);
var c = make(Row, 30), parent = make(Row, 40);
parent.extra = 71;
Object.setPrototypeOf(c, parent);
out += c.extra;`;

async function measuredReads(
  source: string,
  counters: Record<string, RegExp>,
  backend: "linear" | "wasmgc" = "wasmgc",
  wideFields?: readonly string[] | "instrument",
) {
  const expected = freshRealmOut(source);
  const emission = vi.spyOn(emitter, "emitBinary");
  const result = await compileAfterRpc(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
    ...runnerOptions(),
    ...laneOptions(backend),
    ...(wideFields && { fieldOrderProfile: { schema: "wasmgc-field-order-v1" as const, layouts: [], wideFields } }),
  });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const { instance } = instantiatePreparedArtifact(result);
  (instance.exports.__module_init as () => void)();

  // Count all copies on a separate module after checking the original artifact.
  const mod = structuredClone(lastEmitted(emission)!);
  for (const [name, pattern] of Object.entries(counters)) {
    const increment = counter(mod, name);
    for (const fn of mod.functions) if (pattern.test(fn.name)) fn.body.unshift(...increment);
  }
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
  return { mod, instance, count, names: mod.functions.map((fn) => fn.name) };
}

it.each(["linear", "wasmgc"] as const)(
  "#10923 reads the current constructor prototype from its own table (%s)",
  async (backend) => {
    const body =
      setup +
      `
function Entry(n) { this.f0 = n; if (n < 0) return { f0: 42 }; }
var total = 0;
for (var j = 0; j < ${reads}; j++) {
  total += make(j % 2 ? Entry : Row, j).f0;
}
var input = { get n() { calls++; Entry.prototype = {updated: 73}; return 7; } };
out += total + ":" + make(Entry, input.n).updated + ":" + calls;
Entry.prototype = 42;
out += ":" + make(Entry, 9).f0 + ":" + make(Entry, -1).f0;
Object.defineProperty(Entry, "active", { get() { calls++; return this === Entry; } });
var proxied = new Proxy(Entry, {
  get(target, key, receiver) { calls++; return receiver === proxied ? key : "wrong"; }
});
out += ":" + Entry.active + ":" + proxied.prototype + ":" + calls;`;
    const { mod, count } = await measuredReads(
      body,
      { entered: /^__read_wide_key$/, slow: /^__module_cold_chunk_wide_key$/, construct: /^__construct/ },
      backend,
    );
    expect(count("construct")).toBeGreaterThanOrEqual(reads);
    expect(count("entered") - count("slow")).toBeGreaterThanOrEqual(reads);
    if (backend === "wasmgc") checkHintMiss(mod, "prototype", count("slow") + reads);
  },
  180_000,
);

it("reads live inherited data and keeps the receiver on misses", async () => {
  const { count } = await measuredReads(program, { literal: /__read_wide_key$/, general: /:js\.object\.get$/ });
  expect(count("literal")).toBeGreaterThanOrEqual(reads);
  expect(count("general")).toBeGreaterThan(0);
  expect(count("general")).toBeLessThan(reads);
}, 180_000);

it.each(["linear", "wasmgc"] as const)(
  "#10659 shares only empty element storage when property reads already carry the receiver (%s)",
  async (backend) => {
    const source = `"use strict";
var out = "";

function empty(again) { return again ? empty(false) : []; }
var left = empty(true), right = empty(false), zero = new Array(-0), holes = new Array(4);
left.push(17);
right[2] = 23;
zero[1] = 5;
holes[3] = 9;
out += [left !== right, left.length, left[0], right.length, 0 in right, right[2], zero.length, holes.length, holes[3]].join(":");
Object.defineProperty(right, "length", {writable: false});
try { right.push(11); } catch (e) { out += ":caught"; }
out += ":" + left.push(8) + ":" + zero.push(7) + ":" + right.length;
var proxy = new Proxy(left, { get(t, k) { out += ":" + k; return t[k]; } });
out += proxy.length;
`;
    const { names, count } = await measuredReads(source, { empty: /^__create_empty_array$/ }, backend);
    expect(names).not.toContain("__get_with_property_read_base");
    expect(count("empty")).toBeGreaterThanOrEqual(2);
  },
  180_000,
);

it("#10443 keeps direct fields across ordinary reads and checks each changed receiver", async () => {
  const body =
    setup +
    `
function edit(row) { row.f1 = row.f0 + 1; out += row.f1 + ";"; }
for (var i = 0; i < ${reads}; i++) edit(i % 2 ? a : b);
var traps = new Proxy({}, {
  get(target, key, receiver) { calls++; out += key + ":" + (receiver === a); return 90; },
  set(target, key, value, receiver) { calls++; out += key + ":" + value + ":" + (receiver === a); return true; }
});
out += traps.direct;
Object.setPrototypeOf(a, traps);
edit(a);
var inherited = a.inherited;
out += inherited;
a.extra = 41;
Object.setPrototypeOf(a, null); edit(a);
Object.defineProperty(b, "f0", { get() { calls++; out += this === b; return 42; } });
edit(b);
var held = Proxy.revocable(a, {});
edit(held.proxy); held.revoke();
try { edit(held.proxy); } catch (e) { out += e.name; }
out += calls;
var child = make(Row, 1), parent = new Uint8Array([5]);
Object.setPrototypeOf(child, parent); child[0] = 9;
out += parent[0] + ":" + child[0] + ":" + Object.hasOwn(child, "0");`;
  const { count, names } = await measuredReads(body, {
    proxy: /:js\.object\.is-proxy$/,
    walk: /helper:proxy-walk$/,
    append: /^__wide_append$/,
    fixed: /^__read_fixed_field_/,
    wide: /^__read_wide_key$/,
  });
  expect(names).not.toContain("__get_with_property_read_base");
  // #10640 The direct test runs before linking. Only later checks can enter the walk.
  expect(count("proxy")).toBeGreaterThan(count("walk"));
  expect(count("walk")).toBeGreaterThan(0);
  expect(count("append")).toBeGreaterThanOrEqual(fieldCount);
  expect(count("wide")).toBeGreaterThan(0);
  // Every failed fixed read calls the wide reader, except for a few of proxies. Two fixed reads per turn leave room for them,
  // so subtracting all wide reads gives a lower bound on hits.
  expect(count("fixed") - count("wide")).toBeGreaterThanOrEqual(reads);
}, 180_000);

it("runs a proxy prototype trap once with the original receiver", async () => {
  const body =
    setup +
    `
call(a);
Object.setPrototypeOf(a, new Proxy({run: minus}, {
  get(target, name, receiver) {
    calls++; out += name + ":" + (receiver === a) + ":";
    return plus;
  }
}));
call(a); out += calls;`;
  await agreesWithNode(body, false, runnerOptions(), freshRealmOut);
}, 180_000);

it.each(["linear", "wasmgc"] as const)(
  "returns cached rows before entering the general reader (%s)",
  async (backend) => {
    const body =
      setup +
      `
// More distinct names than fixed slots force row lookups. The same
// field has different offsets, and changes must be visible immediately.
function total(o) { return ${Array.from({ length: 24 }, (_, i) => `o.r${i}`).join(" + ")}; }
b.extra = 6;
${Array.from({ length: 24 }, (_, i) => `a.r${i} = ${i}; b.r${i} = ${i + 1};`).join(" ")}
for (var step=0;step<${reads};step++) {
  if (total(a) !== 276 || total(b) !== 300) throw step;
}
b.r23 = 44; out += total(b);
delete b.r23; out += total(b);
Object.defineProperty(b, "r23", {get() { calls++; return 23; }});
out += ":" + total(b) + ":" + calls;`;
    const { count } = await measuredReads(
      body,
      { entered: /^__read_wide_key$/, slow: /^__module_cold_chunk_wide_key$/ },
      backend,
    );
    // Two objects and at least six non-fixed fields each, after warmup.
    expect(count("entered") - count("slow")).toBeGreaterThanOrEqual(12 * (reads - 1));
  },
  180_000,
);

it.each(["linear", "wasmgc"] as const)(
  "a profiled field keeps its checks when the receiver changes (%s)",
  async (backend) => {
    const body =
      setup +
      `
function selected(o) { return o.spare; }
a.other = 6; a.spare = 17;
for (var j=0;j<${reads};j++) {
  if (selected(a) !== 17) throw j;
}
delete a.spare;
Object.defineProperty(Row.prototype, "spare", { configurable:true, get(){calls++;return this.f0;} });
out += selected(a) + ":" + selected(b) + ":" + calls;
Object.defineProperty(a, "spare", {get(){calls++;return 13;}});
out += selected(a) + ":" + calls;`;
    const counters = { first: /^__read_fixed_field_0$/, second: /^__read_fixed_field_1$/ };
    for (const [names, hot, cold] of [
      [["spare", "other"], "first", "second"],
      [["other", "spare"], "second", "first"],
    ] as const) {
      vi.restoreAllMocks();
      const { count } = await measuredReads(body, counters, backend, [...names]);
      expect(count(hot)).toBeGreaterThanOrEqual(reads);
      expect(count(cold)).toBeLessThan(reads);
    }
  },
  180_000,
);

it.each(["linear", "wasmgc"] as const)(
  "#11091 wraps a literal table probe and reads past two collisions without restarting (%s)",
  async (backend) => {
    for (const key of ["key3039", "key10570", "key19177", "key22034"])
      expect(nativeStringLiteralHash(key) & 0xfff).toBe(0xfff);
    const body =
      setup +
      `
a.extra = 41; Object.setPrototypeOf(a, null);
function lookup(o) { return o.key10570; }
function show(o) { out += String(lookup(o)) + ";"; }
var second = {key3039: 11}, third = {key3039: 23, key19177: 29};
Object.defineProperty(second, "key10570", {configurable: true, value: 13});
var fourth = {key3039: 37, key19177: 41, key22034: 43};
show(third);
Object.defineProperty(third, "key10570", {value: 31});
Object.defineProperty(fourth, "key10570", {value: 47});
show(a);
for (var j = 0; j < ${reads}; ++j) {
  show(second);
  show(third);
  show(fourth);
}
Object.defineProperty(second, "key10570", {
  configurable: true, get() {
    calls++;
    delete this.key10570;
    return this === second ? 17 : -1;
  }
});
show(second); show(second); show(third); show(new Proxy(third, {}));
delete third.key19177; show(third);
out += calls;`;
    const { count, mod } = await measuredReads(
      body,
      { literal: /^__read_wide_key$/, slow: /^__module_cold_chunk_wide_key$/ },
      backend,
    );
    expect(count("literal")).toBeGreaterThanOrEqual(3 * reads);
    expect(count("slow")).toBeGreaterThanOrEqual(2 * reads);
    const step = counter(mod, "steps");
    for (const fn of mod.functions) {
      if (fn.name !== "__module_cold_chunk_wide_key") continue;
      walkInstructions(fn.body, (op) => {
        if (op.op === "loop") op.body.unshift(...step);
      });
    }
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
    (exports.__module_init as () => void)();
    const steps = (exports.steps as WebAssembly.Global).value;
    // One step to the third slot and two to the fourth. Starting too late also fails this check.
    expect(steps).toBeGreaterThanOrEqual(3 * reads);
    expect(steps).toBeLessThan(4 * reads);
  },
  180_000,
);

const tableReads =
  setup +
  `
function score(o) { return o.score; }
function show(o) { out += String(score(o)) + ";"; }
// key6575 and score have the same low 12 FNV-1a bits (0x095).
var collision = {key6575: 99};
collision.score = 13;
for (var k = 0; k < ${reads}; k++) {
  collision.score = k;
  if (score(collision) !== k) throw k;
}
Object.defineProperty(collision, "score", {
  configurable: true, get() {
    calls++; out += this === collision;
    delete this.score;
    return 17;
  }
});
show(collision); show(collision);
Object.setPrototypeOf(collision, {score: 23}); show(collision);
collision.score = null; show(collision);
collision.score = 13;
delete collision.key6575;
show(collision);
var names = {"π🚀": 9, "0": 13, length: 4};
function unusual(o) { out += o["π🚀"] + ":" + o["0"] + ":" + o.length + ";"; }
unusual(names);
unusual([7, 8]);
delete names["π🚀"];
Object.setPrototypeOf(names, {get ["π🚀"](){ calls++; return 23; }});
unusual(names);
var x = {score: 41};
for (var i = 0; i < ${reads}; i++) {
  if (score(x) !== 41) throw i;
  if (score(a) !== undefined) throw i;
}
x.score = null; show(x);
for (var j = 0; j < 80; j++) x["key" + j] = j;
x.score = x.key37; show(x);
Object.setPrototypeOf(x, {score: 17});
delete x.score; show(x);
Object.defineProperty(x, "score", {
  configurable: true, get() {
    calls++; out += this === x;
    Object.defineProperty(this, "score", {configurable: true, value: 42});
    return 40;
  }
});
show(x); show(x);
a.score = 7; show(a);
Object.defineProperty(a, "score", {
  configurable: true, get() { calls++; throw this.f0; }
});
try { show(a); } catch (e) { out += e + ";"; }
Object.defineProperty(a, "score", {value: 23}); show(a);
show(new Proxy(x, { get(t, k, r) { calls++; return t[k] + 1; } }));
out += calls;`;

it.each(["linear", "wasmgc"] as const)(
  "#10590 reads both live slots and preserves wide and effectful misses (%s)",
  async (backend) => {
    const { count, mod } = await measuredReads(
      tableReads,
      { entered: /^__read_wide_key$/, slow: /^__module_cold_chunk_wide_key$/ },
      backend,
    );
    // #10809 The reader itself knows that `a` lacks the key.
    expect(count("slow")).toBeLessThan(reads);
    expect(count("entered") - count("slow")).toBeGreaterThanOrEqual(3 * reads);
    if (backend === "wasmgc") {
      const types = indexPhysicalTypes(mod.types).entries;
      const fields: string[] = [];
      const reader = mod.functions.find((fn) => fn.name === "__read_wide_key")!;
      walkInstructions(reader.body, (op) => {
        if (op.op === "struct.get") {
          const type = types[op.typeIdx]?.definition;
          if (type?.kind === "struct") fields.push(type.name + "." + type.fields[op.fieldIdx]?.name);
        }
      });
      expect(fields).not.toContain("HashedString.hash");
      expect(fields).toContain("$WidePlace.hash");
      checkHintMiss(mod, "score", count("slow") + reads);
    }
  },
  180_000,
);

function checkHintMiss(mod: Awaited<ReturnType<typeof measuredReads>>["mod"], key: string, minimum: number) {
  // #10638 A wrong slot can never turn another property's value into the answer.
  const hash = nativeStringLiteralHash(key);
  const place = mod.globals.find(({ name, init }) => {
    const hint = init[PLACE.hash];
    return name === "widePlace" && hint?.op === "i32.const" && hint.value === hash;
  });
  expect(place).toBeDefined();
  place!.init[PLACE.hash] = { op: "i32.const", value: hash ^ 1 };
  const altered = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
  (altered.exports.__module_init as () => void)();
  expect((altered.exports.slow as WebAssembly.Global).value).toBeGreaterThanOrEqual(minimum);
}

it("#10590 keeps literal table reads in agreement with Node in linear memory", async () => {
  await agreesWithNode(tableReads, true, { ...runnerOptions(), target: "linear", backend: "linear" }, freshRealmOut);
}, 180_000);

it("#10644 skips the keyed collection reader when only an ordinary property has the name", async () => {
  const { names, count } = await measuredReads(
    program +
      `
function readHas(o) { return o.has; }
out += String(readHas(a)) + ":" + String(readHas({has: 8}));`,
    { literal: /^__read_wide_key$/ },
  );
  expect(count("literal")).toBeGreaterThan(0);
  expect(names).not.toContain("__read_collection_method");
}, 180_000);

const collectionEdits =
  program +
  `
function has(o) { return o.has; }
function show(o) { out += String(has(o)) + ";"; }
var set = new Set([1]), map = new Map([[1, 2]]), array = [3];
show(a); show(b);
var objects = [set, map, array];
var parent = {has: 41};
for (var j = 0; j < objects.length; j++) {
  var item = objects[j];
  Object.setPrototypeOf(item, parent);
  for (var i = 0; i < ${reads}; i++) if (has(item) !== 41) throw i;
  parent.has = 61;
  show(item);
  item[["h", "as"].join("")] = 88;
  show(item);
  delete item.has;
  show(item);
  Object.defineProperty(item, "has", {configurable: true, get() { calls++; return this === item ? 42 : -1; }});
  show(item);
  delete item.has;
  Object.defineProperty(parent, "has", {configurable: true, get() {
    calls++; out += this === item;
    Object.defineProperty(parent, "has", {configurable: true, writable: true, value: 41});
    return 32;
  }});
  show(item);
  show(item);
  Object.setPrototypeOf(item, new Proxy(parent, {get(t, k, r) { calls++; return r === item ? 13 : -2; }}));
  show(item);
  Object.setPrototypeOf(item, null);
  show(item);
}
// key1330 and get have identical low 12 hash bits. The second probe must still check the descriptor.
var other = {key1330: 12};
other.get = 15;
function readGet(o) { return o.get; }
Object.setPrototypeOf(map, other);
out += readGet(map);
delete other.key1330;
out += readGet(map);
Object.defineProperty(other, "get", {configurable: true, get() { calls++; throw this === map ? 17 : -3; }});
try { readGet(map); } catch (e) { out += e; }
delete other.get;
out += String(readGet(map));
Object.setPrototypeOf(array, {"0": 17, length: 10});
function at(o) { out += o["0"] + ":" + o.length + ":" + calls; }
at(array);`;

it("#10644 uses the current collection prototype for a method name with no own property", async () => {
  const { mod, count } = await measuredReads(collectionEdits, {
    method: /^__read_collection_method$/,
    slow: /^__module_cold_chunk_wide_key$/,
  });
  // The loop over the array has a reader of its own.
  expect(count("method")).toBeGreaterThanOrEqual(2 * reads);
  checkHintMiss(mod, "has", count("slow") + reads);
}, 180_000);

it("#10644 preserves collection receivers and own indices in linear memory", async () => {
  await agreesWithNode(
    collectionEdits,
    true,
    { ...runnerOptions(), target: "linear", backend: "linear" },
    freshRealmOut,
  );
}, 180_000);

const sizeReads =
  setup +
  `
// Keep an unknown write on the receiver shared with the size reads.
a[key(0)] = plus;
function showSize(o) { out += String(o.size) + ";"; }
var map = new Map(), set = new Set();
for (var j = 0; j < ${reads}; j++) {
  map.set(j, 1); set.add(j % 3);
  showSize(map); showSize(set);
}
map.delete(1); set.clear();
showSize(map); showSize(set);
Object.defineProperty(map, "size", {value: 42, configurable: true});
showSize(map);
delete map.size;
showSize(map);
var saved = Object.getOwnPropertyDescriptor(Map.prototype, "size");
var other = Object.getOwnPropertyDescriptor(Set.prototype, "size");
Object.defineProperty(Map.prototype, "size", other);
try { showSize(map); } catch (e) { out += e instanceof TypeError; }
Object.defineProperty(Map.prototype, "size", {
  configurable: true, get() { calls++; return this === map ? 37 : -1; }
});
showSize(map);
out += calls + ";";
delete Map.prototype.size;
showSize(map);
Object.defineProperty(Map.prototype, "size", saved);
showSize(map);
Object.setPrototypeOf(set, {size: 17});
showSize(set);
showSize(a);`;

it("#10680 reads live collection sizes directly and checks the getter and receiver", async () => {
  const { mod, count } = await measuredReads(sizeReads, {
    method: /^__read_collection_method$/,
    slow: /^__module_cold_chunk_wide_key$/,
    size: /^__realm_(?:Map|Set)_size$/,
  });
  expect(count("method")).toBeGreaterThanOrEqual(2 * reads);
  expect(count("size")).toBeGreaterThanOrEqual(2 * reads);
  checkHintMiss(mod, "size", count("slow") + 2 * reads);
}, 180_000);

it("#10680 observes collection size edits in linear memory", async () => {
  await agreesWithNode(sizeReads, true, { ...runnerOptions(), target: "linear", backend: "linear" }, freshRealmOut);
}, 180_000);

it("uses the profile only to rank eligible keys and ignores invalid rankings", () => {
  const keys = new Map([
    [0, { place: 0, name: "ordinary", read: 10, write: 1 }],
    [1, { place: 1, name: "rare", read: 1, write: 1 }],
    [2, { place: 2, name: "readOnly", read: 20, write: 0 }],
    [3, { place: 3, name: "late", read: 20, write: 1 }],
  ]);
  const rank = (names?: readonly string[]) => [...chooseFixedKeys(keys, new Set(), 3, names).keys()];
  expect(rank()).toEqual([0, 1]);
  expect(rank(["missing", "readOnly", "late", "rare"])).toEqual([1, 0]);
  expect(rank(["rare", "rare"])).toEqual(rank());
  expect(rank(["rare", ...Array.from({ length: 18 }, (_, i) => String(i))])).toEqual(rank());
});

it.each(["linear", "wasmgc"] as const)(
  "trains on fixed fields and cached rows without counting inherited getters (%s)",
  async (backend) => {
    const keys = Array.from({ length: 24 }, (_, k) => "x" + k);
    const source =
      setup +
      `
  ${keys.map((key, i) => "a." + key + "=" + i + ";").join(" ")}
  function take(o){return o.x23;}
  function other(o){return o.f0;}
  function inherited(o){return o.alt;}
  b.alt=21;
  Object.defineProperty(Row.prototype, "alt",{get(){calls++;return 67;}});
  for(var i=0;i<80;i++) {
    if(take(a)!==23||inherited(a)!==67)throw i;
    if(i<30 && other(a)!==10)throw i;
  }
  delete a.x23;
  Object.defineProperty(a,"x23",{get(){calls++;return 9;}});
  out+=take(a)+":"+calls;`;
    const { instance, count } = await measuredReads(
      source,
      { fixed: /^__read_fixed_field_/, row: /^__read_wide_key$/ },
      backend,
      "instrument",
    );
    expect(count("fixed")).toBeGreaterThanOrEqual(30);
    expect(count("row")).toBeGreaterThanOrEqual(80);
    // Inspect the actual hit counts. Neither the inherited getter nor the
    // own getter installed after deletion should be credited to a field.
    const hits = wideFieldCounts(instance);
    expect(hits.get("alt")).toBe(0);
    expect(hits.get("f0")).toBe(30);
    expect(hits.get("x23")).toBe(80);
    const profile = collectWideFieldProfile(instance);
    expect(profile.wideFields).toEqual(["x23", "f0"]);
    vi.restoreAllMocks();
    const trained = await measuredReads(source, { first: /^__read_fixed_field_0$/ }, backend, profile.wideFields);
    expect(trained.count("first")).toBe(81);
    expect(() => collectWideFieldProfile(trained.instance)).toThrow(/No wide-field/);
  },
  180_000,
);

it.each(["linear", "wasmgc"] as const)(
  "trains on three recurring rows but skips nulls and getters (%s)",
  async (backend) => {
    const source =
      setup +
      `
    var c=make(Row,30);
    function fill(o, count) {
      ${Array.from({ length: 22 }, (_, k) => "o.pad" + k + "=" + k + ";").join(" ")}
      if(count>0)o.spare=11;
      if(count>1)o.extra=12;
      o.choice=count;
      o.empty=null;
    }
    fill(a,0); fill(b,1); fill(c,2);
    function take(o) { return o.choice; }
    var rows=[a,b,c];
    for(var i=0;i<60;i++) {
      var index=i%3, row=rows[index];
      if(take(row)!==index || row.empty!==null)throw i;
    }
    Object.defineProperty(a,"choice",{get(){calls++;return 87;}});
    if(take(a)!==87 || calls!==1)throw 99;
    out+="ok";`;
    const { instance, count } = await measuredReads(
      source,
      { row: /^__read_wide_key$/, slot: /^__wide_slot$/ },
      backend,
      "instrument",
    );
    expect(count("row")).toBeGreaterThanOrEqual(120);
    expect(count("slot")).toBeGreaterThanOrEqual(60);
    const hits = wideFieldCounts(instance);
    expect({ choice: hits.get("choice"), empty: hits.get("empty") }).toEqual({ choice: 60, empty: 0 });
    expect(collectWideFieldProfile(instance).wideFields).toEqual(["choice"]);
  },
  180_000,
);

it.each(["linear", "wasmgc"] as const)(
  "a trained field moves for a computed key while the other receiver stays fast (%s)",
  async (backend) => {
    const source = `
"use strict";
var out = "";
function C(v) { this.x=1; this.y=2; this.id=v; }
function D(v) { this.x=3; this.y=4; this.id=v; }
var makers=[C,D];
function make(i) { return new (makers[i])(i); }
function write(o,key,v) { o[key]=v; }
function scan(o,n) { var s=0; for(var i=0;i<n;i++)s+=o.x+o.y; return s; }
function show(v) { out += String(v) + ";"; }
var a=make(0), b=make(1);
show(scan(a,30)); show(scan(b,30));
write(a,"y","fallback"); show(scan(a,3)); show(scan(b,30));
write(a,"y",5); show(scan(a,3)); show(scan(b,2));`;
    const counters = { moved: /__write_moved_field$/, materialized: /__materialize_wide_record$/ };
    const first = await measuredReads(source, {}, backend, "instrument");
    const order = collectWideFieldProfile(first.instance).wideFields;
    expect(order).toEqual(expect.arrayContaining(["x", "y"]));
    vi.restoreAllMocks();
    const trained = await measuredReads(source, counters, backend, order);
    expect(trained.count("materialized")).toBe(0);
    expect(trained.count("moved")).toBe(2);
    expect(() => collectWideFieldProfile(trained.instance)).toThrow(/No wide-field/);
    vi.restoreAllMocks();
    const withGetter =
      source +
      `
Object.defineProperty(a,"x",{get(){out+="g";return 7;}});
show(scan(a,2)); show(scan(b,2));`;
    const changed = await measuredReads(withGetter, counters, backend, order);
    expect(changed.count("materialized")).toBe(1);
    expect(changed.count("moved")).toBe(2);
  },
  240_000,
);

it.each(["linear", "wasmgc"] as const)(
  "a computed miss runs key coercion and the inherited setter exactly once (%s)",
  async (backend) => {
    const source = `
"use strict";
var out = "";
function C(v) { this.x=1; this.y=2; this.id=v; }
function D(v) { this.x=3; this.y=4; this.id=v; }
var makers=[C,D];
function make(i) { return new (makers[i])(i); }
function write(o,key,v) { o[key]=v; }
function scan(o,n) { var s=0; for(var i=0;i<n;i++)s+=o.x+o.y; return s; }
Object.defineProperty(C.prototype,"next",{set(v){out += this===a?"set":"wrong"; this.x=v;}});
Object.defineProperty(C.prototype,"blocked",{value:0,writable:false});
var a=make(0), b=make(1);
out += scan(a,4);
write(a,{toString(){out+="key";return "next";}},7);
try { write(a,"blocked",11); } catch (e) {out+=e instanceof TypeError;}
out += scan(a,4) + ":" + scan(b,4);
out += Object.prototype.hasOwnProperty.call(a,"next");
// Exercise the same writer on a trained field after both misses.
write(b,"y","fallback"); out += scan(b,2);`;
    const { count } = await measuredReads(source, { moved: /^__write_moved_field$/ }, backend, ["x", "y"]);
    expect(count("moved")).toBe(1);
  },
  180_000,
);
