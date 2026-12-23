// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeContextFields } from "../src/backend/wasmgc/program/context-fields.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const branch = (type: typeof anyref | typeof i32, then: NeutralInstr[], alternate: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "val", type },
  then,
  else: alternate,
});
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const nil = { op: "object.is_null" } as const;
const slots: NativeReceiverSlots = {
  object: 1,
  propMap: 2,
  propEntry: 3,
  hashedString: 4,
  fieldTest: { truth: 3, boolean: 5 },
  state: 7,
  receiver: 0,
  initialize: 0,
  createWithPrototype: 0,
  findOwn: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};
const resources = {
  slots,
  fused: 1,
  identity: 2,
  undefinedGlobal: 0,
  closure: 6,
  owner: 7,
  resolved: 6,
  readers: { predicate: 4, value: 5 },
  moduleBinder: 6,
  ownSetter: 7,
};

function fixture() {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [], results: [anyref] });
  const globals = Array.from({ length: 8 }, (_, i) => ({
    name: "key" + i,
    type: anyref,
    mutable: false,
    init: [{ op: "record.new" as const, type: slots.hashedString }],
  }));
  mod.globals.push(
    ...globals.slice(0, 6),
    {
      name: "module",
      type: { kind: "ref", typeIdx: slots.propMap },
      mutable: false,
      init: [global(0), n(1), { op: "sequence.new", type: slots.propMap }],
    },
    ...globals.slice(7),
  );
  for (let i = 0; i < 10; i++)
    mod.functions.push({
      name: "f" + i,
      typeIdx: 0,
      exported: false,
      locals: Array.from({ length: 12 }, (_, j) => ({ name: "v" + j, type: anyref })),
      body: [],
    });
  const compare: NeutralInstr[] = [
    global(1),
    set(3),
    global(6),
    n(0),
    { op: "sequence.get", type: slots.propMap },
    { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
    tee(4),
    nil,
    branch(anyref, [get(3), global(2), n(1), n(0), call(6)], [get(4)]),
    set(5),
    get(1),
    get(5),
    call(2),
  ];
  const callback: NeutralInstr[] = [call(9), { op: "drop" }];
  const store: NeutralInstr[] = [
    global(5),
    set(8),
    get(0),
    global(4),
    n(1),
    call(1),
    set(9),
    {
      op: "block",
      blockType: empty,
      body: [get(10), get(8), get(9), get(10), global(5), cast(slots.hashedString), n(0), call(7), { op: "drop" }],
    },
  ];
  const callbackTest: NeutralInstr[] = [
    get(0),
    global(3),
    cast(slots.hashedString),
    n(1),
    call(5),
    tee(6),
    set(7),
    get(6),
    call(3),
    { op: "if", blockType: empty, then: callback, else: store },
  ];
  mod.functions[8]!.body = [
    get(0),
    global(2),
    cast(slots.hashedString),
    n(1),
    call(4),
    set(2),
    get(2),
    branch(i32, compare, [get(2)]),
    { op: "if", blockType: empty, then: [], else: callbackTest },
  ];
  return { mod, compare, callback, store, callbackTest };
}

it("shares the property table and callback continuation while retaining all originals on miss", () => {
  const { mod, callback } = fixture();
  specializeContextFields(mod, [8], resources);
  expect(mod.functions[8]!.locals.some(({ name }) => name === "contextFieldMode")).toBe(true);
  let liveCallbackArms = 0,
    descriptorStores = 0,
    tables = 0;
  let originalRead = 0,
    originalSet = 0;
  walkInstructionDag(mod.functions[8]!.body, (op) => {
    if (op.op === "if" && op.then === callback) liveCallbackArms++;
    if (op.op === "record.set" && op.type === slots.propEntry) descriptorStores++;
    if (op.op === "sequence.length") tables++;
    if (op.op === "call" && op.funcIdx === 1) originalRead++;
    if (op.op === "call" && op.funcIdx === resources.ownSetter) originalSet++;
  });
  expect([tables, descriptorStores, liveCallbackArms, originalRead, originalSet]).toEqual([1, 1, 1, 1, 1]);
});

it("rejects aliases, out-of-bounds slots and nonliteral keys before moving reads", () => {
  for (const change of ["previous", "scratch", "callback", "destination", "slot", "literal"] as const) {
    const { mod, compare, callbackTest, store } = fixture();
    if (change === "previous") compare[10] = get(4);
    if (change === "scratch") {
      callbackTest[5] = tee(0);
      callbackTest[7] = get(0);
    }
    if (change === "callback") callbackTest[6] = set(0);
    if (change === "destination") store[1] = set(0);
    if (change === "slot") mod.globals[6]!.init[1] = n(0);
    if (change === "literal") mod.globals[4]!.init = [{ op: "object.null", type: COMPARABLE_OBJECT }];
    const original = mod.functions[8]!.body;
    specializeContextFields(mod, [8], resources);
    expect(mod.functions[8]!.body).toBe(original);
  }
});
