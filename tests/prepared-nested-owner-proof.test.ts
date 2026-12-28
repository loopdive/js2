// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { projectClosedEqref } from "../src/backend/wasmgc/program/closed-eqref.js";
import { nestedFalseFields, type NestedReceiverPlan } from "../src/backend/wasmgc/program/nested-receiver-fields.js";
import { lowerReceiverFieldStorage } from "../src/backend/wasmgc/program/receiver-field-storage.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { i32Const as n, ifEmpty, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, onColumns } from "./helpers/neutral-programs.js";

const object = 0,
  entry = 1,
  view = 2,
  count = 3,
  marker = 0;
const sentinel = 0,
  storage = 1,
  first = 2,
  second = 3;
const i32 = { kind: "i32" } as const;
const any = { kind: "anyref" } as const;
const ref = (typeIdx: number) => ({ kind: "ref_null", typeIdx }) as const;
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
const matches = (mode: number): NeutralInstr[] => [get(0), n(mode), { op: "i32.eq" }];

function fixture(typed: boolean) {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", fields: Array.from({ length: OBJECT_FIELD.flags + 1 }, () => ({ type: i32, mutable: true })) },
    { kind: "struct", fields: [any, any, i32, i32, any, any].map((type) => ({ type, mutable: true })) },
    { kind: "array", element: ref(entry), mutable: true },
    { kind: "func", params: [ref(view), any], results: [] },
    { kind: "func", params: [ref(view), any], results: [i32] },
    { kind: "func", params: [i32], results: [i32] },
  );
  const objectInit: NeutralInstr[] = [
    ...Array.from({ length: OBJECT_FIELD.flags + 1 }, () => n(0)),
    { op: "record.new", type: object },
  ];
  mod.globals.push(
    {
      name: "sentinel",
      type: { kind: "ref", typeIdx: entry },
      mutable: false,
      init: [nil, nil, n(128), n(0), nil, nil, { op: "record.new", type: entry }],
    },
    {
      name: "layout",
      type: { kind: "ref", typeIdx: view },
      mutable: false,
      init: [global(sentinel), n(count), { op: "sequence.new", type: view }],
    },
    { name: "first", type: { kind: "ref", typeIdx: object }, mutable: false, init: [...objectInit] },
    { name: "second", type: { kind: "ref", typeIdx: object }, mutable: false, init: [...objectInit] },
  );
  const plan: NestedReceiverPlan = {
    root: 0,
    rootSlot: 2,
    marker,
    fields: new Map([[0, 1]]),
    fused: 0,
    owner: { marker, object, stores: new WeakMap(), guards: new WeakMap() },
  };
  const slots = { object, propEntry: entry, propMap: view } as NativeReceiverSlots;
  const nested = nestedFalseFields(slots, plan, 0, plan.rootSlot, [0], { value: 1, cell: 0 });
  if (!nested) throw new Error("Missing nested proof");
  const publish: NeutralInstr[] = [
    nil,
    get(1),
    n(128),
    n(0),
    nil,
    nil,
    { op: "record.new", type: entry },
    set(2),
    get(0),
    n(marker),
    get(2),
    { op: "sequence.set", type: view },
  ];
  plan.owner.stores.set(publish.at(-1)!, publish);
  const clear: NeutralInstr[] = [
    global(storage),
    n(0),
    global(sentinel),
    n(count),
    { op: "sequence.fill", type: view },
  ];
  const setFlags = (flags: number): NeutralInstr[] => [
    global(first),
    n(flags),
    { op: "record.set", type: object, field: OBJECT_FIELD.flags },
  ];
  mod.functions.push(
    {
      name: "publish",
      typeIdx: 3,
      exported: false,
      locals: [{ name: "cell", type: ref(entry) }],
      body: [get(1), { op: "object.is", type: object }, ifEmpty(publish)],
    },
    {
      name: "check",
      typeIdx: 4,
      exported: false,
      locals: [],
      body: [block([...nested.guard, n(1), { op: "return" }]), n(0)],
    },
    {
      name: "probe",
      typeIdx: 5,
      exported: true,
      locals: [{ name: "owner", type: any }],
      body: [
        ...clear,
        ...setFlags(0),
        ...matches(1),
        { op: "i32.eqz" },
        ifEmpty([global(storage), global(first), call(0)]),
        global(first),
        set(1),
        ...matches(2),
        ifEmpty([global(second), set(1)]),
        ...matches(3),
        ifEmpty(setFlags(4)),
        ...matches(4),
        ifEmpty(clear),
        ...matches(5),
        ifEmpty([n(1), { op: "integer.box" }, set(1)]),
        ...matches(6),
        ifEmpty([nil, set(1)]),
        ...matches(7),
        ifEmpty([global(storage), global(second), call(0), global(second), set(1)]),
        global(storage),
        get(1),
        call(1),
      ],
    },
  );
  mod.exports.push({ name: "probe", desc: { kind: "func", index: 2 } });
  return onColumns(
    projectClosedEqref,
    lowerReceiverFieldStorage(mod, view, sentinel, count, undefined, 1, typed ? plan.owner : undefined),
  );
}

it.each([false, true])("uses live typed owner identity without mistaking a retired marker for null (%s)", (typed) => {
  const mod = fixture(typed);
  const objectChecks: NeutralInstr[] = [];
  walkInstructionDag(mod.functions[1]!.body, (op) => {
    if ((op.op === "object.is" || op.op === "object.as") && op.type === object) objectChecks.push(op);
  });
  expect(objectChecks.length).toBe(typed ? 0 : 4);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod)));
  const probe = exports.probe as (mode: number) => number;
  expect([0, 1, 2, 3, 4, 5, 6, 7].map(probe)).toEqual([1, 0, 0, 0, 0, 0, 0, 1]);
});
