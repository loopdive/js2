// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { RECORD_WIDTH } from "../src/backend/wasmgc/program/compact-record-storage.js";
import {
  collectPropertyReadProfile,
  hotOwnDataSites,
  type PropertyReadProfiling,
} from "../src/backend/wasmgc/program/property-read-profile.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { HASHED_STRING_HASH_FIELD } from "../src/runtime/wasmgc/values/string-layouts.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const wideFields = (object: string) =>
  Array.from({ length: RECORD_WIDTH }, (_, i) => `${object}.wide${i} = ${i};`).join(" ");
const setup = `
  "use strict";
  var out = "";
  function note(value) { out += "|" + value; }
  function keys(value) {
    var names = Object.keys(value);
    note(names.length);
    for (var i = 0; i < names.length; i++) note(names[i]);
  }
  function Entry(n) { this.label = "new"; this.amount = n; this.done = false; }
  function createEntry(n) { return new Entry(n); }
  function make(C, n) { return new C(n); }
  function read(o) { return o.amount; }
`;
// (#9025) One constructor with more fields than a record holds, and no other `new`: the module allocates no record.
const withoutRecords = setup
  .replace("this.done = false; }", `this.done = false; ${wideFields("this")} }`)
  .replace("  function make(C, n) { return new C(n); }\n", "");
const withWrapper = setup + `note(read(new String("probe")));\n`;
// (#8482) A program with a collection has a wider ordinary object, whose records are compact too.
const withMap = setup + `var map = new Map(); map.set("probe", 3); note(map.get("probe"));\n`;

