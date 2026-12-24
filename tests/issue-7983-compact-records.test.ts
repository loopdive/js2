// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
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
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import { CACHED_INDEX_KEY_LIMIT } from "../src/runtime/wasmgc/values/string-index-key-body.js";
import { HASHED_STRING_HASH_FIELD } from "../src/runtime/wasmgc/values/string-layouts.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
// Request an extensible ordinary carrier only for the positive subtype fixtures.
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
  let scans = 0,
    appends = 0;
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
    if (fn.name.startsWith("__append_compact_record_")) {
      appends++;
      expect(hashes, fn.name).toBe(1);
    } else {
      scans++;
      expect(hashes, fn.name).toBe(RECORD_WIDTH + 1);
    }
  }
  expect(scans).toBeGreaterThanOrEqual(2);
  expect(appends).toBeGreaterThan(0);
}

function checkAllocationSites(mod: WasmModule) {
  const ordinary = ordinaryFactory(mod);
  const factory = mod.functions.findIndex((fn) => fn.name === "__create_compact_record");
  const compact = indexPhysicalTypes(mod.types).entries.find(({ definition }) => definition.name === "$CompactRecord");
  expect(factory).toBeGreaterThanOrEqual(0);
  if (!compact) throw new Error("Missing compact record type");
  for (const [name, selected] of [
    ["createEntry", true],
    ["createFlags", true],
    ["createReordered", true],
    ["inherit", false],
    ["createOther", false],
    // `make` constructs a value: the shared function allocates for it (#8585).
    ["__construct:1", false],
  ] as const) {
    const calls = callsFrom(mod, name);
    const fn = mod.functions.find((fn) => fn.name === name);
    if (!fn) throw new Error("Missing allocation caller " + name);
    let allocations = 0;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "struct.new" && op.typeIdx === compact.typeIndex) allocations++;
    });
    expect(allocations, name).toBe(selected ? 1 : 0);
    expect(calls.has(factory), name).toBe(false);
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
  const pairFallbacks = new WeakSet<Instr>();
  const inlinePairStores = new WeakSet<Instr>();
  const isReplacement = (op: Instr | undefined) => op?.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === replace;
  materialize.body.unshift(...transitions.increment);
  const seen = new WeakSet<Instr[]>();
  const probe = (body: Instr[], owner: number) => {
    if (seen.has(body)) return;
    seen.add(body);
    for (let i = body.length - 1; i >= 0; i--) {
      const op = body[i]!;
      if (op.op === "block" && op.blockType.kind === "val") {
        const fast = op.body[0],
          miss = op.body.at(-1);
        if (fast?.op === "block" && miss && isReplacement(miss)) {
          pairFallbacks.add(miss);
          for (const step of fast.body) if (step.op === "struct.set") inlinePairStores.add(step);
          if (mod.functions[owner]!.name === "swap") body.splice(i, 0, ...attempts.increment);
        }
      }
      walkChildren(op, (child) => probe(child, owner));
      // Only the single-key helper participates. A bounded walk can inspect
      // multiple cells, but exactly one empty cell replaces a complete search.
      if (owner === parents) {
        if (op.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!.name === "__ordinary_object_findOwn")
          body.splice(i, 0, ...searched.increment);
        if (op.op === "array.get" && types[op.typeIdx]?.definition.name !== "$AbsentRecordKeys") {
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
      if (mod.functions[owner]!.name === "swap" && isReplacement(op) && !pairFallbacks.has(op)) {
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
        if (owner === replace || inlinePairStores.has(op)) body.splice(i, 0, ...pairWrites.increment);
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

async function run(
  body: string,
  propertyReadProfiling?: PropertyReadProfiling,
  prelude = withWrapper,
  experimentalCompactRecordParentCache?: boolean,
) {
  const source = prelude + body;
  const expected = freshRealmOut(source);
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileAfterRpc(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
      ...runnerOptions(),
      ...(experimentalCompactRecordParentCache !== undefined && { experimentalCompactRecordParentCache }),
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
    setup,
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
    // Only the two calls on the original layout can read both slots directly.
    expect(observed.groupedReads).toBe(4);
    expect(observed.writes).toBeGreaterThanOrEqual(6);
    expect(observed.transitions).toBeGreaterThan(0);
    // All five calls in swap must attempt a paired replacement. Only the first can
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

it("localizes a repeated literal slot read and rechecks the live receiver and key", async () => {
  const { captured } = await run(`
    function readAgain(o) { return o.amount; }
    function computed(o, key) { return o[key]; }
    function Same(n) { this.label = "same"; this.amount = n; this.done = false; }
    function Changed(n) { this.label = "changed"; this.done = true; this.amount = n; }
    function same(n) { return new Same(n); }
    function changed(n) { return new Changed(n); }
    var item = createEntry(7);
    note(read(item)); note(readAgain(item)); note(readAgain(same(19)));
    note(read(changed(25)));
    note(computed(item, "done"));
    note(readAgain({ amount: 37 }));
    Object.defineProperty(item, "amount", { configurable: true, get: function () {
      note(this.label);
      return 43;
    }});
    note(read(item)); note(readAgain(Object.create(item)));
    delete item.amount;
    Object.defineProperty(Entry.prototype, "amount", {
      configurable: true, get: function () { note(this === item); return 53; }
    });
    note(readAgain(item)); delete Entry.prototype.amount;
    item.amount = 61; note(readAgain(item));
  `);
  const slot = captured.functions.findIndex((fn) => fn.name === "__read_compact_slot_1");
  const fused = captured.functions.findIndex((fn) => fn.name === "__get_with_property_read_base");
  expect(slot).toBeGreaterThanOrEqual(0);
  expect(fused).toBeGreaterThanOrEqual(0);
  expect(callsFrom(captured, "__read_compact_slot_1").has(fused)).toBe(true);
  const mod = structuredClone(captured);
  const hits = counter(mod, "compactSlotHits"),
    misses = counter(mod, "compactSlotMisses");
  for (const name of ["read", "readAgain", "computed"]) {
    expect(callsFrom(mod, name).has(slot), name).toBe(false);
    const fn = mod.functions.find((fn) => fn.name === name);
    if (!fn) throw new Error("Missing read caller " + name);
    const localized = name !== "computed";
    expect(fn.locals.filter(({ name }) => name === "inlineRecordOwner")).toHaveLength(localized ? 1 : 0);
    let guards = 0;
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "block" || op.blockType.kind !== "val") return;
      const fast = op.body[0],
        fallback = op.body.at(-1);
      if (
        op.body.length !== 5 ||
        fast?.op !== "block" ||
        fast.body[1]?.op !== "ref.test" ||
        fast.body.at(-1)?.op !== "br" ||
        fallback?.op !== "call" ||
        absoluteFuncIndex(mod, fallback.funcIdx) !== fused
      )
        return;
      expect(fast.body.some((o) => o.op === "struct.get" && o.fieldIdx === OBJECT_FIELD.props)).toBe(false);
      expect(fast.body.some((o) => o.op === "struct.get" && o.fieldIdx === OBJECT_FIELD.flags)).toBe(true);
      guards++;
      fast.body.splice(-1, 0, ...hits.increment);
      op.body.splice(1, 0, ...misses.increment);
    });
    expect(guards, name).toBe(localized ? 1 : 0);
  }
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect((exports.compactSlotHits as WebAssembly.Global).value).toBe(3);
  expect((exports.compactSlotMisses as WebAssembly.Global).value).toBeGreaterThanOrEqual(6);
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
    function mixed(o) { return o.amount; }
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
  // Only mixed has 259 calls. Ordinary data and the materialized record hit;
  // the inline receiver and the final accessor must take the complete read.
  const mixed = profile.sites.findIndex(([calls]) => calls === 259);
  expect(profile.sites[mixed]).toEqual([259, 257]);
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

it("reuses a two-parent absence proof and retires it before inherited mutations", async () => {
  const body = `
    var wide = {};
    ${Array.from({ length: 132 }, (_, i) => `wide.k${i} = ${i};`).join("\n")}
    Entry.prototype.readLayout = function () {
      return this.label + this.amount + this.done + this.a + this.b + this.c + this.d + this.e + this.f + this.g;
    };
    function readMissing(o) { return o.absent; }
    function createWithTail(n) {
      var o = createEntry(n), next = n + 1;
      o.tail = n; o.tail2 = next;
      return o;
    }
    var a = createWithTail(31), b = createWithTail(33), parent = Entry.prototype;
    note(a.tail); note(b.tail);
    function CacheFlags() { this.e = this.d = this.c = this.b = this.a = false; }
    function createCacheFlags() { return new CacheFlags(); }
    note(readMissing(a)); keys(createCacheFlags()); note(readMissing(a));
    keys(createCacheFlags()); note(readMissing(b));
    var flagsParentAlias = CacheFlags.prototype;
    Object.defineProperty(flagsParentAlias, "c", {configurable: true, set: function (n) {
      note(this.a); note(this.b); note(this.d); note(n); this.observed = 59;
    }});
    var changedFlags = createCacheFlags(); note(changedFlags.observed); keys(changedFlags);
    delete flagsParentAlias.c;
    keys(createCacheFlags()); keys(createCacheFlags());

    var rootAlias = Object.prototype;
    Object.defineProperty(rootAlias, "d", {configurable: true, set: function (n) {
      note(this.c); note(this.e); note(n); this.observed = 71;
    }});
    var rootChangedFlags = createCacheFlags(); note(rootChangedFlags.observed); keys(rootChangedFlags);
    delete rootAlias.d;
    keys(createCacheFlags()); keys(createCacheFlags());
    function OtherFlags() { this.u = this.t = this.s = this.r = this.q = false; }
    OtherFlags.prototype = flagsParentAlias;
    function createOtherFlags() { return new OtherFlags(); }
    keys(createOtherFlags()); keys(createCacheFlags()); keys(createOtherFlags());

    Object.defineProperty(parent, "tail", {configurable: true, set: function (n) { note(n); }});
    keys(createWithTail(35));
    delete parent.tail;
    note(a.readLayout()); note(readMissing(a)); note(readMissing(b)); note(readMissing(a));

    Object.defineProperty(parent, "absent", {configurable: true,
      get: function () { note(this.amount); return 41; },
      set: function (n) { note(n); }
    });
    note(readMissing(b)); b.absent = 42; delete parent.absent;
    b = createEntry(3); note(readMissing(b)); note(readMissing(a));

    Object.defineProperty(Object.prototype, "absent", {configurable: true, get: function () { return this.amount; }});
    note(readMissing(b)); delete Object.prototype.absent;
    Entry.prototype = {absent: 51};
    note(readMissing(createEntry(4))); note(readMissing(b));
    Entry.prototype = parent;
    b = createEntry(4); note(readMissing(b)); note(readMissing(a));

    Object.defineProperty(Object.prototype, "amount", {configurable: true, set: function (n) {
      note(this.label); note(n);
    }});
    keys(createEntry(5));
    delete Object.prototype.amount;
    keys(createEntry(6)); keys(createEntry(7));
  `;
  const { captured } = await run(body);
  const optedOut = await run(body, undefined, withWrapper, false);
  expect(
    optedOut.captured.globals.some(({ name }) => name === "recordParentRow" || name === "recordSharedParentRow"),
  ).toBe(false);
  expect(optedOut.captured.functions.some(({ name }) => name === "__materialize_record")).toBe(true);
  const mod = structuredClone(captured);
  const knownRow = mod.globals.findIndex(({ name }) => name === "recordParentRow");
  const sharedRow = mod.globals.findIndex(({ name }) => name === "recordSharedParentRow");
  const keys = indexPhysicalTypes(mod.types).entries.find(({ definition }) => definition.name === "$AbsentRecordKeys");
  const initializer = mod.functions.find(({ name }) =>
    name.endsWith("source-objects:js.object.try-initialize-fresh-three"),
  );
  const shared = mod.functions.find(({ name }) => name.endsWith("source-objects:js.object.try-initialize-fresh"));
  const absent = mod.functions.find(({ name }) => name === "__record_absent_on_parents");
  if (knownRow < 0 || sharedRow < 0 || !keys || !initializer || !shared || !absent)
    throw new Error("Missing independent prototype proofs");
  const keyTables = mod.globals.filter(({ name }) => name === "recordParentAbsentKeys");
  expect(keyTables).toHaveLength(1);
  expect(keyTables[0]?.init[0]).toEqual({ op: "i32.const", value: 256 });
  function rowReferences(body: Instr[]) {
    const rows = new Set<number>();
    walkInstructionDag(body, (op) => {
      if ((op.op === "global.get" || op.op === "global.set") && (op.index === knownRow || op.index === sharedRow))
        rows.add(op.index);
    });
    return [...rows];
  }
  expect(rowReferences(initializer.body)).toEqual([knownRow]);
  expect(rowReferences(shared.body)).toEqual([sharedRow]);
  expect(rowReferences(absent.body)).toEqual([]);
  function observeRows(body: Instr[], row: number, name: string) {
    const { increment } = counter(mod, name);
    const seen = new WeakSet<Instr[]>();
    function scan(ops: Instr[]) {
      if (seen.has(ops)) return;
      seen.add(ops);
      for (let i = ops.length - 1; i >= 0; i--) {
        const op = ops[i]!;
        walkChildren(op, scan);
        if (op.op === "global.get" && op.index === row && ops[i + 1]?.op === "local.set")
          ops.splice(i, 0, ...increment);
      }
    }
    scan(body);
  }
  let negativeHit = false;
  function verifyKeyGuard(body: Instr[]) {
    for (const [i, op] of body.entries()) {
      if (op.op === "array.get" && op.typeIdx === keys!.typeIndex) {
        const hit = body[i + 3];
        negativeHit ||= body[i + 2]?.op === "ref.eq" && hit?.op === "if" && hit.then.at(-1)?.op === "return";
      }
      walkChildren(op, verifyKeyGuard);
    }
  }
  observeRows(initializer.body, knownRow, "cachedRows");
  observeRows(shared.body, sharedRow, "cachedSharedRows");
  verifyKeyGuard(absent.body);
  expect(negativeHit).toBe(true);
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect((exports.cachedRows as WebAssembly.Global).value).toBeGreaterThan(0);
  expect((exports.cachedSharedRows as WebAssembly.Global).value).toBeGreaterThan(0);
}, 180_000);

it("constructs an initialized record on a cached parent hit and runs the live suffix once", async () => {
  const subject = `
    var Reader = function Reader(options) { this.options = options; };
    var Record = function Record(reader, pos, note) {
      this.label = "entry"; this.start = pos; this.end = 0;
      if (reader.options.extra) this.extra = note;
    };
    Reader.prototype.create = function(pos, note) { return new Record(this, pos, note); };
    Reader.prototype.warm = function() {
      return this.options.extra + this.a + this.b + this.c + this.d + this.e + this.f + this.g + this.h + this.i;
    };
    var text = new String("probe"), wide = {};
    ${Array.from({ length: 132 }, (_, i) => `wide.k${i} = ${i};`).join("\n")}
    function inspect(r) { return r.label === "entry" && r.end === 0 ? r.start : -1; }
    function witness() {
      var options = {extra: false}, reader = new Reader(options), calls = 0;
      reader.warm();
      var a = reader.create(11, 12), b = reader.create(13, 14), c = reader.create(15, 16);
      Object.defineProperty(options, "extra", {get: function() { calls++; return true; }});
      var withOption = reader.create(17, 18);
      Object.defineProperty(Record.prototype, "start", {
        configurable: true, set: function(n) { calls += n; }
      });
      var withSetter = reader.create(20, 21);
      delete Record.prototype.start;
      var d = reader.create(23, 24), e = reader.create(25, 26);
      return inspect(text) + inspect(a) + inspect(b) + inspect(c) + inspect(d) + inspect(e)
        + calls * 100 + withOption.extra + withSetter.extra;
    }
  `;
  // A dynamic field read retains the same native property normalizer as the scanner.
  const driver = `
    import {witness} from "./scanner.mjs";
    const slots: any = [];
    export function field(handle: number, key: number): number { return +slots[handle][slots[key]]; }
    export function result(): number { return +witness(); }
  `;
  const expected = runInNewContext('"use strict";\n' + subject + "\nwitness();");
  const spy = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileFixture(subject + "\nexport { witness, Record };", driver);
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(spy.mock.calls.at(-1)?.[0]);
    if (!mod) throw new Error("Missing Wasm emission");
    const suffix = mod.functions.findIndex(({ name }) => name.endsWith("__initialized_record"));
    expect(suffix).toBeGreaterThanOrEqual(0);
    const allocation = mod.functions.find(({ name }) => name.startsWith("__try_construct_record_"))?.body[0];
    const fast =
      allocation?.op === "block" &&
      allocation.body.find(
        (op) =>
          op.op === "block" &&
          op.body.some((call) => call.op === "call" && absoluteFuncIndex(mod, call.funcIdx) === suffix),
      );
    if (!fast || fast.op !== "block") throw new Error("Missing direct constructor path");
    const make = fast.body.findIndex((op) => op.op === "struct.new");
    expect(make).toBeGreaterThanOrEqual(0);
    const check = fast.body
      .slice(0, make)
      .find(
        (op) =>
          op.op === "if" &&
          op.then.some(
            (write) => write.op === "global.set" && mod.globals[write.index]?.name.startsWith("recordConstructorShape"),
          ),
      );
    if (check?.op !== "if") throw new Error("Missing cold constructor layout proof");
    // All three keys and the end marker must still bail out to the old constructor.
    expect(check.then.filter((op) => op.op === "br_if").map((op) => op.depth)).toEqual([1, 1, 1, 1]);
    check.then.unshift(...counter(mod, "constructorKeyChecks").increment);
    fast.body.splice(make, 0, ...counter(mod, "constructedDirectly").increment);
    const initializer = mod.functions.find(({ name }) =>
      name.endsWith("source-objects:js.object.try-initialize-fresh-three"),
    );
    if (!initializer) throw new Error("Missing original initializer");
    initializer.body.unshift(...counter(mod, "initializedNormally").increment);
    const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports.result as () => number)()).toBe(expected);
    const checks = (exports.constructorKeyChecks as WebAssembly.Global).value;
    expect(checks).toBeGreaterThan(0);
    expect(checks).toBeLessThan(4);
    expect((exports.constructedDirectly as WebAssembly.Global).value).toBe(4);
    expect((exports.initializedNormally as WebAssembly.Global).value).toBe(3);
  } finally {
    spy.mockRestore();
  }
}, 60_000);

const arraySetup = `
    var wide = {};
    ${Array.from({ length: 132 }, (_, i) => `wide.k${i} = ${i};`).join("\n")}
    Entry.prototype.readLayout = function () {
      return this.label + this.amount + this.done + this.a + this.b + this.c + this.d + this.e + this.f + this.g;
    };
    note(createEntry(4).readLayout());
`;

it("preserves short arrays across overflow, aliases and reentrant prototype mutation", async () => {
  const { captured } = await run(`
    ${arraySetup}
    var warm = [];
    for (var j = 0; j < 8; ++j) warm.push(j);
    var a = [], alias = a;
    note(a.push(null)); note(a.push(void 0)); note(a.push(a)); note(a.push(4));
    // No read may force a dictionary before this append crosses the inline boundary.
    note(alias.push(5)); note(a[3]); note(a[4]); note(a.length);
    keys(alias); note(alias[2] === alias); note(alias[0] === null); note(alias.hasOwnProperty("1"));

    var short = [];
    short.push(11); short.push(22);
    var length = Object.getOwnPropertyDescriptor(short, "length");
    note(length.value); note(length.writable); note(length.enumerable); note(length.configurable);
    short.length = 1; note(short.hasOwnProperty("1")); note(short.push(99)); note(short[1]);

    var b = [], calls = 0;
    b.push(3);
    Object.defineProperty(Array.prototype, "1", {
      configurable: true, set: function(x) { calls++; this[0] = x; }
    });
    var result = b.push(37);
    delete Array.prototype["1"];
    note(calls); note(b[0]); note(result); note(b.hasOwnProperty("1")); note(b.length);

    var c = [], original = Array.prototype.push;
    c.push(7);
    Object.defineProperty(Array.prototype, "push", {
      configurable: true, get: function() { calls++; this[0] = 9; return original; }
    });
    var size = c.push(8);
    Object.defineProperty(Array.prototype, "push", {configurable: true, writable: true, value: original});
    note(size); note(c[0]); note(c[1]); note(calls);

    var d = [];
    d.push(21);
    Object.defineProperty(d, "length", {writable: false});
    try { d.push(1); } catch (e) { note(e instanceof TypeError); }
    note(d.length); note(d[0]);
  `);
  const mod = structuredClone(captured);
  const materialize = mod.functions.find((f) => f.name === "__materialize_packed");
  const push = mod.functions.find((f) => f.name.endsWith("source-objects:js.object.try-array-push-one"));
  const fast = push?.body[0];
  if (!materialize || fast?.op !== "block") throw new Error("Missing packed array implementation");
  const ret = fast.body.findIndex((op) => op.op === "return");
  expect(ret).toBeGreaterThan(0);
  fast.body.splice(ret, 0, ...counter(mod, "packedHits").increment);
  materialize.body.unshift(...counter(mod, "expansions").increment);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  expect((exports.packedHits as WebAssembly.Global).value).toBeGreaterThanOrEqual(6);
  expect((exports.expansions as WebAssembly.Global).value).toBeGreaterThanOrEqual(5);
}, 180_000);

it("keeps a dense stack through repeated appends and pops and resumes at the first observable operation", async () => {
  const { captured } = await run(`
    ${arraySetup}
    var warm=[];for(var j=0;j<8;++j) warm.push(j);
    function Cursor() {this.group=[1];}
    Cursor.prototype.peek = function(){return this.group[this.group.length - 1];};
    var cursor=new Cursor();note(cursor.peek());cursor.group.push(41);note(cursor.peek());note(cursor.group.pop());note(cursor.peek());
    cursor.group.push(null); note(cursor.peek() === null);
    var reads = 0, other = new Cursor();
    Object.defineProperty(other, "group", {get: function() { reads++; return reads === 1 ? [12, 14] : [21]; }});
    note(other.peek()); note(reads);
    var a=[42], alias=a;note(a.push(3));note(a.pop());note(a.pop());note(a.length);note(a.push(void 0));note(a.push(null));note(a.pop());note(a.pop());
    note(a.length);note(alias.hasOwnProperty("0"));
    var gap=new Array(1);note(gap.length);note(gap.hasOwnProperty("0"));note(gap.push("x"));note(gap[1]);note(gap.length);
    var big=[0];for(var k=1;k<18;k++)note(big.push(k));note(big[0]);note(big[15]);note(big[16]);note(big[17]);note(big.length);
    var c=[5];c.push(6);c.push(c);note(c.pop()===c);keys(c);note(c[1]);note(c.length);
    var d=[1], hits=0;Object.defineProperty(Array.prototype,"1",{configurable:true,set:function(x){hits++;this[0]=x;}});
    note(d.push(8)); delete Array.prototype["1"];note(hits);note(d[0]);note(d.length);note(d.hasOwnProperty("1"));
    var f=[1];f.push(2);Object.defineProperty(f,"1",{get:function(){hits++;return 13;},configurable:true});
    note(f.pop());note(hits);note(f.length);
    var frozen=[1];frozen.push(2);Object.defineProperty(frozen,"length",{writable:false});
    try { frozen.push(9); } catch(e) {note(e instanceof TypeError);}
    note(frozen.length);note(frozen[1]);
    var replaced=[1],original=Array.prototype.pop;
    Object.defineProperty(Array.prototype,"pop",{configurable:true,get:function(){hits++;this[0]=99;return original;}});
    var popped=replaced.pop();
    Object.defineProperty(Array.prototype,"pop",{configurable:true,writable:true,value:original});
    note(popped);note(hits);note(replaced.length);
  `);
  const mod = structuredClone(captured);
  const vector = indexPhysicalTypes(mod.types).entries.find(({ definition }) => definition.name === "$ArrayElements");
  if (!vector) throw Error("missing array vector");
  const sites = [
    ["try-array-push-one", "array.set"],
    ["try-array-pop", "array.set"],
    ["array-define", "array.new_default"],
    ["try-array-tail-read", "array.get"],
  ] as const;
  for (const [name, op] of sites) {
    const targets = mod.functions.filter((f) => f.name.endsWith(name) || f.name.endsWith(name + "__views"));
    expect(targets.length, name).toBeGreaterThan(0);
    const witness = counter(mod, name);
    function inject(xs: Instr[]) {
      for (let j = xs.length - 1; j >= 0; --j) {
        const item = xs[j]!;
        if (item.op === op && item.typeIdx === vector!.typeIndex) xs.splice(j, 0, ...witness.increment);
        else walkChildren(item, inject);
      }
    }
    for (const target of targets) inject(target.body);
  }
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  for (const [name] of sites)
    expect((exports[name] as WebAssembly.Global).value, name).toBeGreaterThanOrEqual(
      name === "try-array-tail-read" ? 3 : 1,
    );
}, 180_000);

it("shares only a contiguous missing index range for the live Array.push prototype pair", async () => {
  const body = `
    ${arraySetup}
    var gap = new Array(6);
    note(gap.push(50));
    var a = [], b = [];
    note(a.push(1)); note(a.push(2)); note(a.push(3));
    note(b.push(4)); note(b.push(5));
    var root = Object.prototype, arrayParent = Array.prototype, seen = 0;
    Object.defineProperty(arrayParent, "1", {
      configurable: true, set: function(n) { seen += n; }
    });
    var c = new Array(1);
    note(c.push(11)); note(c.hasOwnProperty("1")); note(seen);
    delete arrayParent["1"];
    Object.defineProperty(root, "2", { configurable: true, value: 17, writable: false });
    try { new Array(2).push(13); } catch (e) { note(e instanceof TypeError); }
    delete root["2"];
    Object.defineProperty(arrayParent, "2", { configurable: true, value: 19, writable: false });
    try { new Array(2).push(23); } catch (e) { note(e instanceof TypeError); }
    delete arrayParent["2"];
    Object.defineProperty(root, "0", {
      configurable: true, set: function(n) { seen += n; }
    });
    note([].push(29)); note(seen);
    delete root["0"];
    note([].push(31)); note([].push(37));
    var alternate = Object.create({ set 0(n) { seen += n; } });
    alternate.length = 0;
    note(Array.prototype.push.call(alternate, 41)); note(seen);
  `;
  const { captured } = await run(body);
  const mod = structuredClone(captured);
  const frontier = mod.globals.findIndex(({ name }) => name === "arrayPushAbsentEnd");
  expect(frontier).toBeGreaterThanOrEqual(0);
  const push = mod.functions.find(({ name }) => name.endsWith("source-objects:js.object.try-array-push-one"));
  const packed = push?.body[0];
  const proof = push?.body[1];
  if (packed?.op !== "block") throw new Error("Missing packed guard");
  if (proof?.op !== "block") throw new Error("Missing guarded ArrayPush");
  const probe = counter(mod, "pushProbes").increment;
  const hit = counter(mod, "pushProofHits").increment;
  // Both representations can probe the prototype chain before a successful push.
  for (const path of [packed, proof]) {
    const guard = path.body.findIndex((op) => op.op === "global.get" && op.index === frontier);
    const branch = path.body[guard + 2];
    if (guard < 0 || branch?.op !== "if" || branch.else?.length) throw new Error("Missing index-range guard");
    branch.then.unshift(...probe);
    branch.else = [...hit];
  }
  function runCounted() {
    const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    return [(exports.pushProofHits as WebAssembly.Global).value, (exports.pushProbes as WebAssembly.Global).value];
  }
  // The inherited setter at index zero causes both guards to probe before
  // the general operation invokes the setter once.
  expect(runCounted()).toEqual([3, 10]);

  // Change the real Array.prototype link in the witness while leaving the
  // warmed frontier intact. The original live link guard must still miss.
  const link = proof.body.findIndex(
    (op, i) =>
      op.op === "global.get" &&
      proof.body[i + 1]?.op === "ref.cast" &&
      proof.body[i + 2]?.op === "local.tee" &&
      proof.body[i + 3]?.op === "ref.eq",
  );
  const parent = proof.body[link];
  const cast = proof.body[link + 1];
  if (parent?.op !== "global.get" || cast?.op !== "ref.cast") throw new Error("Missing Array.prototype link");
  push!.body.unshift(
    { op: "local.get", index: 1 },
    { op: "ref.test", typeIdx: SMALL_INTEGER },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 1 },
        { op: "ref.cast", typeIdx: SMALL_INTEGER },
        { op: "i31.get_s" },
        { op: "i32.const", value: 37 },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            parent,
            cast,
            { op: "ref.null", typeIdx: cast.typeIdx },
            {
              op: "struct.set",
              typeIdx: cast.typeIdx,
              fieldIdx: OBJECT_FIELD.proto,
            },
          ],
        },
      ],
    },
  );
  expect(runCounted()).toEqual([2, 10]);
}, 180_000);

