// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9583 — nested code is unfolded once, and a rebuilt instruction gets a list of its own.
import { describe, expect, it } from "vitest";
import { asValueId, forEachInstrDeep, irVal, mapNestedBuffers, type IrInstr } from "../src/ir/nodes.js";

const number = (id: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value: id },
  result: asValueId(id),
  resultType: irVal({ kind: "f64" }),
});
const branch = (cond: number, then: IrInstr[], otherwise: IrInstr[]): IrInstr =>
  ({ kind: "if.stmt", cond: asValueId(cond), then, else: otherwise, result: null, resultType: null }) as IrInstr;
const walked = (root: IrInstr): IrInstr[] => {
  const met: IrInstr[] = [];
  forEachInstrDeep(root, (instr) => met.push(instr));
  return met;
};

describe("forEachInstrDeep", () => {
  const [one, two, three] = [number(1), number(2), number(3)];
  const inner = branch(1, [two], []);
  const outer = branch(1, [one, inner], [three]);

  it("meets each instruction before what is nested in it, the second time too", () => {
    const order = [outer, one, inner, two, three];
    expect(walked(outer)).toEqual(order);
    expect(walked(outer)).toEqual(order);
    expect(walked(inner)).toEqual([inner, two]);
  });

  it("follows a rebuilt instruction, and leaves the old one as it was", () => {
    walked(outer);
    const rebuilt = mapNestedBuffers(outer, (buffer) => buffer.filter((instr) => instr !== inner));
    expect(walked(rebuilt)).toEqual([rebuilt, one, three]);
    expect(walked(outer)).toHaveLength(5);
  });
});
