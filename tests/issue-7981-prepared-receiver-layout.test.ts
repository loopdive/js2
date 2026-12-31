// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralModule } from "./helpers/neutral-programs.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as propertyReads from "../src/backend/wasmgc/program/fused-property-read.js";
import {
  collectPropertyReadProfile,
  type PropertyReadProfiling,
} from "../src/backend/wasmgc/program/property-read-profile.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import { i32Const, ifEmpty, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { unpackModule } from "../src/wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { inColumns, inGcForm } from "./helpers/gc-module.js";

function fixture(extraKeys: number, target = "C.prototype", primitives = true) {
  // Include primitive reads and a string wrapper so the normalizer and its
  // ordinary-object guard are both needed in this closed module.
  return `
    "use strict";
    var out = "", calls = 0;
    function note(value) { out += "|" + value; }
    Object.defineProperty(Number.prototype, "test", {get: function() { return 11; }});
    Object.defineProperty(String.prototype, "test", {get: function() { return 12; }});
    Object.defineProperty(Boolean.prototype, "test", {get: function() { return 13; }});
    function read(value) { return value.test; }
    ${primitives ? 'note(read(1)); note(read("a")); note(read(new String("a"))); note(read(true));' : ""}

    function C(n) { this.x = n; this.added32 = 4; this.added87 = 5; this.added5 = 6; }
    var other = {};
    var fill = ${target};
    ${Array.from({ length: extraKeys }, (_, i) => `fill.f${i} = ${i};`).join("\n")}
    C.prototype.y = 31; C.prototype.inherited = 81;
    C.prototype.readX = function() { return this.x; };
    C.prototype.readY = function() { return this.y; };
    C.prototype.readCollision = function() { return this.added5; };
    C.prototype.readPair = function() { return this.x + ":" + this.y + ":" + this.inherited; };
    C.prototype.around = function(fn) { var before = this.y; fn(this); return before + ":" + this.y; };
    C.prototype.action = function() { return this.x + 1; };
    C.prototype.run = function() { return this.action(); };

    var a = new C(5), b = new C(7);
    note(read(a)); note(a.readPair()); note(a.readPair()); note(b.readPair());
    note(a.run()); note(a.run()); a.x = 9; note(a.readX()); note(a.run());
    // (#8536) Creating an array writes a table of its own, which must not turn the layouts off.
    var list = [a.x]; list.push(b.x); note(list.length + ":" + list[1]);
    note(a.readCollision()); note(a.readCollision());
    C.prototype.y = 32; note(a.readY());
    note(a.around(function(o) { o.y = 45; }));
    note(a.around(function(o) { delete o.y; }));
    note(a.around(function() {
      Object.defineProperty(C.prototype, "y", {configurable: true, get: function() { calls++; return this.x; }});
    }));
    note(a.readY()); note(b.readY()); note(calls);
    Object.defineProperty(C.prototype, "y", {configurable: true, writable: true, value: 72});
    note(a.readY()); note(a.readY()); delete C.prototype.y; note(a.readY()); C.prototype.y = 71; note(a.readY());

    delete a.added5; note(a.readCollision()); a.added5 = 11; note(a.readCollision()); note(a.readCollision());
    a.x = null; note(a.readX()); note(a.readX());
    a.x = undefined; note(a.readX()); note(a.readX()); a.x = 9; note(a.readX());
    Object.defineProperty(a, "x", {configurable: true, get: function() { calls++; return 107; }});
    note(a.readX()); note(a.readX()); note(calls); delete a.x; a.x = 25; note(a.readX()); note(a.readX());
    C.prototype.action = function() { return this.x + 3; }; note(a.run()); note(a.run());
    a.action = function() { return 28 + this.x; }; note(a.run()); delete a.action; note(a.run());
    for (var k = 0; k < 50; k++) a["more" + k] = k;
    note(a.readPair()); note(a.readCollision()); note(a.readCollision());
    note(a.around(function(o) { note(b.readY()); o.y = undefined; })); note(a.readY()); a.y = null; note(a.readY());
    Object.defineProperty(a, "x", {get: function() { calls++; throw 456; }});
    try { note(a.readX()); } catch(e) { note("caught" + e); }
    note(calls);

    var seen = 0;
    C.prototype.readLive = function() { return this.live; };
    Object.defineProperty(C.prototype, "live", {get: function() {
      note(this === a);
      if (++seen !== 2) return null;
      Object.defineProperty(this, "live", {configurable: true, get: function() {
        note(this === a);
        Object.defineProperty(this, "live", {get: function() { return undefined; }});
        return this.readLive();
      }});
      return this.readLive();
    }});
    note(a.readLive()); note(a.readLive()); note(a.readLive());
    delete a.live; note(a.readLive());
    Object.defineProperty(a, "live", {get: function() { throw 93; }});
    try { note(a.readLive()); } catch(e) { note(e); }
    Object.defineProperty(a, "y", {set: function() { throw 88; }});
    note(a.readY()); note(a.readY());
  `;
}

