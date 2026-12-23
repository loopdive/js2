// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { emitFalseFieldTests } from "../src/backend/wasmgc/program/literal-field-tests.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import type { ValType } from "../src/ir/types.js";
import { BUILTIN_REALM_INITIALIZED } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localSlotTable,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

it("accepts null and authentic interned false without trapping on other anyrefs", () => {
  const mod = neutralModule();
  const i32: ValType = { kind: "i32" };
  const any: ValType = { kind: "anyref" };
  const eq: ValType = { kind: "eqref" };
  const [string, boolean, propEntry, propMap, object, entry] = [0, 1, 2, 3, 4, 5] as const;
  const [key, falseGlobal, state] = [0, 1, 2] as const;
  const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  const field = (type: ValType) => ({ name: "field", type, mutable: false });
  const g = (index: number): PlainInstr => ({ op: "global.get", index });
  const make = (typeIdx: number): NeutralInstr => ({ op: "record.new", type: typeIdx });
  mod.types.push(
    { kind: "struct", fields: Array.from({ length: 5 }, () => field(i32)) },
    { kind: "struct", fields: [field(i32)] },
    { kind: "struct", fields: [field(eq), field(any), field(i32)] },
    { kind: "array", element: nullable(propEntry), mutable: true },
    { kind: "struct", fields: [field(any), field(nullable(propMap)), field(i32), field(i32), field(i32)] },
    { kind: "func", params: [{ kind: "externref" }, i32], results: [i32] },
  );
  mod.globals.push(
    {
      name: "key",
      type: { kind: "ref", typeIdx: string },
      mutable: false,
      init: [n(0), n(0), n(0), n(0), n(0), make(string)],
    },
    { name: "false", type: { kind: "ref", typeIdx: boolean }, mutable: false, init: [n(0), make(boolean)] },
    { name: "state", type: i32, mutable: false, init: [n(BUILTIN_REALM_INITIALIZED)] },
  );
  const { at, locals } = localSlotTable(2, {
    value: { name: "value", type: any },
    map: { name: "map", type: nullable(propMap) },
    cell: { name: "cell", type: nullable(propEntry) },
    key: { name: "key", type: nullable(string) },
  });
  const slots = { object, propEntry, propMap, hashedString: string, state } as NativeReceiverSlots;
  function fits(name: string, singleton?: number) {
    mod.exports.push({ name, desc: { kind: "func", index: mod.functions.length } });
    mod.functions.push({
      name,
      typeIdx: entry,
      exported: true,
      locals,
      body: [
        { op: "object.null", type: COMPARABLE_OBJECT },
        g(key),
        get(0),
        { op: "value.to_object" },
        get(1),
        make(propEntry),
        { op: "sequence.new_fixed", type: propMap, length: 1 },
        n(1),
        n(0),
        n(0),
        make(object),
        set(at.value),
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            ...emitFalseFieldTests(slots, { truth: 0, boolean, falseGlobal: singleton }, at, [key]),
            n(1),
            { op: "return" },
          ],
        },
        n(0),
      ],
    });
  }
  // Pass actual Wasm carriers and a foreign reference to the same guard.
  for (const [name, typeIdx, init] of [
    ["interned", boolean, [g(falseGlobal)]],
    ["otherFalse", boolean, [n(0), make(boolean)]],
    ["otherTrue", boolean, [n(1), make(boolean)]],
  ] as const) {
    mod.globals.push({ name, type: { kind: "ref", typeIdx }, mutable: false, init });
    mod.exports.push({ name, desc: { kind: "global", index: mod.globals.length - 1 } });
  }
  fits("identity", falseGlobal);
  fits("payload");
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  const identity = exports.identity as (value: unknown, bits: number) => number;
  const payload = exports.payload as (value: unknown, bits: number) => number;
  const [interned, distinct, truthy] = ["interned", "otherFalse", "otherTrue"].map(
    (name) => (exports[name] as WebAssembly.Global).value,
  );
  expect(identity(null, 0)).toBe(1);
  expect(identity(interned, 0)).toBe(1);
  expect(identity(distinct, 0)).toBe(0);
  expect(payload(distinct, 0)).toBe(1);
  for (const value of [truthy, {}]) expect(identity(value, 0)).toBe(0);
  for (const bits of [flags.accessor, flags.tombstone]) expect(identity(interned, bits)).toBe(0);
});
