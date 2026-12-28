// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it } from "vitest";
import { definitionsOf } from "../src/ir/analysis/value-ranges.js";
import { ProgramZeros } from "../src/ir/analysis/zero-signs.js";
import { asValueId, type IrFunction, type IrInstr } from "../src/ir/core/nodes.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const number = (result: number): IrInstr =>
  ({ kind: "const", result, resultType: null, value: { kind: "f64", value: -0 } }) as unknown as IrInstr;
function body(instrs: IrInstr[], asyncPlan?: object): IrFunction {
  return {
    name: "probe",
    unitId: "probe",
    params: [],
    blocks: [{ blockArgs: [], instrs, terminator: { kind: "return", values: [] } }],
    asyncPlan,
    valueCount: 4,
  } as unknown as IrFunction;
}

describe("#9797 value definitions", () => {
  const validation = preparedValidationEnabled();
  afterEach(() => setPreparedValidation(validation));

  it("indexes nested arms before their user and rebuilds on a same-size rewrite", () => {
    setPreparedValidation(false);
    const choice = {
      kind: "if",
      cond: 0,
      then: [number(1)],
      thenValue: 1,
      else: [number(2)],
      elseValue: 2,
      result: 3,
      resultType: null,
    } as unknown as IrInstr;
    const fn = body([number(0), choice]);
    const before = definitionsOf(fn);
    expect([...before.keys()]).toEqual([0, 1, 2, 3]);
    expect(definitionsOf(fn)).toBe(before);
    const next = number(0);
    expect(definitionsOf(body([next, choice])).get(asValueId(0))).toBe(next);
    expect(before.get(asValueId(0))).not.toBe(next);
  });

  it("detects a reordered body even when every definition is still present", () => {
    setPreparedValidation(true);
    const instructions = [number(0), number(1)];
    const fn = body(instructions);
    definitionsOf(fn);
    instructions.reverse();
    expect(() => definitionsOf(fn)).toThrow(/changed in place/);
  });

  it("traces a state read to an ordinary writer without adding it to block ranges", () => {
    const target = {
      kind: "global",
      name: "shared",
      binding: { kind: "source", bindingId: "ir-binding:v1:global:shared" },
    };
    const store = { kind: "global.set", target, value: 0, result: null, resultType: null } as unknown as IrInstr;
    const load = { kind: "global.get", target, result: 1, resultType: null } as unknown as IrInstr;
    const writer = body([number(0), store]);
    const reader = {
      ...body([number(0)], { states: [{ id: 0, body: [load], terminator: { kind: "resolve", value: 1 } }] }),
      unitId: "reader",
    } as IrFunction;
    expect([...definitionsOf(reader).keys()]).toEqual([0]);
    const alike = (functions: IrFunction[]) =>
      new ProgramZeros(functions, new Map(), new Set()).of(writer)(asValueId(0));
    expect(alike([writer])).toBe(true);
    expect(alike([writer, reader])).toBe(false);
  });

  it("keeps a late sign observation through two global writes after propagation ends", () => {
    const target = (name: string) => ({
      kind: "global",
      name,
      binding: { kind: "source", bindingId: `ir-binding:v1:global:${name}` },
    });
    const read = (name: string) =>
      ({ kind: "global.get", target: target(name), result: 0, resultType: null }) as unknown as IrInstr;
    const write = (name: string) =>
      ({ kind: "global.set", target: target(name), value: 0, result: null, resultType: null }) as unknown as IrInstr;
    const writer = body([number(0), write("first")]);
    const relay = { ...body([read("first"), write("second")]), unitId: "relay" } as IrFunction;
    const reader = {
      ...body([
        read("second"),
        number(1),
        {
          kind: "binary",
          op: "f64.div",
          lhs: 1,
          rhs: 0,
          result: 2,
          resultType: null,
        } as unknown as IrInstr,
      ]),
      unitId: "reader",
    } as IrFunction;
    const zero = asValueId(0);
    expect(new ProgramZeros([writer, relay], new Map(), new Set()).of(writer)(zero)).toBe(true);
    const zeros = new ProgramZeros([writer, relay, reader], new Map(), new Set());
    expect(zeros.of(writer)(zero)).toBe(false);
    expect(zeros.of(relay)(zero)).toBe(false);
    expect(zeros.of({ ...writer })(zero)).toBe(false);
  });

  it("traces a divisor back through a slot after a rewrite", () => {
    const store = { kind: "slot.write", slotIndex: 0, value: 0, result: null, resultType: null } as unknown as IrInstr;
    const load = { kind: "slot.read", slotIndex: 0, result: 1, resultType: null } as unknown as IrInstr;
    const operation = (op: string) =>
      body([
        number(0),
        store,
        load,
        { kind: "binary", op, lhs: 0, rhs: 1, result: 2, resultType: null } as unknown as IrInstr,
      ]);
    const first = operation("f64.mul");
    const zeros = new ProgramZeros([first], new Map(), new Set());
    expect(zeros.of(first)(asValueId(0))).toBe(true);
    expect(zeros.of(operation("f64.div"))(asValueId(0))).toBe(false);
  });
});