const literal = (mod: WasmModule | NeutralModule, index: number, name: string) =>
  mod.globals[index]!.init.some((op) => op.op === "i32.const" && op.value === nativeStringLiteralHash(name));

function observedBoundRead(op: Instr) {
  if (op.op === "if" && op.else) {
    return { fallback: op.then, countHit: (tick: Instr[]) => op.else!.unshift(...tick) };
  }
  if (op.op !== "block") return;
  const at = op.body.findIndex((op) => op.op === "br_on_non_null");
  const cached = op.body[at - 1];
  const branch = op.body[at];
  if (cached?.op !== "local.tee" || branch?.op !== "br_on_non_null" || branch.depth !== 0) return;
  const fallback = op.body.slice(at + 1);
  if (fallback.length !== 5) return;
  return {
    fallback,
    countHit: (tick: Instr[]) =>
      op.body.splice(at, 0, localGet(cached.index), { op: "ref.is_null" }, { op: "i32.eqz" }, ifEmpty(tick)),
  };
}

// Count actual direct reads and calls into the original generic continuation.
// A match against V8 alone would also pass if every read missed its slot.
function observedReads(mod: WasmModule, directGet?: number) {
  const fused = mod.functions.findIndex((fn) => fn.name === "__bind_layout");
  const bind = directGet === undefined ? fused : mod.functions.findIndex((fn) => fn.name === "__bind_direct_layout");
  const generic = directGet ?? mod.functions.findIndex((fn) => fn.name === "__get_with_property_read_base");
  expect(bind).toBeGreaterThanOrEqual(0);
  expect(generic).toBeGreaterThanOrEqual(0);
  const calls = (op: Instr, target: number) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === target;
  const own = counter(mod, "ownHits");
  const inherited = counter(mod, "inheritedHits");
  let liveSlot = -1;
  for (const fn of mod.functions) {
    walkInstructionDag(fn.body, (op) => {
      const read = observedBoundRead(op);
      if (!read) return;
      const key = read.fallback[1];
      if (key?.op !== "global.get") return;
      // In the mixed fixture this.inherited stays fused while this.x and this.live are direct.
      if (read.fallback.some((item) => calls(item, fused < 0 ? bind : fused)) && literal(mod, key.index, "inherited"))
        read.countHit(inherited);
      if (!read.fallback.some((item) => calls(item, bind))) return;
      if (literal(mod, key.index, "peerValue")) throw new Error("Bound a Get with a different receiver");
      if (literal(mod, key.index, "x")) read.countHit(own);
      const slot = read.fallback[3];
      if (literal(mod, key.index, "live") && slot?.op === "i32.const") liveSlot = slot.value;
    });
  }
  // Isolate this.live so setter-only reads and misses can still take the ordinary path.
  expect(liveSlot).toBeGreaterThanOrEqual(0);
  const getter = mod.functions.findIndex((fn) => fn.name === "__call_fn_method_0");
  const find = mod.functions.findIndex((fn) => fn.name === "__ordinary_object_findOwn");
  const live = (id: string): Instr[] => [localGet(3), i32Const(liveSlot), { op: "i32.eq" }, ifEmpty(counter(mod, id))];
  const direct = live("liveGetters");
  const probes = live("liveProbes");
  const fallback = [...counter(mod, "fallbacks"), ...live("liveFallbacks")];
  function instrument(ops: Instr[]) {
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i]!;
      walkChildren(op, instrument);
      if (calls(op, getter)) ops.splice(i, 0, ...direct);
      if (calls(op, find)) ops.splice(i, 0, ...probes);
      if (calls(op, generic)) ops.splice(i, 0, ...fallback);
    }
  }
  instrument(mod.functions[bind]!.body);
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const exports = new WebAssembly.Instance(wasm).exports;
  (exports.__module_init as () => void)();
  const count = (id: string) => (exports[id] as WebAssembly.Global).value as number;
  return {
    own: count("ownHits"),
    inherited: count("inheritedHits"),
    fallbacks: count("fallbacks"),
    getters: count("liveGetters"),
    probes: count("liveProbes"),
    liveFallbacks: count("liveFallbacks"),
  };
}

