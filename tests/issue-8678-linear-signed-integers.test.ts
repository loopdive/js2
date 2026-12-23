// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, expect } from "vitest";
import { run, BACKENDS, constant, I32, INPUT, nullable } from "./helpers/neutral-programs.js";
import { SMALL_INTEGER, type NeutralInstr as Op } from "../src/wasm/model/neutral-instructions.js";
import { buildBoxNumberType, buildBoxBooleanType } from "../src/runtime/wasmgc/values/primitive-layouts.js";

it.each(BACKENDS)("distinguishes integer zero, numbers, nulls and default storage on %s", (backend) => {
  const e = run(backend, (tx) => {
    const value = { kind: "anyref" } as const;
    const num = tx.reserveType("n", buildBoxNumberType()).typeIndex;
    const bool = tx.reserveType("b", buildBoxBooleanType()).typeIndex;
    const type = tx.reserveType("a", { kind: "array", name: "a", element: value, mutable: true }).typeIndex;
    const box: Op = { op: "integer.box" },
      is: Op = { op: "object.is", type: SMALL_INTEGER },
      nil: Op = { op: "object.is_null" };
    const array: Op[] = [constant(16), { op: "sequence.new_default", type }];
    // Reading back through a mutable anyref element forces a dynamic tag check.
    const stored = (...ops: Op[]): Op[] => [
      ...array,
      { op: "local.tee", index: 2 },
      constant(0),
      ...ops,
      { op: "sequence.set", type },
      { op: "local.get", index: 2 },
      constant(0),
      { op: "sequence.get", type },
    ];
    const integer = stored(INPUT, box);
    const bodies: Record<string, Op[]> = {
      round: [INPUT, box, { op: "integer.unbox" }],
      isInteger: [...integer, is],
      isZero: [INPUT, box, constant(0), box, { op: "object.same" }],
      isNull: [...integer, nil],
      nullIsInteger: [...array, constant(0), { op: "sequence.get", type }, is],
      defaultLocal: [{ op: "local.get", index: 1 }, nil],
      number: [...stored({ op: "f64.const", value: 0 }, { op: "record.new", type: num }), is],
      boolean: [...stored(constant(0), { op: "record.new", type: bool }), is],
      overwrite: [...array, INPUT, constant(0), box, { op: "sequence.set", type }, constant(0)],
      defaultArray: [...array, INPUT, { op: "sequence.get", type }, nil],
      viaRef: [...integer, { op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }],
    };
    const entries = Object.entries(bodies).map(([name, body]) => ({
      name,
      body,
      fn: tx.reserveFunction(name, name, { params: [I32], results: [I32] }),
    }));
    tx.freezeReservations();
    for (const { name, body, fn } of entries) {
      tx.defineExport("export:" + name, name, fn);
      tx.fillFunction(fn, {
        locals: [
          { type: value, name: "v" },
          { type: nullable(type), name: "array" },
        ],
        body,
      });
    }
  });
  for (const i of [0, 1, -1, 42, -42, 0x3fffffff, 0x40000000, 0x7fffffff, -0x40000000, -0x80000000]) {
    const signed = (i << 1) >> 1;
    expect(e.isInteger!(i)).toBe(1);
    expect(e.nullIsInteger!(i)).toBe(0);
    expect(e.isNull!(i)).toBe(0);
    expect(e.defaultLocal!(i)).toBe(1);
    expect(e.number!(i)).toBe(0);
    expect(e.boolean!(i)).toBe(0);
    expect(e.round!(i)).toBe(signed);
    expect(e.viaRef!(i)).toBe(signed);
    expect(e.isZero!(i)).toBe(Number(signed === 0));
  }
  for (let i = 0; i < 16; i++) {
    e.overwrite!(i);
    expect(e.defaultArray!(i)).toBe(1);
  }
});

it("keeps the public QuickJS null and sign-extends the boxed integer payload at the boundary", () => {
  const e = run("linear", (tx) => {
    const signature = { params: [I32], results: [{ kind: "anyref" as const }] };
    const box = tx.reserveFunction("box", "box", signature);
    const nil = tx.reserveFunction("nil", "nil", signature);
    tx.freezeReservations();
    tx.defineExport("export:box", "box", box);
    tx.defineExport("export:nil", "nil", nil);
    tx.fillFunction(box, { locals: [], body: [INPUT, { op: "integer.box" }] });
    tx.fillFunction(nil, { locals: [{ type: { kind: "anyref" }, name: "v" }], body: [{ op: "local.get", index: 1 }] });
  });
  expect(e.nil!(0)).toBe(2n << 32n);
  expect(e.box!(0)).toBe(0n);
  expect(e.box!(-1)).toBe(0xffffffffn);
  expect(e.box!(0x40000000)).toBe(0xc0000000n);
  expect(e.box!(-0x80000000)).toBe(0n);
});

it.each([0, 5, -1, 0x40000000, -0x80000000])(
  "starts a global with the integer %i as a box at run time makes it",
  (i) => {
    // An export that hands out a reference keeps the public encoding.
    for (const open of [false, true]) {
      const e = run("linear", (tx) => {
        const type = { kind: "anyref" } as const;
        const held = tx.reserveGlobal("held", "held", type, true);
        const numeric = { params: [I32], results: [I32] };
        const same = tx.reserveFunction("same", "same", numeric);
        const read = tx.reserveFunction("read", "read", numeric);
        const isNull = tx.reserveFunction("isNull", "isNull", numeric);
        const value = open && tx.reserveFunction("value", "value", { params: [], results: [type] });
        tx.freezeReservations();
        tx.fillGlobal(held, [constant(i), { op: "integer.box" }]);
        const global: Op = { op: "global.get", index: 0 };
        tx.fillFunction(same, { locals: [], body: [global, INPUT, { op: "integer.box" }, { op: "object.same" }] });
        const integer: Op = { op: "object.as", type: SMALL_INTEGER };
        tx.fillFunction(read, { locals: [], body: [global, integer, { op: "integer.unbox" }] });
        tx.fillFunction(isNull, { locals: [], body: [global, { op: "object.is_null" }] });
        if (value) tx.fillFunction(value, { locals: [], body: [global] });
        for (const [name, fn] of Object.entries({ same, read, isNull, ...(value && { value }) }))
          tx.defineExport(`export:${name}`, name, fn);
      });
      expect([e.same!(i), e.read!(0), e.isNull!(0)]).toEqual([1, (i << 1) >> 1, 0]);
    }
  },
);