const mutations = `
  var wide = createEntry(13);
  wide.field0 = 100; wide.field1 = 101; wide.field2 = 102;
  wide.field3 = 103; wide.field4 = 104; wide.field5 = 105;
  note(wide.field5); wide.field6 = 106; note(wide.field4); note(wide.field5);
  for (var i = 7; i < 32; i++) wide["field" + i] = 100 + i;
  note(wide.field5); note(wide.field6); note(wide.field31); note(read(wide)); keys(wide);

  function Flags() { this.e = this.d = this.c = this.b = this.a = false; }
  function createFlags() { return new Flags(); }
  var flags = createFlags();
  note(flags.a); note(flags.b); note(flags.c); note(flags.d); note(flags.e); keys(flags);
  // Only the last key is inherited. Its setter must see the four earlier writes.
  Object.defineProperty(Flags.prototype, "e", { set: function(v) { note(v); keys(this); } });
  keys(createFlags());

  function readPair(o) { var label = o.label, amount = o.amount; note(label); note(amount); }
  function reassign(o) { var label = o.label; o = o.amount; note(label); note(o.label); }
  var live = createEntry(41);
  readPair(live);
  live.label = "edited"; readPair(live);
  live.amount = createEntry(43); reassign(live);

  // The first slot agrees, but the second belongs to a different key.
  function Reordered(n) { this.label = "other"; this.done = false; this.amount = n; }
  function createReordered(n) { return new Reordered(n); }
  readPair(createReordered(54));

  var changed = createEntry(19), step = 0;
  Object.defineProperty(changed, "label", { get: function() {
    note(++step);
    if (step === 1) this.amount = 78;
    if (step === 3) throw 83;
    return "getter";
  }});
  readPair(changed);
  Object.defineProperty(changed, "amount", { get: function() { note("second"); throw 82; } });
  try { readPair(changed); } catch (e) { note(e); }
  try { readPair(changed); } catch (e) { note(e); }

  function Other() {}
  function createOther() { return new Other(); }
  function inherit(p) { return Object.create(p); }
  keys(createOther()); keys(inherit(wide));
  note(read(make(Entry, 19))); keys(make(Other, 0));

  function swap(o, a, b) { o.label = a; o.done = b; }
  var pair = createEntry(37);
  swap(pair, 1, "hit"); note(pair.label); note(pair.done);
  pair.label = null;
  swap(pair, 2, "null"); note(pair.label); note(pair.done);
  delete pair.done;
  swap(pair, 3, "missing"); note(pair.label); note(pair.done); keys(pair);
  Object.defineProperty(pair, "done", { configurable: true, set: function(v) {
    note(this === pair); note(this.label); note(v); throw 94;
  }});
  try { swap(pair, 4, "setter"); } catch (e) { note(e); }
  note(pair.label);
  Object.defineProperty(pair, "done", { value: "kept", writable: false });
  try { swap(pair, 5, "readonly"); } catch (e) { note(e.name); }
  note(pair.label); note(pair.done);

  function put(o, part, value) { o[part + "olpc"] = value; }
  var a = createEntry(7), alias = a, b = createEntry(11);
  a["1fuolpc"] = 17;
  put(alias, "1fu", 31);
  note(a["1fuolpc"]); keys(alias);
  b["1fuolpc"] = 17; b["0egfk4u"] = 23;
  note(b["1fuolpc"]); note(b["0egfk4u"]);
  alias.amount = 42; note(read(a)); note(read(b));

  // The first slot for probe is occupied by candidateKey, whose full hash differs.
  // Reenter the displaced getter after deleting that earlier key.
  var receiver = createEntry(60);
  Entry.prototype.candidateKey = 61;
  note(receiver.probe);
  Object.defineProperty(Entry.prototype, "probe", {
    configurable: true, enumerable: true,
    get: function() { note(this.amount); return 62; },
    set: function(n) {
      note(this === receiver); note(n); delete Entry.prototype.candidateKey;
      note(createEntry(63).probe); this.seen = n;
    }
  });
  note(createEntry(64).probe); receiver.probe = 65;
  note(receiver.seen); keys(receiver);
  Entry.prototype.candidateKey = 66; keys(Entry.prototype);
  delete Entry.prototype.probe; note(createEntry(67).probe);
  Entry.prototype.probe = 68; note(createEntry(69).probe); keys(Entry.prototype);
  delete Entry.prototype.probe; delete Entry.prototype.candidateKey;

  // The two different names have the same complete hash. Recheck the live
  // prototype even if the same receiver just observed a miss.
  var equalHash = createEntry(32);
  Entry.prototype["1fuolpc"] = 33;
  note(equalHash["0egfk4u"]);
  Entry.prototype["0egfk4u"] = 34;
  note(equalHash["0egfk4u"]); note(equalHash["1fuolpc"]);
  delete Entry.prototype["1fuolpc"];
  note(createEntry(35)["0egfk4u"]); delete Entry.prototype["0egfk4u"];

  var shadow = createEntry(23);
  note(shadow.extra); Entry.prototype.extra = 71; note(shadow.extra);
  shadow.extra = 72; note(shadow.extra); note(b.extra);
  delete shadow.extra; note(shadow.extra); shadow.extra = undefined; note(shadow.extra); keys(shadow);
  keys(a);
  var d = Object.getOwnPropertyDescriptor(alias, "amount");
  note(d.value); note(d.writable); note(d.enumerable); note(d.configurable);
  delete a.label; alias.label = "last"; keys(a);
  Object.defineProperty(alias, "amount", { configurable: true, get: function() {
    this.done = true;
    delete this.amount;
    this.amount = 61;
    return 57;
  }});
  note(read(a)); note(alias.done); note(read(alias)); keys(alias);
  Object.defineProperty(b, "amount", { value: 5, writable: false, enumerable: false });
  try { b.amount = 9; } catch (e) { note(e.name); }
  note(read(b)); keys(b);

  var fixed = createEntry(27);
  Object.preventExtensions(fixed);
  fixed.amount = 28;
  try { fixed.later = 10; } catch (e) { note(e.name); }
  note(read(fixed)); note(fixed.later); keys(fixed);

  var parent = createEntry(41), child = Object.create(parent);
  note(read(child)); child.amount = 43;
  note(read(parent)); note(read(child)); keys(child);
  delete child.amount; parent.amount = 44; note(read(child));

  var reentrant = createEntry(45);
  Object.defineProperty(Entry.prototype, "inspect", { get: function() {
    note(this === reentrant);
    var before = this.amount;
    this.amount = before + 1;
    delete this.done;
    this.done = true;
    return before;
  }});
  note(reentrant.inspect); note(read(reentrant)); note(reentrant.done); keys(reentrant);
  Object.defineProperty(Entry.prototype, "mark", { set: function(n) {
    note(this === active); this.amount = n; throw 93;
  }});
  var active = createEntry(51);
  try { active.mark = 52; } catch (e) { note(e); }
  note(read(active)); keys(active);

  var observed, calls = 0;
  Object.defineProperty(Entry.prototype, "amount", { configurable: true, set: function(n) {
    calls++;
    observed = this;
    note(this.label); note(this.done);
    this.seen = n;
    if (n === 88) throw 91;
  }});
  var c = createEntry(36);
  note(observed === c); note(c.seen); note(c.done); keys(c);
  try { createEntry(88); } catch (e) { note(e); }
  note(calls); note(observed.seen); note(observed.done); keys(observed);
  delete Entry.prototype.amount;
  Object.defineProperty(Entry.prototype, "amount", { value: 56, writable: false });
  try { createEntry(92); } catch (e) { note(e.name); }
  note(read(c)); note(read(a));
`;

