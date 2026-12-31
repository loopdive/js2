// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { inlineBoundFieldTests } from "../src/backend/wasmgc/program/literal-field-tests.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { type WasmModule } from "../src/ir/types.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { forgetCode } from "../src/wasm/physical/code-columns.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  var out = "";
  function note(value) { out += "|" + value; }
  function read(o) { return o.foo; }
  note(read(new Number(1))); note(read(new Boolean(false))); note(read(new String("s")));
  function C(o) { this.options = o; }
  // The tests of fields are for programs with compact records; those with wide records read fields another way (#9685).
  function Small() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; }
  new Small();
  ${Array.from({ length: 132 }, (_, i) => `C.prototype.f${i} = ${i};`).join("\n")}
  C.prototype.touch = function() {
    note(this.f0); note(this.f1); note(this.f2); note(this.f3); note(this.f4); note(this.f5);
  };
  C.prototype.one = function() { if(this.options.foo) note("foo"); };
  C.prototype.two = function() { if(this.options.bar) note("bar"); };
  C.prototype.three = function() { if(this.options.baz) note("baz"); };
  var options = { foo: true, bar: undefined, baz: false }, host = new C(options);
  function probe() { host.one(); host.two(); host.three(); }
  host.touch(); probe(); probe();
  options.foo = null; options.bar = true; options.baz = "s"; probe();
  options.foo = 2; options.bar = ""; options.baz = false; probe();
  var parent = { bar: true }, child = Object.create(parent);
  child.foo = false; child.bar = false; child.baz = true; host.options = child; probe();
  delete child.bar; probe(); parent.bar = false; probe(); child.bar = true; probe();
  Object.defineProperty(child, "foo", { get: function() {
    note("leaf"); host.options = { foo: false, bar: false, baz: true }; return true;
  }});
  probe();
  Object.defineProperty(host.options, "bar", { get: function() { note("throw"); throw 42; }});
  try { probe(); } catch (e) { note(e); }
  Object.defineProperty(host, "options", { configurable: true, get: function() {
    note("root"); delete this.options; this.options = { foo: false, bar: true, baz: true };
    return { foo: true, bar: false, baz: false };
  }});
  probe(); probe();
`;

function observe(mod: WasmModule) {
  const predicate = mod.functions.findIndex((fn) => fn.name === "__test_literal_field");
  expect(predicate).toBeGreaterThanOrEqual(0);
  const hits = counter(mod, "hits"),
    misses = counter(mod, "misses");
  let sites = 0;
  for (const fn of mod.functions) {
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "block" || op.blockType.kind !== "val" || op.blockType.type.kind !== "i32") return;
      const slow = op.body.at(-1),
        fast = op.body[0];
      if (
        slow?.op !== "call" ||
        absoluteFuncIndex(mod, slow.funcIdx) !== predicate ||
        fast?.op !== "block" ||
        fast.blockType.kind !== "empty" ||
        fast.body.at(-1)?.op !== "br"
      )
        return;
      const payload = fast.body.findIndex((op, i) => op.op === "local.tee" && fast.body[i + 1]?.op === "ref.test");
      if (payload < 0) return;
      sites++;
      fast.body.splice(payload, 0, ...hits);
      op.body.splice(1, 0, ...misses);
    });
  }
  expect(sites).toBeGreaterThanOrEqual(3);
  expect(sites).toBeLessThanOrEqual(12);
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  const exports = new WebAssembly.Instance(wasm).exports;
  (exports.__module_init as () => void)();
  for (const name of ["hits", "misses"]) expect((exports[name] as WebAssembly.Global).value, name).toBeGreaterThan(0);
}

it("uses the evaluated root and only reads an exact live own data slot", async () => {
  const expected = runInNewContext(script + "\nout");
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;",
      runnerOptions(),
    );
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    observe(structuredClone(lastEmitted(emission)!));
  } finally {
    emission.mockRestore();
  }
}, 120_000);

it("uses the same rooted-field budget for direct and checked forwarded reads", () => {
  const mod = neutralModule();
  const anyref = { kind: "anyref" } as const;
  const i32 = { kind: "i32" } as const;
  const result = { kind: "val", type: anyref } as const;
  const slots: NativeReceiverSlots = {
    object: 1,
    propMap: 2,
    propEntry: 3,
    hashedString: 4,
    state: 4,
    receiver: 0,
    initialize: 0,
    createWithPrototype: 0,
    findOwn: 0,
    insert: 0,
    grow: 0,
    initializers: [],
    fieldTest: { boolean: 5, truth: 2 },
  };
  const [binder, predicate] = [0, 1];
  const global = (index: number): PlainInstr => ({ op: "global.get", index });
  const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
  const root: NeutralInstr[] = [
    get(1),
    n(0),
    { op: "sequence.get", type: slots.propMap },
    { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
    tee(2),
    { op: "object.is_null" },
    { op: "if", blockType: result, then: [get(0), global(0), n(0), n(0), call(binder)], else: [get(2)] },
  ];
  const checked: NeutralInstr = { op: "if", blockType: result, then: root, else: [get(3), tee(2)] };
  const site = (key: number, producer: NeutralInstr[]): NeutralInstr[] => [
    ...producer,
    set(4),
    get(4),
    global(key),
    { op: "object.as", type: slots.hashedString },
    n(7),
    call(predicate),
    { op: "drop" },
  ];
  mod.types.push({ kind: "func", params: [], results: [i32] });
  for (let i = 0; i < 4; i++)
    mod.globals.push({
      name: "key" + i,
      type: anyref,
      mutable: false,
      init: [{ op: "record.new", type: slots.hashedString }],
    });
  for (const [i, body] of [
    [],
    [],
    site(1, root),
    site(2, root),
    site(3, [get(3), { op: "object.is_null" }, checked]),
  ].entries())
    mod.functions.push({ name: "fn" + i, typeIdx: 0, locals: [], exported: false, body });
  const lowered = inlineBoundFieldTests(mod, slots, binder, predicate);
  expect(lowered.functions.slice(2).map((fn) => fn.locals.length)).toEqual([4, 4, 4]);
  const carry = lowered.functions[4]!.body[2];
  expect(carry).toEqual(checked);
  expect(lowered.functions[4]!.body[3]).toEqual(set(4));
  // Without an exact carried value this root has only two distinct keys and
  // does not qualify for expansion, even for the ordinary bound reads.
  checked.else![0] = get(4);
  forgetCode();
  expect(inlineBoundFieldTests(mod, slots, binder, predicate)).toBe(mod);
});