it("uses the guarded compact append for a single literal write and resumes the original setter on misses", async () => {
  const { captured } = await run(`
    function receiver(mode) {
      if (mode === 1) return { marker: -9 };
      var item = createEntry(7);
      if (mode === 2) {
        Object.defineProperty(item, "marker", {
          get: function() { note("own getter"); return this.amount; },
          set: function(n) { note("own setter"); this.amount = n; },
        });
      }
      if (mode === 3) Object.preventExtensions(item);
      return item;
    }
    function writeOne(mode, value) {
      var item = receiver(mode);
      if (value > 0) item.marker = value;
      else item.marker = value;
      return item;
    }
    note(writeOne(0, 17).marker); // Bind an edge for the exact parent shape.
    note(writeOne(0, -23).marker);
    note(writeOne(1, 41).marker);
    note(writeOne(2, 43).marker);
    try { writeOne(3, 73); } catch (e) { note(e.name); }
    Object.defineProperty(Entry.prototype, "marker", {
      configurable: true,
      set: function(n) { note("parent setter"); note(this.amount); this.amount = n; },
      get: function() { note("parent getter"); return this.amount + 1; },
    });
    note(writeOne(0, 47).marker);
    delete Entry.prototype.marker;
    var after = writeOne(0, 53);
    note(after.marker); keys(after);
  `);
  const mod = structuredClone(captured);
  const append = mod.functions.findIndex(({ name }) => name === "__append_compact_record_3");
  expect(append).toBeGreaterThanOrEqual(0);
  expect(callsFrom(mod, "writeOne").has(append)).toBe(true);
  const prefix = mod.functions[append]?.body[0];
  if (prefix?.op !== "block") throw new Error("Missing guarded append");
  const hits = counter(mod, "singleHits");
  expect(prefix.body.at(-1)?.op).toBe("return");
  prefix.body.splice(-1, 0, ...hits.increment);
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect((exports.singleHits as WebAssembly.Global).value).toBe(2);
}, 180_000);

