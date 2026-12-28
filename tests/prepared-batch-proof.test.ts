// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { combineBoundStores } from "../src/backend/wasmgc/program/bound-store-regions.js";
import type { NestedReceiverPlan } from "../src/backend/wasmgc/program/nested-receiver-fields.js";
import { lowerReceiverFieldStorage } from "../src/backend/wasmgc/program/receiver-field-storage.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import {
  globalGet,
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectAs,
  objectNull,
  recordGet,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { rowsOf, seek, siteAt } from "../src/wasm/physical/code-columns.js";
import { neutralModule, nullable } from "./helpers/neutral-programs.js";

const any = { kind: "anyref" } as const;
const nil = { op: "object.is_null" } as const;
const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const choice = (then: NeutralInstr[], saved: number): NeutralInstr => ({
  op: "if",
  blockType: { kind: "val", type: any },
  then,
  else: [get(saved)],
});
const result = (saved: number): NeutralInstr[] => [set(saved), get(saved), nil, choice([get(saved)], saved)];
const view = 1,
  entry = 2,
  size = 12;
const slots: NativeReceiverSlots = {
  object: 3,
  propEntry: entry,
  hashedString: 4,
  propMap: 5,
  viewMap: view,
  viewSize: size,
  fieldTest: { truth: 4, boolean: 6, falseGlobal: 7 },
  state: 8,
  initialize: 0,
  createWithPrototype: 0,
  findOwn: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};

// A bound copy, a predicate on a nested field, and a pair of assignments.
function producer() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [any, any, any, nullable(view)], results: [] },
    { kind: "array", name: "view", element: nullable(entry), mutable: true },
  );
  for (let i = 0; i < 6; i++)
    mod.globals.push({
      name: "key" + i,
      type: any,
      mutable: false,
      init: [
        n(1),
        n(0),
        n(65 + i),
        { op: "sequence.new_fixed", type: 7, length: 1 },
        n(1),
        n(0),
        objectNull(7),
        objectNull(7),
        objectNull(7),
        { op: "record.new", type: slots.hashedString },
      ],
    });
  const sentinel =
    mod.globals.push({
      name: "sentinel",
      type: { kind: "ref", typeIdx: entry },
      mutable: false,
      init: [{ op: "record.new", type: entry }],
    }) - 1;
  mod.globals.push(
    { name: "boxedFalse", type: any, mutable: false, init: [{ op: "record.new", type: 6 }] },
    { name: "state", type: { kind: "i32" }, mutable: true, init: [n(0)] },
  );
  for (let i = 0; i < 5; i++) mod.functions.push({ name: "fn" + i, typeIdx: 0, exported: false, locals: [], body: [] });
  mod.functions[0]!.locals = Array.from({ length: 5 }, (_, i) => ({ name: "temp" + i, type: any }));
  mod.functions[0]!.body = [
    get(0),
    call(1),
    ...result(4),
    { op: "drop" },
    get(3),
    n(4),
    { op: "sequence.get", type: view },
    recordGet(entry, PROP_ENTRY_FIELD.value),
    tee(5),
    nil,
    choice([get(0), globalGet(4), n(0), n(4), call(3)], 5),
    set(6),
    get(6),
    globalGet(5),
    objectAs(slots.hashedString),
    n(0),
    call(4),
    { op: "if", blockType: { kind: "empty" }, then: [] },
    get(0),
    get(1),
    get(2),
    call(2),
    ...result(7),
    set(8),
  ];
  const nestedPlan: NestedReceiverPlan = {
    root: 4,
    rootSlot: 4,
    marker: 6,
    fields: new Map([[5, 5]]),
    fused: 0,
    owner: { object: slots.object, marker: 6, guards: new WeakMap(), stores: new WeakMap() },
  };
  combineBoundStores(mod, slots, {
    storeMarker: 7,
    storeOwner: { marker: 7, active: true, guards: new WeakMap() },
    nestedPlan,
    receiverType: 8,
    field: 0,
    copies: new Map([[1, [0, 1]]]),
    pairs: new Map([[2, [2, 3]]]),
    ownSlot: (key) => key,
    binder: 3,
    predicate: 4,
  });
  const store = nestedPlan.proof?.store;
  if (!store) throw Error("missing batch proof");
  return { mod, store, sentinel };
}

it("projects late descriptor checks even after a call search indexed the publishing function", () => {
  const { mod, store, sentinel } = producer();
  const reads = seek(["sequence.get"]);
  const original = mod.functions[0]!.body;
  // Context dispatch indexes the entire producer before a consumer can extend its proof.
  rowsOf(original, seek(["record.new", "call"]));
  const count = rowsOf(original, reads).length;
  expect(store.includeWrite(8, 1)).toBe(true);
  const extended = mod.functions[0]!.body;
  expect(extended).not.toBe(original);
  expect(rowsOf(original, reads)).toHaveLength(count);
  expect(rowsOf(extended, reads)).toHaveLength(count + 1);
  expect(store.includeWrite(9, 1)).toBe(true);
  expect(rowsOf(extended, reads)).toHaveLength(count + 1);
  expect(rowsOf(mod.functions[0]!.body, reads)).toHaveLength(count + 2);
  const lowered = lowerReceiverFieldStorage(mod, view, sentinel, size);
  expect(lowered.types[view]?.kind).toBe("struct");
  const body = lowered.functions[0]!.body;
  walkInstructionDag(body, (op) => {
    if (op.op === "sequence.get") expect(op.type).not.toBe(view);
  });
  const publications = rowsOf(body, seek(["global.set"]))
    .map(siteAt)
    .filter(({ op }) => op.op === "global.set" && op.index === store.owner);
  expect(publications).toHaveLength(1);
  const { ops, i } = publications[0]!;
  expect(ops.slice(0, i).filter((op) => op.op === "record.get" && op.type === view)).toEqual([
    recordGet(view, 9),
    recordGet(view, 8),
  ]);
});

it("declines self-consumption, repeated or out-of-range slots and a replaced producer", () => {
  const { mod, store } = producer();
  const fn = mod.functions[0]!;
  expect(store.includeWrite(8, 0)).toBe(false);
  expect(store.includeWrite(1, 1)).toBe(false);
  expect(store.includeWrite(size, 1)).toBe(false);
  expect(mod.functions[0]).toBe(fn);
  mod.functions[0] = { ...fn, body: structuredClone(fn.body) };
  expect(store.includeWrite(8, 1)).toBe(false);
  expect(store.slots.has(8)).toBe(false);
});
