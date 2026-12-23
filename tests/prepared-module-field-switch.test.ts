// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeModuleSwitches } from "../src/backend/wasmgc/program/module-field-switch.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import type { ValType } from "../src/ir/types.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { rewriteChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const object = 0,
  propEntry = 1,
  propMap = 2;
const vector = 3,
  binder = 0,
  identity = 1,
  main = 2;
const subject = 0,
  owner = 1,
  scratch = 2,
  compared = 3,
  selected = 4;
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });

function fixture(mode: "alias" | "late miss" | "late null" | "mutated" | "primitive", temporary = scratch) {
  const mod = neutralModule();
  const fn = (name: string, typeIdx: number, body: NeutralInstr[], locals: ValType[] = []) => ({
    name,
    typeIdx,
    body,
    locals: locals.map((type, i) => ({ name: "value" + i, type })),
    exported: false,
  });
  mod.types.push(
    { kind: "struct", fields: [{ type: i32, mutable: false }] },
    {
      kind: "struct",
      fields: Array.from({ length: PROP_ENTRY_FIELD.value + 1 }, () => ({ type: anyref, mutable: true })),
    },
    { kind: "array", element: { kind: "ref", typeIdx: propEntry }, mutable: false },
    { kind: "func", params: [anyref, anyref, i32, i32], results: [anyref] },
    { kind: "func", params: [anyref, anyref], results: [i32] },
    { kind: "func", params: [anyref], results: [i32] },
    { kind: "func", params: [], results: [i32] },
  );
  for (const [index, name] of ["moduleOwner", "matched", "other"].entries()) {
    mod.globals.push({
      name,
      type: { kind: "ref", typeIdx: object },
      mutable: false,
      init: [n(index), { op: "record.new", type: object }],
    });
  }
  const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
  const primitive: NeutralInstr[] = [n(7), { op: "integer.box" }];
  const payloads = [
    global(2),
    mode === "late miss" ? nil : global(mode === "late null" ? 2 : 1),
    global(mode === "late null" || mode === "late miss" ? 2 : 1),
    global(2),
    global(2),
    mode === "late null" ? nil : global(2),
  ];
  const cells = payloads.flatMap((payload, i): NeutralInstr[] => [
    ...Array.from({ length: PROP_ENTRY_FIELD.value }, () => nil),
    ...(mode === "primitive" && i === 3 ? primitive : [payload]),
    { op: "record.new", type: propEntry },
  ]);
  mod.globals.push(
    {
      name: "cells",
      type: { kind: "ref", typeIdx: propMap },
      mutable: false,
      init: [...cells, { op: "sequence.new_fixed", type: propMap, length: payloads.length }],
    },
    { name: "getterCalls", type: i32, mutable: true, init: [n(0)] },
  );
  mod.exports.push({ name: "getterCalls", desc: { kind: "global", index: 4 } });
  const point = (slot: number): NeutralInstr[] => [global(vector), n(slot), { op: "sequence.get", type: propMap }];
  const update = (slot: number): NeutralInstr[] => [
    ...point(slot),
    global(1),
    { op: "record.set", type: propEntry, field: PROP_ENTRY_FIELD.value },
  ];
  mod.functions.push(
    fn("bind", 3, [global(4), n(1), { op: "i32.add" }, { op: "global.set", index: 4 }, ...update(2), global(2)]),
    fn("compare", 4, [
      get(0),
      { op: "object.as", type: COMPARABLE_OBJECT },
      get(1),
      { op: "object.as", type: COMPARABLE_OBJECT },
      { op: "object.same" },
    ]),
  );
  let chain: NeutralInstr[] = [];
  for (let slot = payloads.length - 1; slot >= 0; slot--) {
    const read: NeutralInstr[] = [
      ...point(slot),
      { op: "record.get", type: propEntry, field: PROP_ENTRY_FIELD.value },
      { op: "local.tee", index: temporary },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "val", type: anyref },
        then: [get(owner), global(2), n(0), n(slot), call(binder)],
        else: [get(temporary)],
      },
    ];
    chain = [
      global(0),
      set(owner),
      ...(slot === 0 ? [get(subject), ...read] : [...read, set(compared), get(subject), get(compared)]),
      call(identity),
      { op: "if", blockType: empty, then: [n(slot), set(selected)], ...(chain.length ? { else: chain } : {}) },
    ];
  }
  mod.functions.push(
    fn(
      "select",
      5,
      [
        n(-1),
        set(selected),
        ...chain,
        // Preserve the last successfully read scratch and the case number.
        get(selected),
        n(2),
        { op: "i32.mul" },
        get(scratch),
        { op: "object.is_null" },
        { op: "i32.add" },
      ],
      [anyref, anyref, anyref, i32],
    ),
  );
  mod.functions.push(
    fn("run", 6, [
      ...(mode === "mutated" ? update(0) : []),
      ...(mode === "primitive" ? primitive : [global(1)]),
      call(main),
    ]),
  );
  mod.exports.push({ name: "run", desc: { kind: "func", index: main + 1 } });
  return mod;
}