it("replaces an initialized compact field across calls and rechecks the live record on each store", async () => {
  const { captured } = await run(`
    function Flags() { this.e = this.d = this.c = this.b = this.a = false; }
    function createFlags() { return new Flags(); }
    function writeFlag(o, value) { o.d = value; }
    var item = createFlags(), alias = item;
    writeFlag(item, true); note(alias.d);
    writeFlag(alias, null); note(item.d === null);
    delete alias.d;
    Object.defineProperty(Flags.prototype, "d", {
      configurable: true,
      set: function(v) { note(this === item); this.a = v; }
    });
    writeFlag(alias, 17); note(item.a); note(Object.hasOwn(item, "d"));
    delete Flags.prototype.d;
    writeFlag(alias, 18); note(item.d);
    writeFlag(item, 19); note(alias.d);

    var other = createFlags();
    Object.defineProperty(other, "d", {
      configurable: true,
      get: function() { note("own getter"); return this.a; },
      set: function(v) { note("own setter"); this.a = v; }
    });
    writeFlag(other, 23); note(other.d);
    Object.defineProperty(other, "d", { value: 31, writable: false });
    try { writeFlag(other, 37); } catch (e) { note(e.name); }
    note(other.d);
    var short = createEntry(7);
    writeFlag(short, 41); note(short.d);
  `);
  const mod = structuredClone(captured);
  const stores = [...callsFrom(mod, "writeFlag")].filter((i) =>
    mod.functions[i]?.name.startsWith("__replace_compact_slot_"),
  );
  expect(stores).toHaveLength(1);
  const store = mod.functions[stores[0]!]!;
  const setter = mod.functions.findIndex((fn) => fn.name.endsWith("source-objects:js.object.set"));
  expect(setter).toBeGreaterThanOrEqual(0);
  expect(callsFrom(mod, store.name).has(setter)).toBe(true);
  const prefix = store.body[0];
  if (prefix?.op !== "block") throw new Error("Missing guarded compact store");
  expect(prefix.body.some((o) => o.op === "struct.get" && o.fieldIdx === OBJECT_FIELD.props)).toBe(false);
  expect(prefix.body.some((o) => o.op === "struct.get" && o.fieldIdx === OBJECT_FIELD.flags)).toBe(true);
  const hits = counter(mod, "compactStoreHits");
  const misses = counter(mod, "compactStoreMisses");
  expect(prefix.body.at(-1)?.op).toBe("return");
  prefix.body.splice(-1, 0, ...hits.increment);
  store.body.splice(1, 0, ...misses.increment);
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect((exports.compactStoreHits as WebAssembly.Global).value).toBe(2);
  expect((exports.compactStoreMisses as WebAssembly.Global).value).toBe(6);
}, 180_000);

