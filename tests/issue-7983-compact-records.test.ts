// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { deferArrayTable } from "../src/backend/wasmgc/program/array-reads.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { newArray } from "../src/runtime/wasmgc/values/dense-array-bodies.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { RECORD_WIDTH } from "../src/backend/wasmgc/program/compact-record-storage.js";
import {
  collectPropertyReadProfile,
  hotOwnDataSites,
  type PropertyReadProfiling,
} from "../src/backend/wasmgc/program/property-read-profile.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { OBJECT_FIELD, OBJECT_FIELD_COUNT } from "../src/runtime/wasmgc/values/object-layouts.js";
import { HASHED_STRING_HASH_FIELD } from "../src/runtime/wasmgc/values/string-layouts.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { runWasiModule } from "./helpers/wasi-command.js";
import { importCount } from "../src/wasm/physical/validate-module.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const wideFields = (object: string) =>
  Array.from({ length: RECORD_WIDTH }, (_, i) => `${object}.wide${i} = ${i};`).join(" ");
const setup = `
  "use strict";
  ${ORDINARY_INSTANCES}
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

// Only a program that names many properties gets the layout of receivers and the passes that build on it. The others
// keep a cache per site instead.
const withLayout = `
  var wide = {};
  ${Array.from({ length: 132 }, (_, i) => `wide.k${i} = ${i};`).join("\n")}
  Entry.prototype.readLayout = function () {
    return this.label + this.amount + this.done + this.a + this.b + this.c + this.d + this.e + this.f + this.g;
  };
  // Keep the receiver reads reachable without allocating another Entry.
  Entry.prototype.readLayout();