function specialize(mod: ReturnType<typeof fixture>) {
  return specializeModuleSwitches(
    mod,
    { object, propEntry, propMap } as NativeReceiverSlots,
    vector,
    6,
    binder,
    identity,
    new Set([main]),
    rewriteChildren,
  );
}

function run(mod: ReturnType<typeof fixture>) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod)));
  return [(exports.run as () => number)(), Number((exports.getterCalls as WebAssembly.Global).value)];
}

it.each([
  ["alias", [2, 0]],
  ["late miss", [4, 1]],
  ["late null", [-1, 1]],
  ["mutated", [0, 0]],
  ["primitive", [6, 0]],
] as const)("preserves ordered module field switch behavior for %s", (mode, expected) => {
  const original = fixture(mode);
  const optimized = specialize(original);
  const choice = optimized.functions[main]!.body[2];
  if (choice?.op !== "block" || choice.body[0]?.op !== "block") throw Error("No module switch fast path");
  let comparisons = 0,
    calls = 0;
  walkInstructionDag(choice.body[0].body, (op) => {
    if (op.op === "object.same") comparisons++;
    if (op.op === "call") calls++;
  });
  const fast = choice.body[0].body;
  expect(fast.filter((op) => op.op === "object.is" && op.type === object)).toHaveLength(1);
  expect(fast.filter((op) => op.op === "object.is" && op.type === COMPARABLE_OBJECT)).toHaveLength(6);
  expect(fast.some((op) => op.op === "object.as" && !op.nullable)).toBe(false);
  expect(comparisons).toBe(6);
  expect(calls).toBe(0);
  expect(run(original)).toEqual(expected);
  expect(run(optimized)).toEqual(expected);
});

it("leaves a chain unchanged when the module read can overwrite the subject", () => {
  const original = fixture("alias", subject);
  expect(specialize(original).functions[main]).toBe(original.functions[main]);
});

it("compares i31 against one object witness, but resumes on null and external references", () => {
  const input = fixture("alias");
  const runner = input.functions[main + 1]!;
  runner.typeIdx = 5;
  runner.body.unshift(global(vector), n(0), { op: "sequence.get", type: propMap }, get(0), {
    op: "record.set",
    type: propEntry,
    field: PROP_ENTRY_FIELD.value,
  });
  input.functions[identity]!.body.unshift(
    get(1),
    { op: "object.is", type: COMPARABLE_OBJECT },
    { op: "i32.eqz" },
    { op: "if", blockType: empty, then: [n(0), { op: "return" }] },
  );
  for (const [argument, expectedCalls, expectedReads] of [
    [7, 0, 0],
    [{}, 2, 0],
    [null, 2, 1],
  ] as const) {
    const mod = specialize(structuredClone(input));
    // Count only dynamic fallbacks, after the optimizer has run.
    const count = mod.globals.push({ name: "comparisons", type: i32, mutable: true, init: [n(0)] }) - 1;
    mod.exports.push({ name: "comparisons", desc: { kind: "global", index: count } });
    mod.functions[identity]!.body.unshift(global(count), n(1), { op: "i32.add" }, { op: "global.set", index: count });
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod)));
    expect((exports.run as (x: unknown) => number)(argument)).toBe(2);
    expect((exports.comparisons as WebAssembly.Global).value).toBe(expectedCalls);
    expect((exports.getterCalls as WebAssembly.Global).value).toBe(expectedReads);
  }
});

it("rejects an otherwise identical switch with an unregistered comparator", () => {
  const input = fixture("alias");
  const other = input.functions.push({ ...input.functions[identity]!, name: "other" }) - 1;
  walkInstructionDag(input.functions[main]!.body, (op) => {
    if (op.op === "call" && op.funcIdx === identity) op.funcIdx = other;
  });
  expect(specialize(input).functions[main]).toBe(input.functions[main]);
});