it("uses the selected constructor's empty-layout ordinals for guarded receiver appends", async () => {
  const { captured } = await run(`
    function Staged(n) {
      this.phase = n; note(1);
      this.left = n + 1; note(2);
      this.right = n + 2; note(3);
      this.extra = n + 3; note(4);
    }
    function createStaged(n) { return new Staged(n); }
    var first = createStaged(7), next = createStaged(13);
    note(first.phase); note(first.extra);
    note(next.phase); note(next.extra); keys(next);
  `);
  const mod = structuredClone(captured);
  const helpers = Array.from({ length: 4 }, (_, ordinal) =>
    mod.functions.findIndex((fn) => fn.name === "__append_compact_record_" + ordinal),
  );
  expect(helpers.every((index) => index >= 0)).toBe(true);
  expect(mod.functions.some((fn) => helpers.every((helper) => callsFrom(mod, fn.name).has(helper)))).toBe(true);
  const hitCounters = helpers.map((index, ordinal) => {
    const name = "constructorAppendHit" + ordinal;
    const hits = counter(mod, name);
    const prefix = mod.functions[index]?.body[0];
    if (prefix?.op !== "block") throw new Error("Missing guarded constructor append");
    expect(prefix.body.at(-1)?.op).toBe("return");
    prefix.body.splice(-1, 0, ...hits.increment);
    return name;
  });
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect(hitCounters.map((name) => (exports[name] as WebAssembly.Global).value)).toEqual([1, 1, 1, 1]);
}, 180_000);

