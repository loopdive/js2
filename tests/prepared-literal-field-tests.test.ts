// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { fuseFieldTests } from "../src/backend/wasmgc/program/literal-field-tests.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import type { ValType } from "../src/ir/types.js";
import { BUILTIN_REALM_INITIALIZED } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { i32Const as n, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { rewriteChildren, walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

const global = (index: number): PlainInstr => ({ op: "global.get", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const make = (typeIdx: number): NeutralInstr => ({ op: "record.new", type: typeIdx });
const empty = { kind: "empty" } as const;
const any = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const field = (type: ValType) => ({ name: "field", type, mutable: false });
const saved = (): NeutralInstr[] => [global(0), n(54), call(0), set(2), get(2), call(1)];

function fixture(body: NeutralInstr[], mutable = false) {
  const mod = neutralModule();
  const [hashedString, boolean, propEntry, propMap, object, sentinel] = [0, 1, 2, 3, 4, 5] as const;
  const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  mod.types.push(
    { kind: "struct", name: "key", fields: Array.from({ length: 5 }, () => field(i32)) },
    { kind: "struct", name: "boolean", fields: [field(i32)] },
    { kind: "struct", name: "entry", fields: [field({ kind: "eqref" }), field(any), field(i32)] },
    { kind: "array", name: "map", element: nullable(propEntry), mutable: true },
    {
      kind: "struct",
      name: "object",
      fields: [field(any), field(nullable(propMap)), field(i32), field(i32), field(i32)],
    },
    { kind: "struct", name: "sentinel", fields: [field(i32), field(i32)] },
    { kind: "func", params: [any, nullable(hashedString), i32], results: [any] },
    { kind: "func", params: [any], results: [i32] },
    { kind: "func", params: [{ kind: "externref" }, i32], results: [i32] },
  );
  mod.globals.push(
    {
      name: "key",
      type: nullable(hashedString),
      mutable: false,
      init: [n(0), n(0), n(0), n(0), n(0), make(hashedString)],
    },
    { name: "state", type: i32, mutable: false, init: [n(BUILTIN_REALM_INITIALIZED)] },
    { name: "undef", type: nullable(sentinel), mutable, init: [n(1), n(0), make(sentinel)] },
    { name: "other", type: nullable(sentinel), mutable: false, init: [n(1), n(0), make(sentinel)] },
  );
  // A non-Boolean marker makes every invocation of the fallback observable.
  mod.functions.push(
    { name: "get", typeIdx: 6, locals: [], exported: false, body: [get(0)] },
    { name: "truth", typeIdx: 7, locals: [], exported: false, body: [n(7)] },
    { name: "check", typeIdx: 8, locals: [{ name: "tmp", type: any }], exported: true, body },
  );
  mod.exports.push(
    { name: "check", desc: { kind: "func", index: 2 } },
    { name: "undef", desc: { kind: "global", index: 2 } },
    { name: "other", desc: { kind: "global", index: 3 } },
  );
  const slots: NativeReceiverSlots = {
    hashedString,
    propEntry,
    propMap,
    object,
    state: 1,
    createWithPrototype: 0,
    findOwn: 0,
    initialize: 0,
    insert: 0,
    grow: 0,
    initializers: [],
    records: { create: 0, fresh: 0, initFunctions: [0], prototypeKey: 0, set: 0, undefinedGlobal: 2 },
  };
  return fuseFieldTests(mod, slots, { truth: 1, boolean }, 0, rewriteChildren, undefined);
}

it.each([true, false])("uses singleton identity only for an immutable undefined global (mutable %s)", (mutable) => {
  const mod = fixture(
    [
      { op: "object.null", type: COMPARABLE_OBJECT },
      global(0),
      get(0),
      { op: "value.to_object" },
      get(1),
      make(2),
      { op: "sequence.new_fixed", type: 3, length: 1 },
      n(1),
      n(0),
      n(0),
      make(4),
      ...saved(),
    ],
    mutable,
  );
  expect(mod.functions[2]!.body.slice(-4)).toEqual([global(0), { op: "object.as", type: 0 }, n(54), call(3)]);
  expect(mod.functions[3]!.name).toBe("__test_literal_field");
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  const check = exports.check as (value: unknown, bits: number) => number;
  const undef = (exports.undef as WebAssembly.Global).value;
  expect(check(undef, 0)).toBe(mutable ? 7 : 0);
  expect(check(undef, flags.accessor)).toBe(7);
  expect(check((exports.other as WebAssembly.Global).value, 0)).toBe(7);
  expect(check({}, 0)).toBe(7);
  expect(check(null, 0)).toBe(0);
});

it("retains a saved value read again through a loop backedge", () => {
  const mod = fixture([
    {
      op: "loop",
      blockType: empty,
      body: [
        get(2),
        { op: "drop" },
        { op: "object.null", type: COMPARABLE_OBJECT },
        ...saved(),
        { op: "br_if", depth: 0 },
      ],
    },
    n(0),
  ]);
  expect(mod.functions[3]!.name).toBe("__read_literal_field");
  const loop = mod.functions[2]!.body[0]!;
  expect(loop.op === "loop" && loop.body.slice(-4, -1)).toEqual([set(2), get(2), call(1)]);
});

it("counts both copies of a shared nested instruction buffer", () => {
  const child: NeutralInstr[] = [{ op: "object.null", type: COMPARABLE_OBJECT }, ...saved(), { op: "drop" }];
  const arm: NeutralInstr[] = [{ op: "block", blockType: empty, body: child }];
  const mod = fixture([n(1), { op: "if", blockType: empty, then: arm, else: arm }, n(0)]);
  let stores = 0;
  walkInstructions(mod.functions[2]!.body, (op) => {
    if (op.op === "local.set") stores++;
  });
  expect(stores).toBe(2);
  expect(mod.functions[3]!.name).toBe("__read_literal_field");
});