async function run(source: string, propertyReadProfiling?: PropertyReadProfiling) {
  const expected = runInNewContext(`${source}\nout;`);
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileAfterRpc(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
      backend: "wasmgc",
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      fileName: "test.js",
      allowJs: true,
      scriptGoal: true,
      sourceMap: false,
      optimize: false,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
      ...(propertyReadProfiling && { propertyReadProfiling }),
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod);
    const init = instance.exports.__module_init as () => void;
    expect(() => init()).not.toThrow();
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing Wasm emission");
    return { captured, instance, digest: createHash("sha256").update(result.binary).digest("hex") };
  } finally {
    emission.mockRestore();
  }
}

// The large fixtures require at least 128 distinct static stores to select the layout. One build with its validation takes
// about 25 s of CPU time, and a busy machine gives a test a third of a core. The limit only has to catch a hang.
const layoutCompileTimeout = 300_000;

// Model an earlier proof that the bases in this object-only fixture need no normalization.
// Start before fusion so both the layout selection and the generated Wasm are exercised.
function directReads(
  mod: NeutralModule,
  slots: Parameters<typeof propertyReads.registerPropertyReadSlots>[1],
  mode: "bare" | "unused guards" | "mixed",
) {
  if (!("guard" in slots) || !slots.receiverLayout) throw new Error("Missing guarded read slots");
  const { get, guard, normalize, receiverLayout } = slots;
  const mixed = mode === "mixed";
  let different = 0;
  for (const fn of mod.functions) {
    const [, load, save] = fn.body;
    const seen = new WeakSet<NeutralInstr[]>();
    function lower(ops: NeutralInstr[]) {
      if (seen.has(ops)) return;
      seen.add(ops);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        walkChildren(op, lower);
        if (op.op !== "call" || physicalFunctionIndex(mod, op.funcIdx) !== get) continue;
        const test = ops[i - 4],
          key = ops[i - 2],
          receiver = ops[i - 1];
        if (key?.op !== "global.get" || receiver?.op !== "local.get") continue;
        if (mixed && literal(mod, key.index, "inherited")) continue;
        if (test?.op === "call" && physicalFunctionIndex(mod, test.funcIdx) === guard && ops[i - 3]?.op === "if") {
          ops.splice(i - 4, 2);
          i -= 2;
        }
        if (literal(mod, key.index, "peerValue")) {
          // Both objects inherit this getter. Search from a but pass b as its receiver.
          if (load?.op !== "call" || physicalFunctionIndex(mod, load.funcIdx) !== receiverLayout.receiver)
            throw new Error("Missing method receiver");
          if (save?.op !== "local.set" || save.index === receiver.index) throw new Error("Expected distinct locals");
          ops[i - 3] = localGet(save.index);
          different++;
        }
      }
    }
    lower(fn.body);
  }
  expect(different).toBe(1);
  if (mode === "bare") {
    // Since #8090 a constant-key store asks the guard too. The calls that are left ask a copy.
    const kept = mod.functions.push({ ...mod.functions[guard]!, name: "keptGuard" }) - 1;
    const seen = new WeakSet<NeutralInstr>();
    for (const fn of mod.functions)
      walkInstructionDag(fn.body, (op) => {
        if (op.op !== "call" || seen.has(op) || physicalFunctionIndex(mod, op.funcIdx) !== guard) return;
        seen.add(op);
        op.funcIdx = kept;
      });
    // Keep indices stable but make any dependency of a fused read on these helpers observable.
    for (const id of [guard, normalize]) mod.functions[id]!.body = [{ op: "unreachable" }];
  }
  propertyReads.registerPropertyReadSlots(mod.types, mode === "bare" ? { get, receiverLayout } : slots);
  const result = unpackModule<NeutralModule>(propertyReads.fusePropertyReads(mod, mod, inColumns, (packed) => packed));
  expect(result.functions.some((fn) => fn.name === "__bind_layout")).toBe(mixed);
  expect(result.functions.some((fn) => fn.name === "__get_with_property_read_base")).toBe(mixed);
  return observedReads(inGcForm(result), get);
}

