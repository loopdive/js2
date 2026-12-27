// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9926 — the passes on slots and strings change a function in its columns.
import { describe, expect, it } from "vitest";
import { asBlockId, asValueId, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { readFunction } from "../src/ir/packed/read-function.js";
import { readingOf } from "../src/ir/packed/reading.js";
import { batchStringConcat } from "../src/ir/passes/batch-string-concat.js";
import { slotsToValues } from "../src/ir/passes/slots-to-values.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9926");
const F64 = irVal({ kind: "f64" });
const STRING = { kind: "string" } as const;
const v = asValueId;

const functionOf = (instrs: IrInstr[], more: Partial<IrFunction> = {}): IrFunction => ({
  ...identities.next("f"),
  params: [{ value: v(0), type: F64, name: "p" }],
  resultTypes: [instrs.at(-1)!.resultType!],
  exported: true,
  valueCount: 100_000,
  blocks: [
    {
      id: asBlockId(0),
      blockArgs: [],
      blockArgTypes: [],
      instrs,
      terminator: { kind: "return", values: [instrs.at(-1)!.result!] },
    },
  ],
  ...more,
});

/** What the columns of `fn` say, whoever filled them. */
const columnsOf = (packed: ReturnType<typeof readingOf>) =>
  [...packed.inOrder()].map((instr) => {
    const operands: number[] = [];
    packed.forEachOperand(instr, (value) => operands.push(value));
    return [packed.part[instr], packed.result[instr], packed.bufferCount[instr], operands];
  });

const expectSameAsRead = (fn: IrFunction): void => {
  const kept = readingOf(fn);
  expect(columnsOf(kept)).toEqual(columnsOf(readFunction(fn, kept.parts)));
};

describe("#9926 passes on columns", () => {
  it("fuses a sum of many texts", () => {
    const count = 20_000;
    const instrs: IrInstr[] = [{ kind: "string.const", value: "a", result: v(1), resultType: STRING }];
    for (let index = 1; index < count; index++) {
      const lhs = v(index === 1 ? 1 : 2 * index - 1);
      instrs.push({ kind: "string.const", value: "b", result: v(2 * index), resultType: STRING });
      instrs.push({ kind: "string.concat", lhs, rhs: v(2 * index), result: v(2 * index + 1), resultType: STRING });
    }
    const last = batchStringConcat(functionOf(instrs)).blocks[0]!.instrs.at(-1);
    expect(last).toMatchObject({ kind: "string.const", value: `a${"b".repeat(count - 1)}` });
  });

  it("gives a loop its slots as parameters, and the columns say so too", () => {
    const read = (result: number): IrInstr => ({ kind: "slot.read", slotIndex: 0, result: v(result), resultType: F64 });
    const write = (value: number): IrInstr => ({
      kind: "slot.write",
      slotIndex: 0,
      value: v(value),
      result: null,
      resultType: null,
    });
    const binary = (op: "f64.lt" | "f64.add", lhs: number, result: number): IrInstr => ({
      kind: "binary",
      op,
      lhs: v(lhs),
      rhs: v(0),
      result: v(result),
      resultType: op === "f64.lt" ? irVal({ kind: "i32" }) : F64,
    });
    const loop: IrInstr = {
      kind: "while.loop",
      cond: [read(1), binary("f64.lt", 1, 2)],
      condValue: v(2),
      body: [read(3), binary("f64.add", 3, 4), write(4)],
      result: null,
      resultType: null,
    };
    const slots = [{ index: 0, name: "s", type: { kind: "f64" } as const }];
    const after = slotsToValues(functionOf([write(0), loop, read(5)], { slots }));
    const [changed] = after.blocks[0]!.instrs;
    expect(after.slots).toBeUndefined();
    expect(changed).toMatchObject({ params: [{ name: "s", result: 100_000 }], inits: [0], nexts: [4] });
    expect(after.blocks[0]!.terminator).toMatchObject({ values: [100_000] });
    expectSameAsRead(after);
  });
});