// A missing wrapper or a deleted allocation must not look like a successful rejection.
function callsFrom(mod: WasmModule, name: string) {
  const fn = mod.functions.find((fn) => fn.name === name);
  if (!fn) throw new Error("Missing source wrapper " + name);
  const calls = new Set<number>();
  walkInstructionDag(fn.body, (op) => {
    // (#8731) A call in return position is a tail call.
    if (op.op === "call" || op.op === "return_call") calls.add(absoluteFuncIndex(mod, op.funcIdx));
  });
  return calls;
}

function ordinaryFactory(mod: WasmModule) {
  const index = mod.functions.findIndex((fn) => fn.name?.endsWith("source-objects:js.object.create-with-prototype"));
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

function checkHashReads(mod: WasmModule) {
  const types = indexPhysicalTypes(mod.types).entries;
  const hashRead = (op: Instr) =>
    op.op === "struct.get" &&
    op.fieldIdx === HASHED_STRING_HASH_FIELD &&
    types[op.typeIdx]?.definition.name === "HashedString";
  // A probe still needs the live occupant's hash. Its input hash belongs outside the walk.
  const parents = mod.functions.findIndex((fn) => fn.name === "__record_absent_on_parents");
  for (const [name, width] of [
    ["__record_absent_on_parents", 1],
    ["source-objects:js.object.try-initialize-fresh-three", 3],
    ["source-objects:js.object.try-initialize-fresh", 5],
    ["__record_transition", 0],
  ] as const) {
    const fn = mod.functions.find((f) => f.name.endsWith(name));
    if (!fn) throw new Error("Missing record helper " + name);
    const seen = new WeakSet<Instr[]>();
    let hashes = 0;
    const count = (op: Instr) => {
      if (hashRead(op)) hashes++;
    };
    if (width === 0) walkInstructionDag(fn.body, count);
    else
      walkInstructionDag(fn.body, (op) => {
        if (op.op === "loop") walkInstructionDag(op.body, count, seen);
      });
    expect(hashes, name).toBe(width);
  }
  // Each unrolled own scan loads the input once and each possible resident once.
  let scans = 0;
  for (const fn of mod.functions) {
    const prefix = fn.body[0];
    if (prefix?.op !== "block") continue;
    let probesParents = false,
      hashes = 0;
    walkInstructionDag(prefix.body, (op) => {
      if (op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === parents) probesParents = true;
      if (hashRead(op)) hashes++;
    });
    if (!probesParents) continue;
    scans++;
    expect(hashes, fn.name).toBe(RECORD_WIDTH + 1);
  }
  expect(scans).toBeGreaterThanOrEqual(2);
}

function checkAllocationSites(mod: WasmModule) {
  const ordinary = ordinaryFactory(mod);
  const compact = mod.functions.findIndex((fn) => fn.name === "__create_compact_record");
  expect(compact).toBeGreaterThanOrEqual(0);
  for (const [name, selected] of [
    ["createEntry", true],
    ["createFlags", true],
    ["createReordered", true],
    ["inherit", false],
    ["createOther", false],
    // `make` constructs a value: the shared function allocates for it (#8585), a record for any constructor (#8857).
    ["__construct:1", true],
  ] as const) {
    const calls = callsFrom(mod, name);
    expect(calls.has(compact), name).toBe(selected);
    expect(calls.has(ordinary), name).toBe(!selected);
  }
  const shared = mod.functions.findIndex((fn) => fn.name === "__construct:1");
  expect(callsFrom(mod, "make").has(shared), "make").toBe(true);
}

function counter(mod: WasmModule, name: string) {
  const index = mod.globals.length;
  mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name, desc: { kind: "global", index } });
  const increment: Instr[] = [
    { op: "global.get", index },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "global.set", index },
  ];
  return { index, increment };
}