it(
  "keeps receiver layouts for direct Get alone and alongside a guarded read",
  async () => {
    const registration = vi.spyOn(propertyReads, "registerPropertyReadSlots");
    const fusion = vi.spyOn(propertyReads, "fusePropertyReads");
    try {
      const peer = `
        Object.defineProperty(Object.prototype, "deepValue", {get: function() { return this === a; }});
        Object.defineProperty(C.prototype, "peerValue", {get: function() { return this === b; }});
        C.prototype.readPeer = function(peer) { note(this.deepValue); return peer.peerValue; };
        note(a.readPeer(b));
      `;
      await run(fixture(132, "C.prototype", false) + peer);
      const slots = registration.mock.calls.at(-1)?.[1];
      const closed = fusion.mock.calls.at(-1)?.[1];
      if (!closed || !slots) throw new Error("Missing pre-fusion module");
      for (const mode of ["bare", "unused guards", "mixed"] as const) {
        const reads = directReads(structuredClone(closed) as NeutralModule, slots, mode);
        expect(reads.own).toBeGreaterThan(0);
        expect(reads.inherited).toBeGreaterThan(0);
        expect(reads.fallbacks).toBeGreaterThan(0);
        expect(reads).toMatchObject({ getters: 7, probes: 6, liveFallbacks: 0 });
      }
    } finally {
      fusion.mockRestore();
      registration.mockRestore();
    }
  },
  layoutCompileTimeout,
);

it(
  "registers direct Get without a normalizer in a real Prepared presentation",
  async () => {
    const registration = vi.spyOn(propertyReads, "registerPropertyReadSlots");
    try {
      // String length needs its own path, so this read bypasses the common base selector.
      await run(`
        ${ORDINARY_INSTANCES}
        var out = 0;
        function C() {
          ${Array.from({ length: 132 }, (_, i) => `this.f${i} = ${i};`).join("\n")}
          this.length = 3;
          out = ${Array(8).fill("this.length").join(" + ")};
        }
        new C();
      `);
      const slots = registration.mock.calls.at(-1)?.[1];
      expect(slots?.receiverLayout?.recordsOnly).toBe(false);
      expect(slots).not.toHaveProperty("guard");
      expect(slots).not.toHaveProperty("normalize");
    } finally {
      registration.mockRestore();
    }
  },
  layoutCompileTimeout,
);

