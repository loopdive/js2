// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9139) A comparison that several branches ask stands in front of each of them.
import { describe, expect, it } from "vitest";
import { asLabelId, asValueId, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { repeatComparisons } from "../src/ir/passes/repeat-comparisons.js";
import { itAnswersLikeJavaScript } from "./helpers/program-answers.js";
import { f64, identityFunction } from "./helpers/typed-middleend-fixtures.js";

const i32 = irVal({ kind: "i32" });
const boolean = irVal({ kind: "i32", boolean: true });
const id = asValueId;
const none = { result: null, resultType: null } as const;

/** `v0 < v1` */
const compared = (result: number, resultType = boolean): IrInstr => ({
  kind: "binary",
  op: "f64.lt",
  lhs: id(0),
  rhs: id(1),
  result: id(result),
  resultType,
});
const both: IrInstr = {
  kind: "binary",
  op: "i32.and",
  lhs: id(2),
  rhs: id(3),
  result: id(4),
  resultType: boolean,
};
const when = (cond: number, then: readonly IrInstr[] = []): IrInstr => ({
  kind: "if.stmt",
  cond: id(cond),
  then,
  else: [],
  ...none,
});
/** `cond || false` */
const either = (cond: number, result: number): IrInstr => ({
  kind: "if",
  cond: id(cond),
  then: [],
  thenValue: id(cond),
  else: [{ kind: "const", value: { kind: "bool", value: false }, result: id(result + 1), resultType: boolean }],
  elseValue: id(result + 1),
  result: id(result),
  resultType: boolean,
});
const loop = (cond: readonly IrInstr[], condValue: number, body: readonly IrInstr[]): IrInstr =>
  ({ kind: "while.loop", cond, condValue: id(condValue), body, loopLabel: asLabelId(0), ...none }) as IrInstr;

function repeated(instrs: readonly IrInstr[], result = 0): readonly IrInstr[] {
  const fn = identityFunction();
  const shared: IrFunction = {
    ...fn,
    params: [0, 1].map((value) => ({ name: `v${value}`, value: id(value), type: f64 })),
    resultTypes: [result === 0 ? f64 : boolean],
    valueCount: 10,
    blocks: [{ ...fn.blocks[0]!, instrs, terminator: { kind: "return", values: [id(result)] } }],
  };
  expect(verifyIrFunction(shared)).toEqual([]);
  const next = repeatComparisons(shared);
  expect(verifyIrFunction(next)).toEqual([]);
  return next.blocks[0]!.instrs;
}

describe("#9139 — a comparison for each branch", () => {
  it("stands in front of the branch, in an arm too, and not where it was", () => {
    expect(repeated([compared(2), when(2), when(2, [when(2)])])).toEqual([
      compared(10),
      when(10),
      compared(12),
      when(12, [compared(11), when(11)]),
    ]);
  });

  it("is the answer of the branch too, where that was", () => {
    expect(repeated([compared(2), when(2), either(2, 4)])).toEqual([
      compared(10),
      when(10),
      compared(11),
      either(11, 4),
    ]);
  });

  it("stays in the condition of a loop that asks it as well", () => {
    expect(repeated([loop([compared(2)], 2, []), when(2)])).toEqual([
      loop([compared(2)], 2, []),
      compared(10),
      when(10),
    ]);
  });

  it("stays as it is where something else needs the answer", () => {
    const instrs = [compared(2), when(2)];
    expect(repeated(instrs, 2)).toBe(instrs);
  });

  it.each<[string, readonly IrInstr[]]>([
    ["a comparison for one branch", [compared(2), when(2)]],
    ["a comparison that one branch asks and answers", [compared(2), either(2, 4)]],
    ["a test of an index", [compared(2, i32), when(2), when(2)]],
    ["what is no comparison", [compared(2), compared(3), both, when(4), when(4)]],
  ])("leaves %s alone", (_, instrs) => {
    expect(repeated(instrs)).toBe(instrs);
  });

  itAnswersLikeJavaScript({
    "a loop, its body and what follows it ask the same": `
      const a = [1, 5, 2, 9, 3, 7]; let at = 0;
      export function run(n) {
        let s = 0; at = 0;
        while (at < n) { if (at < n && a[at] > 2) s = s * 10 + a[at]; at = at + 1; if (at < n) s = s + 1; else s = s * 2; }
        if (at < n) s = -1; else s = s * 10 + at;
        return s;
      }`,
  });
});
