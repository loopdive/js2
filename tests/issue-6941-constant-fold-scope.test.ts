// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6941 — constant folding costs what a function holds, not its constants times its nested buffers: a copy of the
 * enclosing constants per buffer made box2d's module body allocate gigabytes. Work is counted in map writes, which
 * `new Map(entries)` makes through `Map.prototype.set` too, because wall-clock limits flake.
 */
import { expect, it, vi } from "vitest";

import {
  asBlockId,
  asValueId,
  irVal,
  verifyIrFunction,
  type IrFunction,
  type IrInstr,
  type IrType,
} from "../src/ir/index.js";
import { constantFold } from "../src/ir/passes/constant-fold.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-6941");
const I32: IrType = irVal({ kind: "i32" });
const F64: IrType = irVal({ kind: "f64" });
const CONDITION = 0;

const constant = (id: number, value: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result: asValueId(id),
  resultType: F64,
});
const concat = (id: number, lhs: number, rhs: number): IrInstr => ({
  kind: "string.concat",
  lhs: asValueId(lhs),
  rhs: asValueId(rhs),
  result: asValueId(id),
  resultType: { kind: "string" },
});
const text = (id: number, value: string): IrInstr => ({
  kind: "string.const",
  value,
  result: asValueId(id),
  resultType: { kind: "string" },
});
const branch = (then: IrInstr[], otherwise: IrInstr[] = []): IrInstr =>
  ({
    kind: "if",
    cond: asValueId(CONDITION),
    then,
    else: otherwise,
    result: null,
    resultType: null,
  }) as unknown as IrInstr;

const functionOf = (instrs: IrInstr[], valueCount: number): IrFunction => ({
  ...identities.next("f"),
  params: [{ value: asValueId(CONDITION), type: I32, name: "c" }],
  resultTypes: [I32],
  exported: true,
  valueCount,
  blocks: [
    {
      id: asBlockId(0),
      blockArgs: [],
      blockArgTypes: [],
      instrs,
      terminator: { kind: "return", values: [asValueId(CONDITION)] },
    },
  ],
});

/** `size` pairs of a constant and an `if` whose arm holds one more. */
function pairs(size: number): IrFunction {
  const instrs = Array.from({ length: size }, (_, i) => [
    constant(2 * i + 1, i),
    branch([constant(2 * i + 2, i)]),
  ]).flat();
  return functionOf(instrs, 2 * size + 1);
}

function mapWrites(fn: IrFunction): number {
  expect(verifyIrFunction(fn)).toEqual([]);
  const set = vi.spyOn(Map.prototype, "set");
  try {
    expect(constantFold(fn)).toBe(fn);
    return set.mock.calls.length;
  } finally {
    set.mockRestore();
  }
}

it("writes each constant once, however many buffers follow it", () => {
  expect(mapWrites(pairs(50))).toBe(100);
  expect(mapWrites(pairs(400))).toBe(800);
});

it("forgets a buffer's strings at its end, and keeps the enclosing ones", () => {
  // const a = "a"; if (c) { const b = "b"; if (c) { a + b } } else { a + b(of the other arm) }
  const inner = concat(3, 1, 2);
  const sibling = concat(4, 1, 2);
  const fn = functionOf([text(1, "a"), branch([text(2, "b"), branch([inner])], [sibling])], 5);
  const [, outer] = constantFold(fn).blocks[0]!.instrs as [IrInstr, Extract<IrInstr, { kind: "if" }>];
  const nested = outer.then[1] as Extract<IrInstr, { kind: "if" }>;
  expect(nested.then[0]).toMatchObject({
    kind: "string.const",
    value: "ab",
    result: 3,
  });
  expect(outer.else[0]).toBe(sibling);
});