it(
  "reuses live descriptors across calls and invalidates hoisted slots during reentrant mutations",
  async () => {
    const result = observedReads(structuredClone((await run(fixture(132))).captured));
    expect(result.own).toBeGreaterThan(0);
    expect(result.inherited).toBeGreaterThan(0);
    expect(result.fallbacks).toBeGreaterThan(0);
    expect(result.getters).toBe(7); // Three inherited, three own (including re-entry), one throwing.
    expect(result.probes).toBe(6); // Two inherited bindings (two probes each) and two own bindings.
    expect(result.liveFallbacks).toBe(0);
  },
  layoutCompileTimeout,
);

it(
  "keeps the same method reads on the ordinary path for small prototypes",
  async () => {
    const { captured } = await run(fixture(132, "other"));
    expect(captured.functions.map((fn) => fn.name)).not.toContain("__bind_layout");
  },
  layoutCompileTimeout,
);

it("omits the layout and its miss path entirely when there are few static writes", async () => {
  const { captured: mod } = await run(fixture(0));
  expect(mod.functions.some(({ name }) => name === "__get_with_property_read_base")).toBe(true);
  expect(mod.functions.some(({ name }) => name === "__bind_layout" || name === "__retire_layout")).toBe(false);
});

it(
  "profiles remaining reads against the module with live receiver slots",
  async () => {
    const source =
      fixture(132) +
      `
    C.prototype.scale = function() { return this.x * 2; };
    function readOther(o) { return o.left; }
    function readFlag(o) { if (o.flag) return 1; return 0; }
    function numeric(o) { return +o.amount; }
    note(readFlag({flag:true})); note(numeric({amount:2}));
    var receiver = new C(7), input = {left:4}, total = 0;
    for (var j = 0; j < 512; j++) total += receiver.scale() + readOther(input);
    note(total);
    Object.defineProperty(input, "left", { get: function() { calls++; return receiver.readY(); } });
    note(readOther(input)); note(calls);
  `;
    const plain = await run(source);
    const training = await run(source, { mode: "instrument" });
    const profile = collectPropertyReadProfile(training.instance);
    expect(profile.moduleSha256).toBe(plain.digest);
    expect(profile.sites.some(([calls, hits]) => calls >= 512 && hits === 512)).toBe(true);
    const optimized = await run(source, { mode: "use", profile });
    expect(optimized.digest).not.toBe(plain.digest);
    for (const { captured } of [plain, training, optimized]) {
      expect(captured.functions.some((fn) => fn.name === "__test_literal_field")).toBe(true);
      expect(captured.functions.some((fn) => fn.name === "__read_literal_field")).toBe(true);
    }
    expect(Object.keys(optimized.instance.exports)).toEqual(Object.keys(plain.instance.exports));
    const reads = observedReads(structuredClone(optimized.captured));
    expect(reads.own).toBeGreaterThan(0);
    expect(reads.inherited).toBeGreaterThan(0);
  },
  3 * layoutCompileTimeout,
);

