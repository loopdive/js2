// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9544 — the clean-up asks a pass again only where an earlier change can give it something to do.
import { afterEach, describe, expect, it, vi } from "vitest";
import { asBlockId, asValueId, irVal, type IrBlock, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { renameOperands } from "../src/ir/packed/edits.js";
import { Part } from "../src/ir/packed/fixed-parts.js";
import type { PackedFunction } from "../src/ir/packed/packed-function.js";
import { cleanUp } from "../src/ir/passes/clean-up.js";
import * as dead from "../src/ir/passes/dead-code.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9544");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const v = asValueId;

const number = (id: number, value: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result: v(id),
  resultType: F64,
});
const times = (id: number, lhs: number, rhs: number): IrInstr => ({
  kind: "binary",
  op: "f64.mul",
  lhs: v(lhs),
  rhs: v(rhs),
  result: v(id),
  resultType: F64,
});
const forever = (condition: number, body: IrInstr[]): IrInstr =>
  ({
    kind: "while.loop",
    result: null,
    resultType: null,
    condValue: v(condition),
    cond: [{ kind: "const", value: { kind: "i32", value: 1 }, result: v(condition), resultType: I32 }],
    body,
  }) as IrInstr;

/** `f(p, q)` of two numbers, which are the values 0 and 1. */
function functionOf(...blocks: Omit<IrBlock, "id" | "blockArgs" | "blockArgTypes">[]): IrFunction {
  return {
    ...identities.next("f"),
    params: [
      { value: v(0), type: F64, name: "p" },
      { value: v(1), type: F64, name: "q" },
    ],
    resultTypes: [F64],
    exported: true,
    valueCount: 20,
    blocks: blocks.map((block, id) => ({ id: asBlockId(id), blockArgs: [], blockArgTypes: [], ...block })),
  };
}
const returns = (value: number): IrBlock["terminator"] => ({ kind: "return", values: [v(value)] });

afterEach(() => void vi.restoreAllMocks());

describe("dead code in one call", () => {
  it("drops a chain of dead values inside of a loop", () => {
    const fn = functionOf({
      instrs: [forever(2, [times(3, 0, 0), times(4, 3, 3), times(5, 4, 4)])],
      terminator: returns(0),
    });
    const after = dead.deadCode(fn);
    expect(after.blocks[0]!.instrs[0]).toMatchObject({ kind: "while.loop", body: [] });
    expect(dead.deadCode(after)).toBe(after);
  });

  it("drops a value outside of a loop that only a dead value inside of it reads", () => {
    const loop = forever(3, [times(4, 2, 2)]);
    const after = dead.deadCode(functionOf({ instrs: [times(2, 0, 1), loop], terminator: returns(0) }));
    expect(after.blocks[0]!.instrs.map(({ kind }) => kind)).toEqual(["while.loop"]);
  });

  it("drops what only a statement inside of a dead value reads", () => {
    const less = { ...times(2, 0, 1), op: "f64.lt", resultType: I32 } as IrInstr;
    const statement = { kind: "if.stmt", cond: v(2), then: [], else: [], result: null, resultType: null } as IrInstr;
    const choice = {
      kind: "if",
      cond: v(2),
      then: [statement],
      thenValue: v(0),
      else: [],
      elseValue: v(1),
      result: v(3),
      resultType: F64,
    } as IrInstr;
    const after = dead.deadCode(functionOf({ instrs: [less, choice], terminator: returns(0) }));
    expect(after.blocks[0]!.instrs).toEqual([]);
  });
});

describe("clean-up rounds", () => {
  it("looks for constants alone after dead code is gone", () => {
    const dropDeadCode = vi.spyOn(dead, "dropDeadCode");
    const reuseValues = vi.fn(() => false);
    const finished = new Set<IrFunction>();
    const fn = functionOf({ instrs: [times(2, 0, 1), times(3, 0, 0)], terminator: returns(2) });
    const after = cleanUp(fn, { reuseValues, finished });
    expect(after.blocks[0]!.instrs).toHaveLength(1);
    expect(reuseValues).toHaveBeenCalledTimes(1);
    expect(dropDeadCode).toHaveBeenCalledTimes(1);
    expect(finished.has(after)).toBe(true);
    expect(cleanUp(after, { reuseValues, finished })).toBe(after);
    expect(reuseValues).toHaveBeenCalledTimes(1);
  });

  it("folds what reads a reused value that is a constant", () => {
    const fn = functionOf({ instrs: [number(2, 6), times(3, 0, 1), times(4, 3, 2)], terminator: returns(4) });
    // The product `p * q` is the constant, as a number stored and read again is.
    const reuseValues = (packed: PackedFunction): boolean => {
      const last = packed.blocks[0]!.first + 2;
      return packed.flagsOf(last) & Part.isFoldable
        ? renameOperands(packed, packed.uses.at[last]!, 1, new Map([[3, 2]]))
        : false;
    };
    expect(cleanUp(fn, { reuseValues }).blocks[0]!.instrs).toMatchObject([
      { kind: "const", result: 4, value: { kind: "f64", value: 36 } },
    ]);
  });

  it("goes on while blocks are joined", () => {
    const next = (target: number): IrBlock["terminator"] => ({
      kind: "br",
      branch: { target: asBlockId(target), args: [] },
    });
    const after = cleanUp(
      functionOf(
        { instrs: [times(2, 0, 1)], terminator: next(1) },
        { instrs: [times(3, 2, 2)], terminator: next(2) },
        { instrs: [times(4, 3, 3)], terminator: returns(4) },
      ),
    );
    expect(after.blocks).toHaveLength(1);
    expect(after.blocks[0]!.instrs.map(({ result }) => result)).toEqual([2, 3, 4]);
  });
});
