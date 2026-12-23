// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { predicateFlow } from "../src/backend/wasmgc/program/predicate-flow.js";
import { createEmptyModule, type Instr, type ValType } from "../src/ir/types.js";
import type { WasmFunction } from "../src/wasm/model/module-records.js";

const ref: ValType = { kind: "anyref" },
  bit: ValType = { kind: "i32" };
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });
const check = call(0),
  box = call(1),
  method = call(2);
const drop: Instr = { op: "drop" },
  zero: Instr = { op: "i32.const", value: 0 };
const choice = (yes: Instr[], no: Instr[]): Instr => ({
  op: "if",
  blockType: { kind: "val", type: ref },
  then: yes,
  else: no,
});

function apply(body: Instr[]) {
  const mod = createEmptyModule();
  for (const name of ["truth", "box", "method"])
    mod.functions.push({ name, typeIdx: 0, locals: [], body: [], exported: false });
  const fn: WasmFunction = {
    name: "caller",
    typeIdx: 0,
    locals: [
      { type: ref, name: "hit" },
      { type: ref, name: "spill" },
    ],
    body,
    exported: false,
  };
  return predicateFlow(mod, { check: 0, box: 1 }, (op) => op === method)(fn, 1);
}

it("keeps a shared arm as a JS value outside the condition and checks the other arm once", () => {
  const shared = [method, set(2), get(2)];
  const result = apply([zero, choice(shared, [get(0)]), set(1), get(1), check, drop, zero, choice(shared, [get(0)])]);
  expect(result.locals[0]?.type).toEqual(bit);
  expect(result.body).toEqual([
    zero,
    { op: "if", blockType: { kind: "val", type: bit }, then: [method, check], else: [get(0), check] },
    set(1),
    get(1),
    drop,
    zero,
    choice([method], [get(0)]),
  ]);
  expect(shared).toEqual([method, set(2), get(2)]);
});

it("checks loop-carried assignments and normalizes nonzero boxed bits", () => {
  const body: Instr[] = [
    get(1),
    check,
    drop,
    method,
    set(1),
    { op: "i32.const", value: -9 },
    box,
    set(1),
    { op: "br", depth: 0 },
  ];
  const result = apply([{ op: "loop", blockType: { kind: "empty" }, body }]);
  expect(result.locals[0]?.type).toEqual(bit);
  expect(result.body[0]).toMatchObject({
    body: [
      get(1),
      drop,
      method,
      check,
      set(1),
      { op: "i32.const", value: -9 },
      { op: "i32.eqz" },
      { op: "i32.eqz" },
      set(1),
      { op: "br", depth: 0 },
    ],
  });
});

it("preserves values observed by a catch, a tee or another read and never retypes parameters", () => {
  const catchRead: Instr = { op: "try", blockType: { kind: "empty" }, body: [], catches: [], catchAll: [get(1), drop] };
  const tee: Instr = { op: "local.tee", index: 1 };
  for (const tail of [[catchRead], [get(0), tee, drop, get(1), check, drop], [get(1), drop]]) {
    const ops = [method, set(1), get(1), check, drop, ...tail];
    const result = apply(ops);
    expect(result.locals[0]?.type).toEqual(ref);
    expect(result.body).toEqual(ops);
  }
  const body = [method, set(0), get(0), check, drop, get(0)];
  expect(apply(body).body).toEqual(body);
});

it("does not retag an arm with control transfers or a handler", () => {
  const controls: Instr[] = [
    { op: "br", depth: 0 },
    { op: "br_table", targets: [], defaultDepth: 0 },
    { op: "try_table", catches: [], body: [], blockType: { kind: "empty" } },
  ];
  for (const op of controls) {
    const join = choice([method], [get(0), op]);
    const result = apply([zero, join, set(1), get(1), check]);
    expect(result.locals[0]?.type).toEqual(ref);
    expect(result.body[1]).toEqual(join);
  }
});

it("handles deeply nested sharing once per instruction list", () => {
  let body: Instr[] = [method, set(1), get(1), check, drop];
  for (let i = 0; i < 8192; i++) body = [zero, { op: "if", blockType: { kind: "empty" }, then: body, else: body }];
  const projected = apply(body);
  expect(projected.locals[0]?.type).toEqual(bit);
  let arm = projected.body;
  for (let i = 0; i < 8192; i++) {
    const op = arm[1];
    if (op?.op !== "if" || op.then !== op.else) throw new Error("Missing shared arm");
    arm = op.then;
  }
  expect(arm).toEqual([method, check, set(1), get(1), drop]);
});

it("propagates a transfer through every enclosing conditional", () => {
  let arm: Instr[] = [get(0), { op: "br", depth: 0 }];
  for (let i = 0; i < 4096; i++) arm = [zero, choice([method], arm), set(1), method];
  const result = apply([...arm, drop, get(1), check]);
  expect(result.locals[0]?.type).toEqual(ref);
  expect(result.body[1]).toMatchObject({ blockType: { kind: "val", type: ref } });
});