it("directly allocates shared field values in a nested no-argument construction", async () => {
  const subject = `
    var Reader = function Reader() {};
    var Record = function Record() { this.a = this.b = this.c = this.d = this.e = -1; };
    var Distinct = function Distinct(value) { this.label = "entry"; this.start = value; this.end = 0; };
    function makeDistinct(value) { return new Distinct(value); }
    Reader.prototype.make = function(make) {
      var result = make ? new Record() : null;
      if (make) this.last = result;
      return result;
    };
    Reader.prototype.warm = function() {
      return this.a + this.b + this.c + this.d + this.e + this.f + this.g + this.h + this.i;
    };
    var text = new String("probe"), wide = {};
    ${Array.from({ length: 132 }, (_, i) => `wide.k${i} = ${i};`).join("\n")}
    function inspect(record) {
      return (record.a || 0) + (record.b || 0) + (record.c || 0) + (record.d || 0) + (record.e || 0);
    }
    function witness() {
      var reader = new Reader(), calls = 0, order = 0;
      reader.warm();
      var a = reader.make(true), b = reader.make(true);
      var prior = Record.prototype;
      Object.defineProperty(prior, "c", {
        configurable: true, set: function(n) { calls++; order = Object.keys(this).length * 10 - n; }
      });
      var setter = reader.make(true);
      delete prior.c;
      var c = reader.make(true), d = reader.make(true);
      Record.prototype = 3;
      var primitive = reader.make(true);
      return makeDistinct(7).start + inspect(text) + inspect(a) + inspect(b) + inspect(c) + inspect(d) + inspect(setter) + inspect(primitive)
        + calls * 100 + order + (reader.make(false) === null && reader.last === primitive ? 1000 : 0);
    }
  `;
  const driver = `
    import {witness} from "./scanner.mjs";
    const slots: any = [];
    export function field(handle: number, key: number): number { return +slots[handle][slots[key]]; }
    export function result(): number { return +witness(); }
  `;
  const expected = runInNewContext('"use strict";\n' + subject + "\nwitness();");
  const spy = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileFixture(subject + "\nexport { witness, Record };", driver);
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(spy.mock.calls.at(-1)?.[0]);
    if (!mod) throw new Error("Missing Wasm emission");
    const sharedRow = mod.globals.findIndex(({ name }) => name === "recordSharedParentRow");
    expect(sharedRow).toBeGreaterThanOrEqual(0);
    const allocation = mod.functions.find(
      ({ name }) => name.startsWith("__try_construct_record_") && name.endsWith("_0"),
    )?.body[0];
    const fast =
      allocation?.op === "block" &&
      allocation.body.find(
        (op) => op.op === "block" && op.body.some((child) => child.op === "global.get" && child.index === sharedRow),
      );
    if (!fast || fast.op !== "block") throw new Error("Missing direct shared constructor path");
    const make = fast.body.findIndex((op) => op.op === "struct.new");
    expect(make).toBeGreaterThanOrEqual(0);
    fast.body.splice(make, 0, ...counter(mod, "sharedConstructorHits").increment);
    const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports.result as () => number)()).toBe(expected);
    expect((exports.sharedConstructorHits as WebAssembly.Global).value).toBe(2);
  } finally {
    spy.mockRestore();
  }
}, 60_000);