// Count value accesses only before the first transition. Copying or clearing the slots
// inside the materializer must never make an all-fallback execution pass this check.
function observeInlineAccesses(captured: WasmModule) {
  const mod = structuredClone(captured);
  const types = indexPhysicalTypes(mod.types).entries;
  const record = types.find(({ definition }) => definition.name === "$CompactRecord");
  const tail = types.find(({ definition }) => definition.name === "$CompactRecordTail");
  if (!record || !tail) throw new Error("Missing compact record or tail type");
  const layout = record.definition.kind === "sub" ? record.definition.type : record.definition;
  if (layout.kind !== "struct") throw new Error("Missing compact record fields");
  expect(layout.fields.filter((field) => field.name.startsWith("value"))).toHaveLength(7);
  const materialize = mod.functions.find(({ name }) => name === "__materialize_record");
  if (!materialize) throw new Error("Missing compact record materializer");
  const transitions = counter(mod, "transitions");
  const tails = counter(mod, "tails");
  const reads = counter(mod, "reads");
  const groupedReads = counter(mod, "groupedReads");
  const writes = counter(mod, "writes");
  const attempts = counter(mod, "attempts");
  const pairWrites = counter(mod, "pairWrites");
  const triples = counter(mod, "triples");
  const groups = counter(mod, "groups");
  const avoided = counter(mod, "avoided");
  const searched = counter(mod, "searched");
  const parents = mod.functions.findIndex((fn) => fn.name === "__record_absent_on_parents");
  const replace = mod.functions.findIndex((fn) => fn.name?.endsWith("source-objects:js.object.try-replace-data-pair"));
  materialize.body.unshift(...transitions.increment);
  const seen = new WeakSet<Instr[]>();
  const probe = (body: Instr[], owner: number) => {
    if (seen.has(body)) return;
    seen.add(body);
    for (let i = body.length - 1; i >= 0; i--) {
      const op = body[i]!;
      walkChildren(op, (child) => probe(child, owner));
      // Only the single-key helper participates. A bounded walk can inspect
      // multiple cells, but exactly one empty cell replaces a complete search.
      if (owner === parents) {
        if (op.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!.name === "__ordinary_object_findOwn")
          body.splice(i, 0, ...searched.increment);
        if (op.op === "array.get") {
          const check = body[i + 1]?.op === "local.tee" ? i + 2 : i + 1;
          if (body[check]?.op !== "ref.is_null") throw new Error("Missing prototype slot test");
          body.splice(check + 1, 0, {
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: [...avoided.increment, { op: "i32.const", value: 1 }],
            else: [{ op: "i32.const", value: 0 }],
          });
        }
      }
      if (op.op === "call" && mod.functions[owner]!.name === "swap" && absoluteFuncIndex(mod, op.funcIdx) === replace) {
        body.splice(i, 0, ...attempts.increment);
      }
      if (op.op === "struct.new" && op.typeIdx === tail.typeIndex) body.splice(i, 0, ...tails.increment);
      if (op.op !== "struct.get" && op.op !== "struct.set") continue;
      if (op.typeIdx === record.typeIndex) {
        if (!layout.fields[op.fieldIdx]!.name.startsWith("value")) continue;
        // The setter copies the last inline value on overflow. A tail pointer
        // is also an internal load. Count the value read from the tail itself.
        if (op.op === "struct.get") {
          const next = body[i + 1];
          if (next?.op === "ref.cast" && next.typeIdx === tail.typeIndex) continue;
          if (mod.functions[owner]!.name.endsWith("source-objects:js.object.set")) continue;
        }
      } else if (op.typeIdx !== tail.typeIndex) continue;
      if (op.op === "struct.get" && mod.functions[owner]!.name === "readPair")
        body.splice(i, 0, ...groupedReads.increment);
      if (op.op === "struct.set") {
        const name = mod.functions[owner]!.name;
        if (owner === replace) body.splice(i, 0, ...pairWrites.increment);
        if (name.endsWith("source-objects:js.object.try-initialize-fresh-three"))
          body.splice(i, 0, ...triples.increment);
        if (name.endsWith("source-objects:js.object.try-initialize-fresh")) body.splice(i, 0, ...groups.increment);
      }
      body.splice(
        i,
        0,
        { op: "global.get", index: transitions.index },
        { op: "i32.eqz" },
        { op: "if", blockType: { kind: "empty" }, then: op.op === "struct.get" ? reads.increment : writes.increment },
      );
    }
  };
  for (const [i, fn] of mod.functions.entries()) if (fn !== materialize) probe(fn.body, i);
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  return {
    reads: (exports.reads as WebAssembly.Global).value,
    groupedReads: (exports.groupedReads as WebAssembly.Global).value,
    writes: (exports.writes as WebAssembly.Global).value,
    attempts: (exports.attempts as WebAssembly.Global).value,
    triples: (exports.triples as WebAssembly.Global).value,
    groups: (exports.groups as WebAssembly.Global).value,
    pairWrites: (exports.pairWrites as WebAssembly.Global).value,
    avoided: (exports.avoided as WebAssembly.Global).value,
    searched: (exports.searched as WebAssembly.Global).value,
    transitions: (exports.transitions as WebAssembly.Global).value,
    tails: (exports.tails as WebAssembly.Global).value,
  };
}