it(
  "keeps argument views separate from this and observes writes, reassignment and reentry",
  async () => {
    const { captured: mod } = await run(
      fixture(132) +
        `
        C.prototype.compare = function(first, second) {
          var alias = first;
          note(this.part.value); note(first.part.value); note(second.part.value);
          alias.part = {value: alias.x};
          note(this.part.value); note(first.part.value); note(second.part.value);
        };
        function swap(first, second) { note(first.part.value); if (first !== second) first = second; note(first.part.value); }
        var host = new C(1), left = new C(2), right = new C(3);
        host.part = {value:10}; left.part = {value:20}; right.part = {value:30};
        host.compare(left, right);
        Object.defineProperty(right, "part", {configurable: true, get: function() {
          note(this === right);
          delete this.part; this.part = {value:71};
          host.compare(this, left);
          return {value:41};
        }});
        host.compare(left, right);
        host.compare(host, right);
        swap(left, right);
        host.compare({part:{value:83},x:31},right);
      `,
    );

    // Only compare reads "part". Count actual fast returns separately for each base.
    const bind = mod.functions.findIndex((fn) => fn.name === "__bind_layout");
    const hits = new Map<number, Instr[]>();
    for (const fn of mod.functions) {
      walkInstructionDag(fn.body, (op) => {
        const read = observedBoundRead(op);
        if (!read) return;
        const [base, key, , , call] = read.fallback;
        if (base?.op !== "local.get" || key?.op !== "global.get" || !literal(mod, key.index, "part")) return;
        if (call?.op !== "call" || absoluteFuncIndex(mod, call.funcIdx) !== bind) return;
        const tick = hits.get(base.index) ?? counter(mod, "hit" + base.index);
        hits.set(base.index, tick);
        read.countHit(tick);
      });
    }
    expect(hits.size).toBe(3);
    const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
    const exports = new WebAssembly.Instance(wasm).exports;
    (exports.__module_init as () => void)();
    for (const index of hits.keys()) expect((exports["hit" + index] as WebAssembly.Global).value).toBeGreaterThan(0);
  },
  layoutCompileTimeout,
);

it(
  "tests the current own payload and resumes Get once on a miss",
  async () => {
    const { captured } = await run(
      fixture(132) +
        `
    function check(input) { if (input.flag) return "yes"; return "no"; }
    var subject = { flag: true };
    function change(next) { subject.flag = next; note(check(subject)); }
    note(check(subject));
    change(false); change(null); change(undefined); change(0); change(NaN);
    change(""); change("false"); change(1); change({}); change(true);
    for (var k = 0; k < 60; k++) subject["k" + k] = k;
    note(check(subject));
    delete subject.flag;
    note(check(subject));
    Object.defineProperty(subject, "flag", { configurable: true, get: function() {
      calls++; note(this === subject); delete this.flag; this.flag = false;
      note(check(this)); return "ok";
    }});
    note(check(subject)); note(calls);
    Object.defineProperty(subject, "flag", { get: function() { calls++; throw 919; }});
    try { check(subject); } catch (e) { note(e); }
    note(calls);
    try { check(null); } catch (e) { note(e instanceof TypeError); }
    try { check(undefined); } catch (e) { note(e instanceof TypeError); }

    function saved(input) {
      var value = input.payload;
      if (value) note("yes"); else note("no");
      note(1 / value); note(value === coercible);
    }
    function numeric(input) { return +input.amount; }
    var box = {payload: 1, amount: 1};
    var coercible = {valueOf: function() {
      calls++; note(this === coercible); box.payload = 5; box.amount = 7; return 4;
    }};
    function probe(v) {
      box.payload = v; saved(box);
      box.amount = v; note(1 / numeric(box));
    }
    probe(2); probe(-0); probe(NaN); probe(null); probe(coercible); note(calls);
    saved(box); note(1 / numeric(box));
    delete box.payload; saved(box);
    Object.defineProperty(box, "payload", { configurable: true, get: function() {
      calls++; note(this === box); delete this.payload; this.payload = 8; saved(this); return 2;
    }});
    saved(box); note(calls);
    Object.defineProperty(box, "amount", { get: function() { calls++; throw 818; }});
    try { numeric(box); } catch (e) { note(e); }
    note(calls);
  `,
    );
    const mod = structuredClone(captured);
    const reader = mod.functions.find((fn) => fn.name === "__test_literal_field")!;
    const fast = reader.body[0];
    if (fast?.op !== "block") throw new Error("Missing guarded field reader");
    const hits = counter(mod, "directBooleans");
    const misses = counter(mod, "fullGets");
    walkInstructionDag(fast.body, (op) => {
      if (op.op === "if" && op.then.some((step) => step.op === "struct.get")) op.then.unshift(...hits);
    });
    reader.body.splice(1, 0, ...misses);
    const values = mod.functions.find((fn) => fn.name === "__read_literal_field");
    const direct = values?.body[0];
    if (!values || direct?.op !== "block" || direct.body.at(-1)?.op !== "return")
      throw new Error("Missing guarded value return");
    // Distinguish the saved truth test from the number conversion. Either alone
    // could account for both branches of a single shared reader.
    const keys = ["payload", "amount"];
    for (const key of keys) {
      const index = mod.globals.findIndex((g, i) => g.init.at(-1)?.op === "struct.new" && literal(mod, i, key));
      const make = mod.globals[index]?.init.at(-1);
      if (make?.op !== "struct.new") throw new Error("Missing literal " + key);
      const tick = (path: string): Instr[] => [
        localGet(1),
        { op: "global.get", index },
        { op: "ref.cast", typeIdx: make.typeIdx },
        { op: "ref.eq" },
        ifEmpty(counter(mod, path + key)),
      ];
      direct.body.splice(-1, 0, ...tick("hit"));
      values.body.splice(1, 0, ...tick("miss"));
    }
    const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
    const exports = new WebAssembly.Instance(wasm).exports;
    (exports.__module_init as () => void)();
    expect((exports.directBooleans as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.fullGets as WebAssembly.Global).value).toBeGreaterThan(0);
    for (const key of keys) {
      expect((exports["hit" + key] as WebAssembly.Global).value, key).toBeGreaterThan(0);
      expect((exports["miss" + key] as WebAssembly.Global).value, key).toBeGreaterThan(0);
    }
  },
  layoutCompileTimeout,
);