it("reuses a compact append proof only in the live parent generation", async () => {
  const { captured } = await run(`
    var wide = {};
    ${Array.from({ length: 132 }, (_, i) => `wide.k${i} = ${i};`).join("\n")}
    Entry.prototype.readLayout = function () {
      return this.label + this.amount + this.done + this.a + this.b + this.c + this.d + this.e + this.f + this.g;
    };
    function OtherEntry(n) { this.label = "new"; this.amount = n; this.done = false; }
    function createOtherEntry(n) { return new OtherEntry(n); }
    function receiver(other, n) { return other ? createOtherEntry(n) : createEntry(n); }
    function append(other, n) {
      var item = receiver(other, n);
      item.tail = n;
      return item;
    }
    var warm = append(false, 10), alias = warm;
    note(warm.tail); note(append(false, 11).tail); note(append(false, 12).tail); note(warm.readLayout());
    Object.defineProperty(OtherEntry.prototype, "tail", {configurable: true, set: function(n) {
      note("other"); note(n); note(this.amount);
    }});
    keys(append(true, 13));
    delete OtherEntry.prototype.tail;
    note(append(false, 14).tail); note(append(false, 15).tail);
    var root = Object.prototype;
    Object.defineProperty(root, "tail", {configurable: true, set: function(n) {
      note("root"); note(n); note(this.amount); this.seen = n;
    }});
    var inherited = append(false, 16); note(inherited.seen); keys(inherited);
    delete root.tail;
    note(append(false, 17).tail); note(append(false, 18).tail); note(alias === warm); keys(alias);
  `);
  function hits(initial: number) {
    const mod = structuredClone(captured);
    const generation = mod.globals.findIndex(({ name }) => name === "recordParentGeneration");
    expect(generation).toBeGreaterThanOrEqual(0);
    mod.globals[generation]!.init = [{ op: "i32.const", value: initial }];
    mod.exports.push({ name: "appendGeneration", desc: { kind: "global", index: generation } });
    const absent = mod.functions.findIndex(({ name }) => name === "__record_absent_on_parents");
    const append = mod.functions.find(({ name }) => name === "__append_compact_record_3");
    const guard = append?.body[0];
    if (guard?.op !== "block") throw new Error("Missing compact append guard");
    const cold = guard.body.findIndex(
      (op) =>
        op.op === "if" &&
        op.then.some((child) => child.op === "call" && absoluteFuncIndex(mod, child.funcIdx) === absent),
    );
    const branch = guard.body[cold];
    if (branch?.op !== "if" || branch.else?.length) throw new Error("Missing append witness branch");
    guard.body[cold] = { ...branch, else: counter(mod, "appendWitnessHits").increment };
    const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    return {
      fast: (exports.appendWitnessHits as WebAssembly.Global).value,
      generation: (exports.appendGeneration as WebAssembly.Global).value,
    };
  }
  expect(hits(1).fast).toBeGreaterThan(0);
  // The first retirement advances -1 to the invalid sentinel. No stamp
  // from before retirement or an uninitialized shape can authorize a write.
  expect(hits(-1)).toEqual({ fast: 0, generation: 0 });
}, 180_000);