async function run(body: string, propertyReadProfiling?: PropertyReadProfiling, prelude = withWrapper) {
  const source = prelude + body;
  const expected = freshRealmOut(source);
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileAfterRpc(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
      ...runnerOptions(),
      ...(propertyReadProfiling && { propertyReadProfiling }),
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(Uint8Array.from(result.binary));
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod);
    (instance.exports.__module_init as () => void)();
    const captured = emission.mock.calls.at(-1)?.[0];
    if (!captured) throw new Error("Missing Wasm emission");
    return { captured, instance, digest: createHash("sha256").update(result.binary).digest("hex") };
  } finally {
    emission.mockRestore();
  }
}

it("checks both data slots and preserves ordered effects without a compact carrier", async () => {
  const { captured } = await run(
    `
    function swap(o, a, b) { o.label = a; o.done = b; }
    var item = createEntry(7);
    swap(item, 1, "hit"); note(item.label); note(item.done);
    Object.defineProperty(item, "done", { set: function(n) { note(this.label); note(n); throw 91; } });
    try { swap(item, 2, "caught"); } catch (e) { note(e); }
    note(item.label); note(read(item));
  `,
    undefined,
    withoutRecords,
  );
  expect(captured.functions.some((fn) => fn.name === "__materialize_record")).toBe(false);
  expect(captured.functions.some((fn) => fn.name === "__create_compact_record")).toBe(false);
  const replace = captured.functions.findIndex((fn) =>
    fn.name?.endsWith("source-objects:js.object.try-replace-data-pair"),
  );
  expect(replace).toBeGreaterThanOrEqual(0);
  expect(callsFrom(captured, "createEntry").has(ordinaryFactory(captured))).toBe(true);
  expect(callsFrom(captured, "swap").has(replace)).toBe(true);
}, 180_000);

it.each([
  ["a wrapper", withWrapper],
  ["a Map", withMap],
])(
  "beside %s, preserves record behavior across aliases, growth, reflection and inherited writes",
  async (_, prelude) => {
    expect(nativeStringLiteralHash("1fuolpc")).toBe(nativeStringLiteralHash("0egfk4u"));
    const first = nativeStringLiteralHash("candidateKey");
    const displaced = nativeStringLiteralHash("probe");
    expect(first).not.toBe(displaced);
    expect(first & 255).toBe(displaced & 255);
    const { captured } = await run(mutations, undefined, prelude);
    checkAllocationSites(captured);
    checkHashReads(captured);
    // The ninth property is read on both sides of adding the tenth. Only the first
    // read should still hit the compact tail before the dictionary takes over.
    const observed = observeInlineAccesses(captured);
    expect(observed.reads).toBe(1);
    const pair = captured.functions.find((fn) => fn.name === "readPair");
    expect(pair?.locals.filter((local) => local.name === "readGroupOwner")).toHaveLength(1);
    // The two calls on the original layout read both slots as a group. The reordered one misses the group, and each
    // of its two sites finds the slot (#8857).
    expect(observed.groupedReads).toBe(6);
    expect(observed.writes).toBeGreaterThanOrEqual(6);
    expect(observed.transitions).toBeGreaterThan(0);
    // All five calls in swap must reach the pair probe. Only the first can
    // commit both private slots. A null previous value is the miss sentinel.
    expect(observed.attempts).toBe(5);
    expect(observed.pairWrites).toBe(2);
    expect(observed.triples).toBeGreaterThanOrEqual(3);
    // Only the first Flags allocation can commit the five private slots.
    expect(observed.groups).toBe(5);
    expect(observed.avoided).toBeGreaterThan(0);
    expect(observed.searched).toBeGreaterThan(0);
  },
  180_000,
);