it("tests live compact record fields and preserves the exact value for a nullable consumer", async () => {
  const { captured } = await run(
    fixture(132) +
      `
    function CompactEntry(n) { this.label = "new"; this.amount = n; this.done = false; }
    function createEntry(n) { return new CompactEntry(n); }
    function hasFlag(o) { if (o.flag) return "yes"; return "no"; }
    function nullableAmount(o) {
      var amount = o.amount;
      if (amount == null) return "missing";
      return amount;
    }
    function noteBoth(o) { note(hasFlag(o)); note(nullableAmount(o)); }
    var item = createEntry(7);
    item.a = 1; item.b = 2; item.c = 3; item.d = 4;
    item.flag = false; noteBoth(item);
    item.flag = true; noteBoth(item);
    item.flag = ""; item.amount = undefined; noteBoth(item);
    item.flag = "0"; item.amount = null; noteBoth(item);
    item.flag = NaN; item.amount = -0; note(1 / nullableAmount(item)); noteBoth(item);
    item.flag = {}; noteBoth(item);
    var inherited = createEntry(8); calls = 0;
    noteBoth(inherited);
    Object.defineProperty(CompactEntry.prototype, "flag", { configurable: true, get: function() {
      note(this === inherited); ++calls; return true;
    }});
    noteBoth(inherited); note(calls);
    Object.defineProperty(item, "flag", { configurable: true, get: function() {
      note(this === item); ++calls; this.amount = 105; return 0;
    }});
    noteBoth(item); note(calls);
    Object.defineProperty(item, "amount", { get: function() { ++calls; throw 47; } });
    try { nullableAmount(item); } catch (e) { note(e); }
    note(calls);
  `,
  );
  const tests = captured.functions.findIndex((fn) => fn.name === "__test_literal_field");
  const values = captured.functions.findIndex((fn) => fn.name === "__read_literal_field");
  expect(tests).toBeGreaterThanOrEqual(0);
  expect(values).toBeGreaterThanOrEqual(0);
  const invokes = (name: string, target: number) => {
    const fn = captured.functions.find((fn) => fn.name === name);
    if (!fn) throw new Error("Missing caller " + name);
    let found = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "call" && absoluteFuncIndex(captured, op.funcIdx) === target) found = true;
    });
    return found;
  };
  expect(invokes("hasFlag", tests)).toBe(true);
  expect(invokes("nullableAmount", values)).toBe(true);
  const mod = structuredClone(captured);
  const record = indexPhysicalTypes(mod.types).entries.find(({ definition }) => definition.name === "$CompactRecord");
  if (!record) throw new Error("Missing compact record type");
  const hits = counter(mod, "compactFieldTests");
  const parentAbsence = mod.functions.findIndex((fn) => fn.name === "__record_absent_on_parents");
  expect(parentAbsence).toBeGreaterThanOrEqual(0);
  const absences = counter(mod, "compactFieldAbsences");
  walkInstructionDag(mod.functions[tests]!.body, (op) => {
    if (op.op !== "if") return;
    if (op.then.some((step) => step.op === "struct.get" && step.typeIdx === record.typeIndex)) op.then.unshift(...hits);
    if (op.then.some((step) => step.op === "call" && absoluteFuncIndex(mod, step.funcIdx) === parentAbsence))
      op.then.splice(-2, 0, ...absences);
  });
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect((exports.compactFieldTests as WebAssembly.Global).value).toBeGreaterThanOrEqual(6);
  expect((exports.compactFieldAbsences as WebAssembly.Global).value).toBeGreaterThan(0);
}, 180_000);