`;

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
function directCalls(mod: WasmModule, body: Instr[]) {
  const calls: number[] = [];
  walkInstructionDag(body, (op) => {
    // (#8731) A call in return position is a tail call.
    if (op.op === "call" || op.op === "return_call") calls.push(absoluteFuncIndex(mod, op.funcIdx));
  });
  return calls;
}

function callsFrom(mod: WasmModule, name: string) {
  const fn = mod.functions.find((fn) => fn.name === name);
  if (!fn) throw new Error("Missing source wrapper " + name);
  return new Set(directCalls(mod, fn.body));
}

function ordinaryFactory(mod: WasmModule) {
  const index = mod.functions.findIndex((fn) => fn.name?.endsWith("source-objects:js.object.create-with-prototype"));
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

function checkHashReads(mod: WasmModule, receiverLayouts: boolean) {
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
  expect(appends > 0).toBe(receiverLayouts);
}

/** With receiver layouts a known constructor allocates its record itself, without them it calls the factory. */
function checkAllocationSites(mod: WasmModule, receiverLayouts: boolean) {
  const ordinary = ordinaryFactory(mod);
  const factory = mod.functions.findIndex((fn) => fn.name === "__create_compact_record");
  const compact = indexPhysicalTypes(mod.types).entries.find(({ definition }) => definition.name === "$CompactRecord");
  expect(factory).toBeGreaterThanOrEqual(0);
  if (!compact) throw new Error("Missing compact record type");
  for (const [name, selected] of [
    ["createEntry", true],
    ["createFlags", true],
    ["createReordered", true],
    // The two Object.create sites share one entry. Verify both edges and
    // forbid a compact allocation in either the wrapper or that entry.
    ["inherit", false],
    ["__call:1:create", false],
    ["createOther", false],
    // `make` constructs a value: the shared function allocates for it (#8585). Only beside site caches it allocates a
    // record for any constructor (#8857).
    ["__construct:1", !receiverLayouts],
  ] as const) {
    const calls = callsFrom(mod, name);
    const fn = mod.functions.find((fn) => fn.name === name);
    if (!fn) throw new Error("Missing allocation caller " + name);
    let allocations = 0;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "struct.new" && op.typeIdx === compact.typeIndex) allocations++;
    });
    expect(allocations, name).toBe(selected && receiverLayouts ? 1 : 0);
    expect(calls.has(factory), name).toBe(selected && !receiverLayouts);
    // `inherit` leaves the allocation to the shared call of `Object.create` (#9600).
    expect(calls.has(ordinary), name).toBe(!selected && name !== "inherit");
    if (name === "inherit")
      expect(calls.has(mod.functions.findIndex((f) => f.name === "__call:1:create")), name).toBe(true);
  }
  const shared = mod.functions.findIndex((fn) => fn.name === "__construct:1");
  // Both make calls are inlined. The shared constructor must still run once per call.
  const calls = mod.functions
    .filter((fn) => fn.name.startsWith("__module_init"))
    .flatMap((fn) => directCalls(mod, fn.body));
  expect(calls.filter((target) => target === shared)).toHaveLength(2);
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

/** Runs the program of `mod`, whose exports answer what its counters hold afterwards. */
function runInstrumented(mod: WasmModule) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  return { exports, count: (name: string): number => (exports[name] as WebAssembly.Global).value };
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
  const { count } = runInstrumented(mod);
  return {
    reads: count("reads"),
    groupedReads: count("groupedReads"),
    writes: count("writes"),
    attempts: count("attempts"),
    triples: count("triples"),
    groups: count("groups"),
    pairWrites: count("pairWrites"),
    avoided: count("avoided"),
    searched: count("searched"),
    transitions: count("transitions"),
    tails: count("tails"),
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
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing Wasm emission");
    return { captured, instance, digest: createHash("sha256").update(result.binary).digest("hex") };
  } finally {
    emission.mockRestore();
  }
}

// A command consumes the exception tag privately. A user entry point
// keeps the conservative boundary even for a scalar signature.
it.each(["wasmgc", "linear"] as const)("retires command records only with private readers on %s", async (backend) => {
  for (const exposed of [false, true]) {
    const source =
      withWrapper +
      withLayout +
      `
      ${exposed ? "export function scalar() { return 7; }" : ""}
      var item = createEntry(7), alias = item;
      note(read(item));
      Object.defineProperty(alias, "amount", { configurable: true, get() { this.label = "after"; return 8; } });
      note(read(item)); note(item.label);
      delete alias.amount;
      Entry.prototype.amount = 12;
      note(read(item));
      console.log(out);
      throw new Error("end");
    `;
    const emission = vi.spyOn(binaryEmitter, "emitBinary");
    try {
      // Use the CLI's exception policy. The harness's default abort
      // policy would add a separate public diagnostic global.
      const result = await compileAfterRpc(source, {
        ...preparedOptions(),
        backend,
        target: backend === "linear" ? "linear" : "wasi",
        environment: "wasi",
        skipSemanticDiagnostics: true,
        unsupportedCode: "throw",
        exceptionKindExport: true,
      });
      expect(result.errors.map((e) => e.message)).toEqual([]);
      expect(await runWasiModule(result.binary)).toEqual({
        out: "|undefined|7|8|after|12\n",
        err: "Error: end\n",
        status: 1,
      });
      const mod = lastEmitted(emission)!;
      expect(mod.exports.map((e) => e.name)).toEqual(exposed ? ["memory", "scalar", "_start"] : ["memory", "_start"]);
      if (backend !== "wasmgc") continue;
      const expand = mod.functions.findIndex((fn) => fn.name === "__materialize_record");
      expect(expand).toBeGreaterThanOrEqual(0);
      expect(callsFrom(mod, "__retire_layout").has(expand + importCount(mod, "func"))).toBe(!exposed);
    } finally {
      emission.mockRestore();
    }
  }
});

it("checks both data slots and preserves ordered effects without a compact carrier", async () => {
  const { captured } = await run(
    `
    function swap(o, a, b) { o.label = a; o.done = b; }
    var item = createEntry(7);
    swap(item, "1", "hit"); note(item.label); note(item.done);
    Object.defineProperty(item, "done", { set: function(n) { note(this.label); note(n); throw 91; } });
    try { swap(item, 2, 3); } catch (e) { note(e); }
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
  ["a wrapper", withWrapper, false],
  ["a Map", withMap, false],
  ["receiver layouts", withWrapper + withLayout, true],
])(
  "beside %s, preserves record behavior across aliases, growth, reflection and inherited writes",
  async (_, prelude, receiverLayouts) => {
    expect(nativeStringLiteralHash("1fuolpc")).toBe(nativeStringLiteralHash("0egfk4u"));
    const first = nativeStringLiteralHash("candidateKey");
    const displaced = nativeStringLiteralHash("probe");
    expect(first).not.toBe(displaced);
    expect(first & 255).toBe(displaced & 255);
    const { captured } = await run(mutations, undefined, prelude);
    checkAllocationSites(captured, receiverLayouts);
    checkHashReads(captured, receiverLayouts);
    // The ninth property is read on both sides of adding the tenth. Only the first
    // read should still hit the compact tail before the dictionary takes over.
    const observed = observeInlineAccesses(captured);
    expect(observed.reads).toBe(1);
    const pair = captured.functions.find((fn) => fn.name === "readPair");
    expect(pair?.locals.filter((local) => local.name === "readGroupOwner")).toHaveLength(1);
    // The two calls on the original layout read both slots as a group. The reordered one misses the group, and beside
    // site caches each of its two sites finds the slot (#8857).
    expect(observed.groupedReads).toBe(receiverLayouts ? 4 : 6);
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
    note(update(row, "72", "81")); note(alias.h);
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

// A shape key may have the same field index as the object's flags.
// Check the actual owner type and require the materializing barrier too.
function expectShapeGuard(mod: WasmModule, body: Instr[]) {
  const shape = indexPhysicalTypes(mod.types).entries.find((t) => t.definition.name === "$RecordShape");
  if (!shape) throw new Error("Missing record shape");
  const expand = mod.functions.findIndex((fn) => fn.name === "__materialize_record");
  expect(expand).toBeGreaterThanOrEqual(0);
  expect(callsFrom(mod, "__retire_layout").has(expand)).toBe(true);
  expect(body.some((op) => op.op === "struct.get" && op.typeIdx === shape.typeIndex)).toBe(true);
  expect(
    body.some((op) => op.op === "struct.get" && op.typeIdx !== shape.typeIndex && op.fieldIdx === OBJECT_FIELD.flags),
  ).toBe(false);
}

it("proves a literal predicate miss by identity and still observes inherited getters and spilled values", async () => {
  expect(nativeStringLiteralHash("1fuolpc")).toBe(nativeStringLiteralHash("0egfk4u"));
  const { captured } = await run(
    `
    function check(o) { if (o["0egfk4u"]) return 1; return 0; }
    var obj = createEntry(42), calls = 0;
    obj["1fuolpc"] = true;
    note(check(obj));
    Object.defineProperty(Entry.prototype, "0egfk4u", { configurable: true, get: function () {
      note(this.amount); calls++; delete Entry.prototype["0egfk4u"]; return true;
    }});
    note(check(obj)); note(check(obj)); note(calls);
    obj = createEntry(43);
    obj.other = 0; obj.extra = 1; obj.more = 2; obj["0egfk4u"] = true; note(check(obj));
    obj.tail = 3; note(check(obj)); obj["0egfk4u"] = false; note(check(obj));
    delete obj["0egfk4u"]; note(check(obj));
    Object.defineProperty(obj, "0egfk4u", {get: function () { calls++; return true; }});
    note(check(obj)); note(calls);
  `,
    undefined,
    withWrapper + withLayout,
    true,
  );
  const mod = structuredClone(captured);
  const predicate = mod.functions.find((fn) => fn.name === "__test_literal_field");
  const types = indexPhysicalTypes(mod.types).entries;
  const shape = types.find((t) => t.definition.name === "$RecordShape");
  const tail = types.find((t) => t.definition.name === "$CompactRecordTail");
  if (!predicate || !shape || !tail) throw new Error("Missing compact predicate");
  let probes = 0;
  walkInstructionDag(predicate.body, (op) => {
    if (op.op === "struct.get" && op.typeIdx === shape.typeIndex) probes++;
  });
  expect(probes).toBe(RECORD_WIDTH);
  const parents = mod.functions.findIndex((fn) => fn.name === "__record_absent_on_parents");
  expect(callsFrom(mod, predicate.name).has(parents)).toBe(true);
  const fast = predicate.body[0];
  if (fast?.op !== "block") throw new Error("Missing guarded predicate");
  const spill = counter(mod, "spill"),
    inline = counter(mod, "inline");
  walkInstructionDag(fast.body, (op) => {
    if (
      op.op !== "if" ||
      !op.then.some((s) => s.op === "struct.get" && s.typeIdx === tail.typeIndex && s.fieldIdx === 0)
    )
      return;
    op.then.unshift(...spill.increment);
    op.else?.unshift(...inline.increment);
  });
  const { count } = runInstrumented(mod);
  expect([count("inline"), count("spill")]).toEqual([1, 2]);
}, 180_000);

it("localizes a repeated literal slot read and rechecks the live receiver and key", async () => {
  const { captured } = await run(`
    ${withLayout}
    function amount(o, again) { return again ? amount(o) : o.amount; }
    function computed(o, key, again) { return again ? computed(o, key) : o[key]; }
    function Same(n) { this.label = "same"; this.amount = n; this.done = false; }
    function Changed(n) { this.label = "changed"; this.done = true; this.amount = n; }
    function same(n) { return new Same(n); }
    function changed(n) { return new Changed(n); }
    var item = createEntry(7);
    note(amount(item)); note(amount(item)); note(amount(same(19)));
    note(amount(changed(25)));
    note(computed(item, "done"));
    note(amount({ amount: 37 }));
    Object.defineProperty(item, "amount", { configurable: true, get: function () {
      note(this.label);
      return 43;
    }});
    note(amount(item)); note(amount(Object.create(item)));
    delete item.amount;
    Object.defineProperty(Entry.prototype, "amount", {
      configurable: true, get: function () { note(this === item); return 53; }
    });
    note(amount(item)); delete Entry.prototype.amount;
    item.amount = 61; note(amount(item));
  `);
  const slot = captured.functions.findIndex((fn) => fn.name === "__read_compact_slot_1");
  const fused = captured.functions.findIndex((fn) => fn.name === "__get_with_property_read_base");
  expect(slot).toBeGreaterThanOrEqual(0);
  expect(fused).toBeGreaterThanOrEqual(0);
  expect(callsFrom(captured, "__read_compact_slot_1").has(fused)).toBe(true);
  const mod = structuredClone(captured);
  const hits = counter(mod, "compactSlotHits"),
    misses = counter(mod, "compactSlotMisses");
  for (const name of ["amount", "computed"]) {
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
        (fallback?.op !== "call" && fallback?.op !== "return_call") ||
        absoluteFuncIndex(mod, fallback.funcIdx) !== fused
      )
        return;
      expect(fast.body.some((o) => o.op === "struct.get" && o.fieldIdx === OBJECT_FIELD.props)).toBe(false);
      expectShapeGuard(mod, fast.body);
      guards++;
      fast.body.splice(-1, 0, ...hits.increment);
      op.body.splice(1, 0, ...misses.increment);
    });
    expect(guards, name).toBe(localized ? 1 : 0);
  }
  const { count } = runInstrumented(mod);
  expect(count("compactSlotHits")).toBe(3);
  expect(count("compactSlotMisses")).toBeGreaterThanOrEqual(6);
}, 180_000);