it("moves the seventh value only when the eighth own property is added", async () => {
  const { captured } = await run(`
    function seven() {
      var o = createEntry(1);
      o.d = 4; o.e = 5; o.f = 6; o.g = null;
      return o;
    }
    function update(o, g, h) { var old = o.g; o.g = g; o.h = h; return old; }
    var row = seven(), other = seven(), alias = row, token = {};
    row.g = token; note(alias.g === token);
    alias.h = 8; note(row.g === token);
    note(update(alias, 70, 80) === token); note(row.g); note(row.h);
    row.i = 9; alias.g = 71; note(row.g);

    Object.defineProperty(alias, "h", {
      get: function() { note("get"); return this.i; },
      set: function(n) { note(this.g); this.i = n; }
    });
    note(update(row, 72, 81)); note(alias.h);
    delete alias.g; keys(row); row.g = 73; keys(alias);

    Object.defineProperty(Entry.prototype, "h", {
      set: function(n) { note(this.g); note(n); this.g = 74; }
    });
    other.h = 8; note(other.g); keys(other);
  `);
  const observed = observeInlineAccesses(captured);
  // The inherited setter leaves the second object at seven own properties.
  expect(observed.tails).toBe(1);
  // The second update sees an accessor and must run both original writes in order.
  expect(observed.pairWrites).toBe(2);
}, 180_000);

it("keeps live values and enumeration order through profiled reads and materialization", async () => {
  const body = `
    Object.defineProperty(Number.prototype, "amount", { get: function() { return 7; } });
    Object.defineProperty(Boolean.prototype, "amount", { get: function() { return 9; } });
    Object.defineProperty(String.prototype, "amount", { get: function() { return 11; } });
    note(read(3)); note(read("text")); note(read(true));
    try { read(null); } catch (e) { note(e.name); }
    var item = createEntry(10), alias = item, total = 0;
    item.a = 1; item.b = 2; item.c = 3; item.d = 4; item.e = 5; item.f = 6;
    var plain = { amount: 3 };
    // The loop keeps the compiler from inlining the one site into each caller.
    function mixed(o) { for (;;) return o.amount; }
    for (var j = 0; j < 256; j++) total += mixed(plain);
    for (var i = 0; i < 32; i++) {
      alias.amount = i;
      total += read(item);
    }
    note(total); note(alias.f); note(mixed(item)); keys(alias);
    item.amount = 91; note(mixed(alias)); keys(item);
    Object.defineProperty(alias, "amount", { get: function() { return 73; } });
    note(mixed(item));
  `;
  const regular = await run(body);
  expect(regular.captured.functions.some((fn) => fn.name === "__get_with_property_read_base")).toBe(true);
  const training = await run(body, { mode: "instrument" });
  const profile = collectPropertyReadProfile(training.instance);
  expect(profile.moduleSha256).toBe(regular.digest);
  // Only mixed has 258 calls. Ordinary data and the materialized record hit; the final accessor must take the complete
  // read. The compact record never reaches the call: the site itself answers (#8857).
  const mixed = profile.sites.findIndex(([calls]) => calls === 258);
  expect(profile.sites[mixed]).toEqual([258, 257]);
  expect(hotOwnDataSites(profile, regular.digest).has(mixed)).toBe(true);
  const optimized = await run(body, { mode: "use", profile });
  expect(optimized.digest).not.toBe(regular.digest);
  expect(Object.keys(optimized.instance.exports)).toEqual(Object.keys(regular.instance.exports));
  for (const { captured } of [regular, optimized]) {
    const observed = observeInlineAccesses(captured);
    expect(observed.reads).toBeGreaterThanOrEqual(32);
    expect(observed.writes).toBeGreaterThanOrEqual(32);
    expect(observed.transitions).toBe(1);
  }
}, 180_000);

// (#8857) Unknown constructors elsewhere say nothing against the records of a large strict one.
it("keeps the records of a known constructor beside more unknown ones", { timeout: 60_000 }, async () => {
  const unknown = `(function () { function a() {} function b() {} function c() {}
    new a(); new b(); new c(); new a(); new b(); new c(); })();`;
  const pair = `function pair(o) { var a = o.label, b = o.amount; note(a); note(b); } pair(createEntry(4));`;
  const result = await compileAfterRpc(`${withWrapper}${pair}\n${unknown}`, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(result.wat).toContain("__create_compact_record");
});