it(
  "writes through a constant receiver field and shares the cold path after RHS mutations",
  async () => {
    const { captured } = await run(
      fixture(132) +
        `
    var target = new C(17), rhsCalls = 0;
    function rhs(o, n) {
      rhsCalls++;
      if (n === 23) delete o.x;
      return n;
    }
    C.prototype.writeOne = function(n) { this.x = rhs(this, n); };
    C.prototype.writeTwo = function(n) { this.x = rhs(this, n); };
    target.writeOne(21); target.writeTwo(22); note(target.x);
    Object.defineProperty(C.prototype, "x", {configurable: true, set: function(n) {
      note(this === target); note("parent"); note(n);
    }});
    target.writeOne(23);
    delete C.prototype.x;
    Object.defineProperty(target, "x", {configurable: true, set: function(n) {
      note("own"); note(n); throw 89;
    }});
    try { target.writeTwo(29); } catch (e) { note(e); }
    Object.defineProperty(target, "x", {value: 31, writable: false});
    try { target.writeOne(37); } catch (e) { note(e.name); }
    note(target.x); note(rhsCalls);
  `,
    );

    const mod = structuredClone(captured);
    const fields = indexPhysicalTypes(mod.types).entries.find(
      ({ definition }) => definition.name === "$ReceiverFields",
    );
    const shared = mod.functions.findIndex((fn) => fn.name === "__set_layout_own");
    const variants = mod.functions.filter((fn) => fn.name.startsWith("__set_layout_own_slot_"));
    expect(fields).toBeDefined();
    expect(shared).toBeGreaterThanOrEqual(0);
    expect(variants.length).toBeGreaterThan(0);
    const hits = counter(mod, "constantStoreHits");
    const misses = counter(mod, "constantStoreMisses");
    for (const fn of variants) {
      const guard = fn.body[0];
      const fallback = fn.body.at(-1);
      if (guard?.op !== "block" || fallback?.op !== "call") throw new Error("Missing guarded constant store");
      expect(guard.body).toContainEqual({
        op: "struct.get",
        typeIdx: fields!.typeIndex,
        fieldIdx: Number(fn.name.split("_").at(-1)),
      });
      expect(guard.body.at(-1)?.op).toBe("return");
      expect(absoluteFuncIndex(mod, fallback.funcIdx)).toBe(shared);
      guard.body.splice(-1, 0, ...hits);
      fn.body.splice(-1, 0, ...misses);
    }

    const wasm = new WebAssembly.Module(binaryEmitter.emitBinary(mod));
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports.constantStoreHits as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.constantStoreMisses as WebAssembly.Global).value).toBeGreaterThanOrEqual(3);
  },
  layoutCompileTimeout,
);