it("reads live Array methods before arguments and falls back once on unsafe descriptors", async () => {
  const { captured } = await run(`
    function add(a, n) { return a.push(n); }
    function remove(a) { return a.pop(); }
    var a = new Array(2), parent = Array.prototype, original = parent.push, prior = parent.pop;
    for (var k = 0; k < 5; k++) { note(add(a, k)); note(remove(a)); }
    note(remove(a));
    function replacement(v) { return this.length + v + 10; }
    function change() { parent.push = replacement; return 13; }
    note(a.push(change())); note(a[1]); note(add(a, 2));
    parent.push = original;
    a.push = replacement; note(add(a, 3)); delete a.push;
    Object.defineProperty(a, "push", { configurable:true, get:function() {
      note("own"); return replacement;
    }});
    note(add(a, 5)); delete a.push;
    Object.defineProperty(parent, "pop", { configurable:true, get:function() {
      note("parent"); return prior;
    }});
    note(remove(a)); delete parent.pop;
    note(typeof a.pop);
    Object.defineProperty(parent, "pop", { configurable:true, writable:true, value:prior });
    note(add(a, 8)); note(remove(a));
    Object.freeze(a);
    note(a.push === original); note(a.pop === prior);
    note(add({ length: 7, push: replacement }, 11));
  `);
  const mod = structuredClone(captured);
  const read = mod.functions.find(({ name }) => name === "__read_array_method");
  const block = read?.body[0];
  if (!read || block?.op !== "block" || block.body.at(-1)?.op !== "return") throw Error("missing array method read");
  block.body.splice(-1, 0, ...counter(mod, "arrayMethodHits").increment);
  read.body.splice(1, 0, ...counter(mod, "arrayMethodMisses").increment);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  expect((exports.arrayMethodHits as WebAssembly.Global).value).toBeGreaterThan(0);
  expect((exports.arrayMethodMisses as WebAssembly.Global).value).toBeGreaterThan(0);
}, 60_000);

const growingArrays = `
  ${arraySetup}
  function filled(n) {
    var a = [];
    for (var i = 0; i < n; ++i) a.push(i * 3);
    if (a.length !== n) throw 72;
    return a;
  }
`;

// A correct Node result alone also admits a run that always materializes.
// Count fallthroughs of the packed guard, including helpers with several returns.
function packedGuardCounts(captured: WasmModule, ...names: string[]) {
  const mod = structuredClone(captured);
  const packed = indexPhysicalTypes(mod.types).entries.find((t) => t.definition.name === "$PackedArray");
  if (!packed) throw new Error("Missing packed array type");
  for (const name of names) {
    const fn = mod.functions.find((f) => f.name.endsWith(name));
    const guard = fn?.body.find(
      (op) =>
        op.op === "block" && op.body.some((child) => child.op === "ref.test" && child.typeIdx === packed.typeIndex),
    );
    if (!fn || guard?.op !== "block") throw new Error("Missing packed guard for " + name);
    guard.body.unshift(...counter(mod, name + "Attempts").increment);
    fn.body.splice(fn.body.indexOf(guard) + 1, 0, ...counter(mod, name + "Misses").increment);
  }
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  return names.map((name) => {
    const attempts = (exports[name + "Attempts"] as WebAssembly.Global).value as number;
    const misses = (exports[name + "Misses"] as WebAssembly.Global).value as number;
    return { name, hits: attempts - misses, misses };
  });
}