it("checks live primitive prototypes before a field predicate and preserves accessor receivers", async () => {
  expect(nativeStringLiteralHash("amount") & 255).toBe(nativeStringLiteralHash("field329") & 255);
  const body = `
    ${withLayout}
    function classify(o, again) {
      if (again) return classify(o);
      if (typeof o.amount === "string") return "text";
      return "other";
    }
    var inner = createEntry("a"); note(classify(inner)); note(classify(createEntry(4)));
    for (var i = 0; i < 50; i++) note(classify(i));
    note(classify("x")); note(classify(true));
    Number.prototype.field329 = "collision"; note(classify(3));
    delete Number.prototype.field329;
    Object.prototype.amount = "root"; note(classify(2));
    Number.prototype.amount = 0; note(classify(2));
    delete Number.prototype.amount; note(classify(2));
    Object.defineProperty(Object.prototype, "amount", { configurable:true, get:function() {
      note(typeof this); note(String(this)); note(classify(inner));
      return this === 3 ? "yes" : false;
    }});
    note(classify(3)); note(classify("x")); note(classify(true));
    delete Object.prototype.amount; note(classify(3));
    Object.defineProperty(Number.prototype, "amount", {get:function() {throw this;}});
    try { classify(7); } catch (e) { note(e); }
    try { classify(null); } catch (e) { note(e.name); }
  `;
  const { captured } = await run(body);
  const mod = structuredClone(captured);
  const early = counter(mod, "primitiveMiss");
  const fn = mod.functions.find((fn) => fn.name === "classify");
  if (!fn) throw new Error("Missing field predicate");
  expect(fn.locals.map((l) => l.name)).toContain("inlinePrimitiveBase");
  walkInstructionDag(fn.body, (op) => {
    if (op.op !== "block") return;
    const end = op.body.at(-1);
    if (end?.op === "br" && end.depth === 2 && op.body.at(-2)?.op === "global.get")
      op.body.splice(-1, 0, ...early.increment);
  });
  const { count } = runInstrumented(mod);
  expect(count("primitiveMiss")).toBeGreaterThanOrEqual(50);
  await agreesWithNode(
    withWrapper + body,
    true,
    { ...runnerOptions(), target: "linear", backend: "linear" },
    freshRealmOut,
  );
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
    // Unlike the list of the keys, this one builds the property table.
    note(Object.getOwnPropertyNames(alias).length);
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

it("reuses a two-parent absence proof and retires it before inherited mutations", async () => {
  const body = `
    ${withLayout}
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
  const { count } = runInstrumented(mod);
  expect(count("cachedRows")).toBeGreaterThan(0);
  expect(count("cachedSharedRows")).toBeGreaterThan(0);
}, 180_000);

it("constructs an initialized record on a cached parent hit and runs the live suffix once", async () => {
  const subject = `
    ${ORDINARY_INSTANCES}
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
    function invoke(value, object) { return value.call(null, object); }
    function replace() {
      var alias = Record, reader = new Reader({extra: false});
      alias.prototype = { inheritedTag: 17 };
      var first = reader.create(30, 31);
      Object.defineProperty(alias, "prototype", { value: {inheritedTag: 23} });
      var second = reader.create(32, 33);
      for (var i = 0; i < 40; ++i) alias["extra" + i] = i;
      var third = reader.create(34, 35);
      return first.inheritedTag * 10000 + second.inheritedTag * 100 + third.inheritedTag;
    }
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
      return invoke(inspect, text) + inspect(a) + inspect(b) + inspect(c) + inspect(d) + inspect(e)
        + calls * 100 + withOption.extra + withSetter.extra;
    }
  `;
  // A dynamic field read retains the same native property normalizer as the scanner.
  const driver = `
    import {witness, replace} from "./scanner.mjs";
    const slots: any = [];
    export function field(handle: number, key: number): number { return +slots[handle][slots[key]]; }
    export function result(): number { return +witness(); }
    export function change(): number { return +replace(); }
  `;
  const expected = runInNewContext('"use strict";\n' + subject + "\nwitness();");
  const spy = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileFixture(subject + "\nexport { witness, Record, replace };", driver);
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(lastEmitted(spy));
    if (!mod) throw new Error("Missing Wasm emission");
    const suffix = mod.functions.findIndex(({ name }) => name.endsWith("__initialized_record"));
    expect(suffix).toBeGreaterThanOrEqual(0);
    const fast = mod.functions.find(({ name }) => name.startsWith("__try_construct_record_"))?.body[0];
    if (fast?.op !== "block") throw new Error("Missing direct constructor path");
    const make = fast.body.findIndex((op) => op.op === "struct.new");
    expect(make).toBeGreaterThanOrEqual(0);
    expect(
      fast.body.slice(make + 1).some((call) => call.op === "call" && absoluteFuncIndex(mod, call.funcIdx) === suffix),
    ).toBe(true);
    // Both checked and cold probes join before the same allocation.
    const allocation = fast.body.slice(0, make).find((op) => op.op === "block");
    if (allocation?.op !== "block") throw new Error("Missing constructor preflight");
    const hit = allocation.body[0];
    const validate = allocation.body.find((op, i) => i > 0 && op.op === "block");
    if (hit?.op !== "block" || validate?.op !== "block") throw new Error("Missing checked or cold constructor path");
    const beforeParent = allocation.body.slice(0, allocation.body.indexOf(validate));
    // Neither probe may issue even a hinted array lookup.
    expect(
      [...fast.body.slice(0, fast.body.indexOf(allocation)), ...hit.body, ...beforeParent].some(
        (op) => op.op === "array.get",
      ),
    ).toBe(false);
    const types = indexPhysicalTypes(mod.types).entries;
    const cell = beforeParent.findIndex((op) => {
      if (op.op !== "struct.get") return false;
      const bag = types[op.typeIdx]?.definition;
      return bag?.kind === "struct" && bag.fields[op.fieldIdx]?.name === "prototypeCell";
    });
    const load = beforeParent[cell];
    if (load?.op !== "struct.get") throw new Error("Missing direct prototype cell read");
    const bag = types[load.typeIdx]!.definition;
    const carrier = bag.kind === "struct" && bag.fields[load.fieldIdx]?.type;
    if (!carrier || carrier.kind !== "ref_null") throw new Error("Expected nullable prototype cell");
    expect(
      hit.body.some((op) => op.op === "struct.get" && op.typeIdx === load.typeIdx && op.fieldIdx === load.fieldIdx),
    ).toBe(true);
    const check = validate.body.find(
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
    const { exports, count } = runInstrumented(mod);
    expect((exports.result as () => number)()).toBe(expected);
    const checks = count("constructorKeyChecks");
    expect(checks).toBeGreaterThan(0);
    expect(checks).toBeLessThan(4);
    expect(count("constructedDirectly")).toBe(4);
    expect(count("initializedNormally")).toBe(3);
    // Keep using the same instance and cached constructor. An alias can
    // replace its prototype value, then force a structural table change.
    expect((exports.change as () => number)()).toBe(172323);
    // Each new prototype needs a parent witness before the next direct
    // construction. Growing the constructor's own table preserves that witness.
    expect(count("constructedDirectly")).toBe(5);
    expect(count("initializedNormally")).toBe(5);

    // In a fresh diagnostic instance, force a missing private binding without
    // touching the JS property. Every call must use the original constructor.
    allocation.body.splice(cell + 1, 0, { op: "drop" }, { op: "ref.null", typeIdx: carrier.typeIdx });
    const missed = runInstrumented(mod);
    expect((missed.exports.result as () => number)()).toBe(expected);
    expect((missed.exports.change as () => number)()).toBe(172323);
    expect(missed.count("constructedDirectly")).toBe(0);
    expect(missed.count("initializedNormally")).toBe(10);
  } finally {
    spy.mockRestore();
  }
}, 60_000);

it("uses the guarded compact append for a single literal write and resumes the original setter on misses", async () => {
  const { captured } = await run(`
    ${withLayout}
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
  const { count } = runInstrumented(mod);
  expect(count("singleHits")).toBe(2);
}, 180_000);

it("replaces an initialized compact field across calls and rechecks the live record on each store", async () => {
  const { captured } = await run(`
    ${withLayout}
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
  expectShapeGuard(mod, prefix.body);
  const hits = counter(mod, "compactStoreHits");
  const misses = counter(mod, "compactStoreMisses");
  expect(prefix.body.at(-1)?.op).toBe("return");
  prefix.body.splice(-1, 0, ...hits.increment);
  store.body.splice(1, 0, ...misses.increment);
  const { count } = runInstrumented(mod);
  expect(count("compactStoreHits")).toBe(2);
  expect(count("compactStoreMisses")).toBe(6);
}, 180_000);

it("uses the selected constructor's empty-layout ordinals for guarded receiver appends", async () => {
  const { captured } = await run(`
    ${withLayout}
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
  const { count } = runInstrumented(mod);
  expect(hitCounters.map(count)).toEqual([1, 1, 1, 1]);
}, 180_000);

it("directly allocates shared field values in a nested no-argument construction", async () => {
  const subject = `
    ${ORDINARY_INSTANCES}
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
    const mod = structuredClone(lastEmitted(spy));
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
    const { exports, count } = runInstrumented(mod);
    expect((exports.result as () => number)()).toBe(expected);
    expect(count("sharedConstructorHits")).toBe(2);
  } finally {
    spy.mockRestore();
  }
}, 60_000);

// A control run suppresses only publication to the append table. The
// original parent checks and stores must still execute at their own sites.
function suppressAppendPublication(mod: WasmModule) {
  const edges = mod.globals.findIndex(({ name }) => name === "compactAppendEdges");
  expect(edges).toBeGreaterThanOrEqual(0);
  let suppressed = 0;
  for (const fn of mod.functions) {
    if (!fn.name.startsWith("__append_compact_record_")) continue;
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "if" || op.then.at(-1)?.op !== "array.set") return;
      const load = op.then[0];
      if (load?.op !== "global.get" || load.index !== edges) return;
      op.then.length = 0;
      suppressed++;
    });
  }
  expect(suppressed).toBeGreaterThan(0);
}

it("retires shared compact append proofs on either prototype and on chain switches", async () => {
  const { captured } = await run(`
    ${withLayout}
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
    // A failed inherited-absence check must not seed the next attempt.
    keys(append(true, 13)); keys(append(true, 130));
    delete OtherEntry.prototype.tail;
    note(append(false, 14).tail); note(append(false, 15).tail);
    var root = Object.prototype;
    Object.defineProperty(root, "tail", {configurable: true, set: function(n) {
      note("root"); note(n); note(this.amount); this.seen = n;
    }});
    var inherited = append(false, 16); note(inherited.seen); keys(inherited);
    note(append(false, 160).seen);
    delete root.tail;
    note(append(false, 17).tail); note(append(false, 18).tail); note(alias === warm); keys(alias);
  `);
  function hits(publish: boolean) {
    const mod = structuredClone(captured);
    if (!publish) suppressAppendPublication(mod);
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
    const { count } = runInstrumented(mod);
    return count("appendWitnessHits");
  }
  expect(hits(true)).toBeGreaterThan(0);
  expect(hits(false)).toBe(0);
}, 180_000);

// A correct answer alone also admits a run that takes the ordinary way every time. Each of these functions answers from
// its first block, and goes on behind that block where it cannot.
function shortcutCounts(captured: WasmModule, ...names: string[]) {
  const mod = structuredClone(captured);
  for (const name of names) {
    const fn = mod.functions.find((fn) => fn.name.endsWith(name));
    const shortcut = fn?.body[0];
    if (shortcut?.op !== "block") throw new Error("Missing shortcut of " + name);
    shortcut.body.unshift(...counter(mod, name + " tries").increment);
    fn!.body.splice(1, 0, ...counter(mod, name + " misses").increment);
  }
  const { count } = runInstrumented(mod);
  return Object.fromEntries(
    names.map((name) => {
      const misses = count(name + " misses");
      return [name, { hits: count(name + " tries") - misses, misses }];
    }),
  );
}

it("beside compact records, keeps an array dense until something asks for the property of an element", async () => {
  const sizes = [4, 5, 12, 13, 61];
  const { captured } = await run(`
    ${withLayout}
    note(createEntry(4).readLayout());
    function Cursor(group) { this.group = group; }
    Cursor.prototype.peek = function () { return this.group[this.group.length - 1]; };
    function filled(n) {
      var a = [];
      for (var i = 0; i < n; ++i) a.push(i * 3);
      return a;
    }
    function check(n) {
      var a = filled(n), sum = 0;
      for (var i = 0; i < n; ++i) sum += a[i];
      note(sum); note(new Cursor(a).peek()); note(a.pop());
      a[n - 1] = a; note(new Cursor(a).peek() === a); note(a.length);
    }
    ${sizes.map((n) => `check(${n});`).join("\n")}

    var a = filled(8), alias = a;
    Object.defineProperty(Array.prototype, "8", {
      configurable: true, set: function (x) { note(this === a); this[3] = x; }
    });
    note(alias.push(77)); delete Array.prototype["8"];
    note(a[3]); note(a.length); note(a.hasOwnProperty("8"));
    a.length = 8; note(a.push(78)); note(a[8]);
    note(a.hasOwnProperty("1")); note(a.push(79)); note(a[3]); note(new Cursor(a).peek()); note(a.pop()); keys(a);
  `);
  const elements = sizes.reduce((sum, size) => sum + size);
  const expected = {
    // The setter on the prototype takes 77, and `hasOwnProperty` comes before 79.
    "try-array-push-one": { hits: elements + 9, misses: 2 },
    "try-array-pop": { hits: sizes.length, misses: 1 },
    "try-array-tail-read": { hits: 2 * sizes.length, misses: 1 },
    // Two constant reads and the nine names in keys hit. After exposure,
    // a[3] and the fallback in Cursor.peek both miss the dense probe.
    "dense-element": { hits: 11, misses: 2 },
    // The slow pop and tail read miss. The sum reads numbers directly (#9074).
    "get-index": { hits: 0, misses: 2 },
    // The two slow pushes also write by index.
    "set-index": { hits: sizes.length + 1, misses: 2 },
  };
  expect(shortcutCounts(captured, ...Object.keys(expected))).toEqual(expected);
}, 180_000);

it("looks for an index on the prototypes again only after one of them got a new key", async () => {
  const { captured } = await run(`
    var a = [], b = [], c = [1], root = Object.prototype, parent = Array.prototype, seen = 0;
    note(a.push(1)); note(a.push(2)); note(a.push(3)); note(b.push(4)); note(b.push(5));
    Object.defineProperty(parent, "1", { configurable: true, set: function (n) { seen += n; } });
    note(c.push(11)); note(c.hasOwnProperty("1")); note(seen);
    delete parent["1"];
    c = [1]; note(c.push(12)); note(c.push(13)); keys(c);
    Object.defineProperty(root, "0", { configurable: true, value: 17, writable: false });
    try { a = []; a.push(29); } catch (e) { note(e instanceof TypeError); }
    delete root["0"];
    a = []; note(a.push(31)); note(a.push(37)); keys(a);
  `);
  const mod = structuredClone(captured);
  const chain = mod.functions.find(({ name }) => name.endsWith(":dense:index-free-chain"))!;
  // The last `if` answers from the number of keys the prototypes had at the last search.
  const remembered = chain.body.map(({ op }) => op).lastIndexOf("if");
  expect(remembered).toBeGreaterThan(0);
  chain.body.splice(remembered + 1, 0, ...counter(mod, "searches").increment);
  chain.body.unshift(...counter(mod, "questions").increment);
  const { count } = runInstrumented(mod);
  // The two pushes that meet a property ask three times (the last time whether the array may be filled from its end,
  // #8946), and what they find is not remembered.
  expect(count("questions")).toBe(15);
  expect(count("searches")).toBe(9);
}, 60_000);

it("reads live Array methods before arguments and falls back once on unsafe descriptors", async () => {
  const { captured } = await run(
    `
    function add(a, n) { return a.push(n); }
    function remove(a) { return a.pop(); }
    // The first push and pop may need the general read to populate
    // the prototype slot hints. Then check eleven warmed reads in isolation.
    var dense = [];
    note(add(dense, -1)); note(remove(dense));
    for (var j = 0; j < 5; j++) { note(add(dense, j)); note(remove(dense)); }
    note(remove(dense));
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
      note("parent"); this[this.length - 1] = 71; return prior;
    }});
    note(remove(a)); note(a.length); delete parent.pop;
    note(typeof a.pop);
    Object.defineProperty(parent, "pop", { configurable:true, writable:true, value:prior });
    note(add(a, 8)); note(remove(a));
    Object.defineProperty(a, "pop", { configurable:true, get:function() { note(this === a); throw 83; }});
    try { remove(a); } catch (e) { note(e); }
    delete a.pop; note(remove(a));
    // The compiler knows that this one is an array.
    (function () {
      var local = [1, 2], same = local;
      note(local.push(3)); same.push = replacement; note(local.push(4)); delete same.push; note(local.pop()); keys(same);
    })();
    Object.freeze(a);
    note(a.push === original); note(a.pop === prior);
    note(add({ length: 7, push: replacement }, 11));
    // Keep the ordinary-instance witness but perform its Array.some read
    // after the isolated push/pop window.
    ${ORDINARY_INSTANCES}
  `,
    undefined,
    withWrapper.replace(ORDINARY_INSTANCES, ""),
  );
  const mod = structuredClone(captured);
  const attempts = counter(mod, "methodReads");
  const early = counter(mod, "denseMisses");
  const rejected = counter(mod, "extraOwnKeys");
  const readers = mod.functions.filter((fn) => fn.name === "__read_array_method");
  expect(readers.length).toBeGreaterThan(0);
  for (const fn of readers) {
    const fast = fn.body[0];
    if (fast?.op !== "block") throw new Error("Missing array method guard");
    const at = fast.body.findIndex((op) => op.op === "struct.get");
    const count = fast.body[at];
    if (count?.op !== "struct.get" || count.fieldIdx !== OBJECT_FIELD.count)
      throw new Error("Expected the array's own property count before any table lookup");
    expect(fast.body.slice(at + 1, at + 4)).toMatchObject([
      { op: "i32.const", value: 1 },
      { op: "i32.ne" },
      { op: "br_if", depth: 0 },
    ]);
    // Only the live prototype table can be read on a hit.
    const fields = fast.body.flatMap((op) =>
      op.op === "struct.get" && op.typeIdx === count.typeIdx ? [op.fieldIdx] : [],
    );
    expect(fields).toEqual([
      OBJECT_FIELD.count,
      OBJECT_FIELD.flags,
      OBJECT_FIELD.proto,
      OBJECT_FIELD.flags,
      OBJECT_FIELD.props,
    ]);
    // Observe the actual exit condition without consuming it.
    fast.body.splice(at + 3, 0, {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [...rejected.increment, { op: "i32.const", value: 1 }],
      else: [{ op: "i32.const", value: 0 }],
    });
    fast.body.unshift(...attempts.increment);
    fn.body.splice(
      1,
      0,
      { op: "global.get", index: attempts.index },
      // One-based attempts 3 through 13, after the two initial reads.
      { op: "i32.const", value: 3 },
      { op: "i32.sub" },
      { op: "i32.const", value: 11 },
      { op: "i32.lt_u" },
      { op: "if", blockType: { kind: "empty" }, then: early.increment },
    );
  }
  const { count } = runInstrumented(mod);
  expect(count("methodReads")).toBeGreaterThanOrEqual(24);
  expect(count("denseMisses")).toBe(0);
  // new Array(2) starts with two holes. Each of the next five pushes
  // installs an indexed property in the table, so pop has to decline.
  expect(count("extraOwnKeys")).toBeGreaterThanOrEqual(5);
}, 60_000);

// (#8857) Unknown constructors elsewhere say nothing against the records of a large strict one.
it("keeps the records of a known constructor beside more unknown ones", { timeout: 60_000 }, async () => {
  const unknown = `(function () { function a() {} function b() {} function c() {}
    new a(); new b(); new c(); new a(); new b(); new c(); })();`;
  const pair = `function pair(o) { var a = o.label, b = o.amount; note(a); note(b); } pair(createEntry(4));`;
  const result = await compileAfterRpc(`${withWrapper}${pair}\n${unknown}`, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(result.wat).toContain("__create_compact_record");
});

it("commits a cached append inline and rechecks the shape and prototype after a callback", async () => {
  const { captured } = await run(`
    ${withLayout}
    function receiver(n) {
      if (n === -2) return [];
      if (n === -3) return 17;
      return n < 0 ? { alternate: n } : createEntry(n);
    }
    function appendGroup(n, change) {
      var item = receiver(n);
      item.alpha = n;
      if (change) change(item);
      item.beta = n;
      item.gamma = n;
      return item;
    }
    for (var i = 1; i <= 5; i++) {
      var item = appendGroup(i, null);
      note(item.alpha); note(item.beta); note(item.gamma);
    }
    keys(appendGroup(-1, null));
    keys(appendGroup(-2, null));
    try { appendGroup(-3, null); } catch (e) { note(e.name); }
    // Materialize the same receiver and restore the old count and order.
    // The following two appends must reach the ordinary property table.
    var restored = appendGroup(6, function(alias) {
      delete alias.alpha;
      alias.alpha = 66;
    });
    note(restored.alpha); note(restored.beta); note(restored.gamma); keys(restored);
    keys(appendGroup(7, function(alias) {
      note(alias.alpha);
      delete alias.alpha;
      alias.delta = 17;
      Object.defineProperty(alias, "beta", { set: function(n) { note(n); note(this.delta); } });
    }));
    var saved = appendGroup(8, function(alias) {
      note(alias.alpha);
      Object.defineProperty(Entry.prototype, "beta", {
        configurable: true, set: function(n) { note(this === alias); note(this.alpha); this.seen = n; }
      });
    });
    note(saved.seen); keys(saved);
    delete Entry.prototype.beta;
    keys(appendGroup(9, null));
    var held;
    try {
      appendGroup(10, function(alias) {
        held = alias;
        Object.preventExtensions(alias);
        alias.alpha = 11;
        Object.preventExtensions(alias);
      });
    } catch (e) { note(e.name); }
    note(held.alpha); note(held.beta); note(held.gamma); keys(held);
    keys(appendGroup(11, null));
  `);
  const observe = (publish: boolean) => {
    const mod = structuredClone(captured);
    if (!publish) suppressAppendPublication(mod);
    const inline = counter(mod, "inlineAppends");
    const fallback = counter(mod, "appendHelpers");
    const carrier = counter(mod, "carrierChecks");
    const exotic = counter(mod, "otherCarrier");
    for (const fn of mod.functions) {
      if (fn.name.startsWith("__append_compact_record_")) fn.body.unshift(...fallback.increment);
      if (fn.name !== "appendGroup") continue;
      walkInstructionDag(fn.body, (op) => {
        if (op.op !== "block" || op.body[0]?.op !== "block") return;
        const call = op.body.at(-1);
        if (
          call?.op !== "call" ||
          !mod.functions[absoluteFuncIndex(mod, call.funcIdx)]!.name.startsWith("__append_compact_record_")
        )
          return;
        const fast = op.body[0];
        expect(fast.body.at(-1)?.op).toBe("br");
        expectShapeGuard(mod, fast.body);
        fast.body.splice(-1, 0, ...inline.increment);
        // Only a failed compact append reaches ordinary-vs-exotic dispatch.
        if (op.body[3]?.op === "i32.eqz" && op.body[4]?.op === "if") {
          op.body[4].then.unshift(...exotic.increment);
          op.body.splice(1, 0, ...carrier.increment);
        }
      });
    }
    const { count } = runInstrumented(mod);
    return {
      hits: count("inlineAppends"),
      calls: count("appendHelpers"),
      checks: count("carrierChecks"),
      exotic: count("otherCarrier"),
    };
  };
  const enabled = observe(true);
  const retired = observe(false);
  expect(enabled.hits).toBeGreaterThan(0);
  expect(retired.hits).toBe(0);
  expect(enabled.calls + enabled.hits).toBe(retired.calls);
  expect(enabled.exotic).toBeGreaterThan(0);
  expect(enabled.exotic).toBe(retired.exotic);
  expect(enabled.checks).toBeGreaterThan(0);
  expect(enabled.checks + enabled.hits).toBe(retired.checks);
}, 180_000);

it("guards an incoming record across caller and initializer boundaries", async () => {
  const { captured } = await run(`
    ${withLayout}
    function populate(item, n) {
      item.detail = n;
      item.more = n + 1;
      return item;
    }
    function makeItem(n) { return populate(createEntry(n), n); }
    for (var i = 0; i < 5; i++) note(makeItem(i).more);
    var proto = Entry.prototype;
    Object.defineProperty(proto, "more", { configurable: true, set: function(value) {
      note("inherited"); note(this.detail); note(value); this.seen = value;
    }});
    var changed = makeItem(8); note(changed.seen); keys(changed);
    delete proto.more;
    note(makeItem(9).more);
    var closed = createEntry(10);
    Object.preventExtensions(closed);
    try { populate(closed, 10); } catch (e) { note(e.name); }
    keys(closed);
    var reordered = createEntry(10); reordered.extra = 1;
    var alias = reordered; note(populate(alias, 11) === reordered); keys(reordered);
    Object.defineProperty(alias, "detail", {set: function(n) { note(n); throw 77; }});
    try { populate(reordered, 12); } catch(e) { note(e); }
    note(reordered.more);
  `);
  const mod = structuredClone(captured);
  const calls = callsFrom(mod, "populate");
  const count = counter(mod, "completedAppends");
  for (const slot of [3, 4]) {
    const target = mod.functions.findIndex((fn) => fn.name === "__append_compact_record_" + slot);
    expect(calls.has(target)).toBe(true);
    const body = mod.functions[target]!.body[0];
    if (body?.op !== "block") throw new Error("Missing incoming record guard");
    const write = body.body.findIndex((op) => op.op === "struct.set");
    expect(write).toBeGreaterThanOrEqual(0);
    body.body.splice(write, 0, ...count.increment);
  }
  expect(runInstrumented(mod).count("completedAppends")).toBeGreaterThanOrEqual(6);
}, 60_000);

it("defers a dense array table while keeping the live length across reflection, aliases and prototype changes", async () => {
  const { captured } = await run(
    `
    ${withLayout}
    note(read(createEntry(4)));
    function add(a, x) { return a.push(x); }
    var a = [], alias = a, b = [];
    var sum = 0;
    for (var k = 0; k < 128; ++k) {
      var temp = [];
      add(temp, k);
      sum += temp.pop();
    }
    note(sum);
    for (var i = 0; i < 16; ++i) note(add(a, i));
    note(a.pop()); note(b.length);
    note(Object.getOwnPropertyDescriptor(alias, "length").value);
    alias.extra = 41;
    note(a.length); note(b.extra);
    Object.defineProperty(alias, "push", { configurable: true, get: function () {
      note(this === a); this.length = 2;
      return function (x) { return this.length + x; };
    } });
    note(add(a, 36)); delete alias.push; note(add(a, 21));
    note(Reflect.ownKeys(a).join(","));
    note(Reflect.deleteProperty(a, "length"));
    Object.defineProperty(b, "length", { writable: false });
    try { add(b, 61); } catch (e) { note(e.name); }
    note(Object.getOwnPropertyDescriptor(b, "length").writable);
    note(add(a, 17)); note(b.length);
    var proto = Object.create(Array.prototype);
    Object.defineProperty(proto, "push", { get: function () {
      note(this === a); note(this.length);
      return function (x) { return this[1] + x; };
    } });
    Object.setPrototypeOf(a, proto);
    note(add(alias, 29));
    var shadow = [];
    shadow.push = function(x) { return x * 2; };
    note(add(shadow, 9)); delete shadow.push; note(add(shadow, 8));
  `,
    undefined,
    withWrapper,
    true,
  );
  const mod = structuredClone(captured);
  const expand = mod.functions.find((fn) => fn.name === "__materialize_array_table");
  if (!expand) throw new Error("Missing dense array table materializer");
  expand.body.unshift(...counter(mod, "arrayTables").increment);
  const tables = runInstrumented(mod).count("arrayTables");
  expect(tables).toBeGreaterThan(0);
  // Even including all the harness arrays, the temporary dense arrays above
  // must not each need a table for their inherited method reads.
  expect(tables).toBeLessThan(128);
});

it("only delays the sole table that supplies the dense array header", () => {
  const dense = { arrayTypeIdx: 1, elementsTypeIdx: 2, entryTypeIdx: 3, firstSlot: OBJECT_FIELD_COUNT + 1 };
  const slots = {
    object: 4,
    propEntry: 3,
    propMap: 5,
    arrays: { create: 0, type: 1, dense, lengthEntry: dense.firstSlot + 2 },
  } as NativeReceiverSlots;
  const body = newArray(
    { ...dense, objectTypeIdx: slots.object, mapTypeIdx: slots.propMap },
    {
      prototype: [{ op: "global.get", index: 0 }],
      lengthKey: [{ op: "global.get", index: 1 }],
      boxNumber: 1,
      length: 0,
      entry: 1,
    },
  );
  const attempt = (ops: NeutralInstr[]) => {
    const fn = { name: "factory", exported: false, typeIdx: 0, locals: [], body: ops };
    const functions = [fn];
    const result = deferArrayTable(slots, [], functions);
    if (result === undefined) expect(functions).toEqual([fn]);
    return result;
  };
  expect(attempt(body)).toBe(1);
  const make = body.findIndex((op) => op.op === "sequence.new_fixed" && op.type === slots.propMap);
  const end = body.findIndex((op) => op.op === "record.new" && op.type === dense.arrayTypeIdx);
  const table = body.slice(make - 2, make + 1);
  const prefix = body.slice(0, make - 2),
    suffix = body.slice(make + 1);
  expect(attempt([...prefix, ...table, { op: "drop" }, ...table, ...suffix])).toBeUndefined();
  // One matching table, followed by count 1, but both are discarded.
  expect(
    attempt([
      ...prefix,
      ...table,
      suffix[0]!,
      { op: "drop" },
      { op: "drop" },
      { op: "i32.const", value: 2 },
      { op: "sequence.new_default", type: slots.propMap },
      ...suffix,
    ]),
  ).toBeUndefined();
  // An additional allocation without another fixed table.
  expect(
    attempt([
      ...body.slice(0, end + 1),
      { op: "drop" },
      ...prefix,
      { op: "i32.const", value: 2 },
      { op: "sequence.new_default", type: slots.propMap },
      ...suffix,
    ]),
  ).toBeUndefined();
});

it("reads live Array search methods on the nested string miss and preserves lookup order", async () => {
  const { captured } = await run(`
    function lookup(a) { return a.indexOf(9); }
    function last(a) { return a.lastIndexOf(9); }
    var a = [9, 8, 9], alias = a, proto = Array.prototype, original = proto.indexOf;
    for (var i = 0; i < 8; ++i) { note(lookup(a)); note(last(a)); }
    note(lookup("89"));
    function other(value) { return this.length + value; }
    function change() { proto.indexOf = other; return 9; }
    note(a.indexOf(change())); note(lookup(a)); proto.indexOf = original;
    Object.defineProperty(alias, "indexOf", {configurable: true, get: function() {
      note(this === a); delete this.indexOf; return other;
    }});
    note(lookup(a)); note(lookup(a));
    Object.defineProperty(proto, "indexOf", {configurable: true, get: function() {
      note("parent"); note(this === a); throw 71;
    }});
    try { lookup(a); } catch (e) { note(e); }
    Object.defineProperty(proto, "indexOf", {configurable: true, writable: true, value: original});
    note(lookup(a));
  `);
  const mod = structuredClone(captured);
  const hits = counter(mod, "arraySearchHits");
  for (const fn of mod.functions) {
    if (fn.name !== "__read_array_method") continue;
    const fast = fn.body[0];
    if (fast?.op !== "block" || fast.body.at(-1)?.op !== "return") throw new Error("Missing live method return");
    fast.body.splice(-1, 0, ...hits.increment);
  }
  const { count } = runInstrumented(mod);
  expect(count("arraySearchHits")).toBeGreaterThanOrEqual(14);
}, 60_000);