it("keeps all elements through packed vector growth, prototype changes and table conversion", async () => {
  const limit = CACHED_INDEX_KEY_LIMIT;
  const sizes = [4, 5, 8, 9, 16, 17, 31, 32, 63, 64, 65, 128, 257, limit - 1, limit, limit + 1];
  const { captured } = await run(`
    ${growingArrays}
    function check(n) {
      var a = filled(n), sum = 0;
      note(a.length);
      for (var i = 0; i < n; ++i) sum = sum + +a[i];
      note(sum);
      var names = Object.keys(a);
      note(names.length);
      for (var j = 0; j < n; ++j) {
        if (names[j] !== "" + j || a[j] !== j * 3) throw 71;
      }
      note(a.pop()); note(a.push(99)); note(a[n - 1]);
    }
    ${sizes.map((n) => `check(${n});`).join("\n")}
    var a = filled(8), alias = a, seen = 0;
    Object.defineProperty(Array.prototype, "8", {
      configurable: true, set: function(x) { ++seen; note(this === a); this[3] = x; }
    });
    var len = alias.push(77);
    delete Array.prototype["8"];
    note(seen); note(a[3]); note(len); note(a.length); note(a.hasOwnProperty("8"));
    var b = filled(17); b.push(b); b.push(null); b.push(void 0);
    note(b[17] === b); note(b[18] === null); note(b.hasOwnProperty("19"));
    delete b[8]; b[8] = 42; note(b[8]); note(b[9]); keys(b);
    b.length = 4; note(b[4]); note(b[3]); note(b.length);
    var c = filled(32); Object.defineProperty(c, "length", {writable: false});
    try { c.push(4); } catch (e) { note(e instanceof TypeError); }
    note(c.length); note(c[31]);
  `);
  // Only the overflow, the post-enumeration pushes, the setter and the
  // nonwritable length miss. The last three arrays fill 8, 20 and 32 slots.
  const appendCount = sizes.reduce((sum, size) => sum + Math.min(size, limit), 0);
  const [push, get] = packedGuardCounts(captured, "js.object.try-array-push-one", "source-objects:js.object.get");
  expect(push).toMatchObject({ hits: appendCount + 8 + 20 + 32, misses: sizes.length + 3 });
  expect(get!.hits).toBeGreaterThanOrEqual(sizes.length - 1);
}, 180_000);

it("distinguishes exact packed indices from holes, fractional and out-of-range keys", async () => {
  const { captured } = await run(`
    ${growingArrays}
    function pick(a, start, count) {
      for (var i = +start; count > 0; i--) {
        note(a[i]);
        count--;
      }
    }
    pick(filled(4), 3, 4); pick(filled(9), 8, 9); pick([71], -0, 1);
    pick(filled(6), -0, 1); pick(filled(6), -1, 1); pick(filled(6), 0.5, 1);
    pick(filled(6), NaN, 1); pick(filled(6), Infinity, 1);
    pick(filled(6), 4294967296, 1); pick(filled(6), 6, 1);
    var sparse = filled(9), gap = new Array(1), seen = 0;
    delete sparse[7];
    Object.defineProperty(Array.prototype, "7", {
      configurable: true, get: function() { ++seen; note(this === sparse); return 99; }
    });
    pick(sparse, 8, 3); delete Array.prototype["7"]; note(seen);
    pick(gap, 0, 1); note(gap.length); note(gap.hasOwnProperty("0"));
  `);
  // Four inline, nine spilled and two negative-zero reads succeed. The six
  // other numeric keys, three sparse reads and the initial hole fall through.
  expect(packedGuardCounts(captured, "js.object.try-array-index-read")).toMatchObject([{ hits: 15, misses: 10 }]);
}, 180_000);

it("reads live push and pop methods on grown arrays before evaluating arguments", async () => {
  const { captured } = await run(`
    ${growingArrays}
    function add(a, n) { return a.push(n); }
    function remove(a) { return a.pop(); }
    function replacement(v) { note(this === a); return this.length + v + 10; }
    var a = filled(9), alias = a, parent = Array.prototype, push = parent.push, pop = parent.pop;
    function change() { parent.push = replacement; return 13; }
    note(a.push(change())); note(a[9]); note(add(alias, 2));
    parent.push = push;
    var seen = 0;
    Object.defineProperty(parent, "pop", { configurable: true, get: function() {
      ++seen; note(this === a); this[9] = 71; return pop;
    }});
    note(remove(alias)); note(seen); note(a.length);
    Object.defineProperty(parent, "pop", { configurable: true, writable: true, value: pop });
    var b = filled(9);
    b.push = replacement; note(add(b, 3)); delete b.push;
    Object.defineProperty(b, "pop", { configurable: true, get: function() {
      ++seen; note(this === b); throw 83;
    }});
    try { remove(b); } catch (e) { note(e); }
    delete b.pop; note(remove(b)); note(b.length); note(seen);
    var c = filled(8);
    Object.defineProperty(parent, "push", { configurable: true, get: function() {
      ++seen; note(this === c); return push;
    }});
    note(add(c, 17)); note(c[8]); note(seen);
    Object.defineProperty(parent, "push", { configurable: true, writable: true, value: push });
    var d = filled(8);
    delete parent.pop; note(typeof d.pop);
    Object.defineProperty(parent, "pop", { configurable: true, writable: true, value: pop });
    note(remove(d));

    // A local array reaches the plain Get signature used for known objects.
    function direct() {
      var item = [];
      for (var k = 0; k < 9; ++k) item.push(k);
      var same = item;
      Object.defineProperty(parent, "pop", { configurable: true, get: function() {
        ++seen; note(this === same); this[8] = 87; return pop;
      }});
      note(item.pop()); note(seen);
      Object.defineProperty(parent, "pop", { configurable: true, writable: true, value: pop });
      item.push = replacement;
      note(item.push(7)); note(item.length);
    }
    direct();
  `);
  for (const { name, hits, misses } of packedGuardCounts(captured, "__packed_method_get", "__read_array_method")) {
    expect(hits, name).toBeGreaterThan(0);
    expect(misses, name).toBeGreaterThanOrEqual(2);
  }
}, 180_000);
