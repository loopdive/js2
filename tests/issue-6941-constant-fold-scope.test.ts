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
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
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
const sum = (id: number, lhs: number, rhs: number): IrInstr => ({
  kind: "binary",
  op: "f64.add",
  lhs: asValueId(lhs),
  rhs: asValueId(rhs),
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

it("writes no table for a buffer, however many constants stand in front of it", () => {
  // The first program gives the operations and the branches their numbers.
  mapWrites(pairs(1));
  // One entry for each new constant: the numbers of the fixed parts are kept for the next function.
  expect(mapWrites(pairs(50))).toBe(49);
  expect(mapWrites(pairs(400))).toBe(350);
});

it.each([
  {
    of: "strings",
    outer: text(1, "a"),
    own: text(2, "b"),
    join: concat,
    folded: { kind: "string.const", value: "ab", result: 3 },
  },
  {
    of: "numbers",
    outer: constant(1, 40),
    own: constant(2, 2),
    join: sum,
    folded: { kind: "const", value: { kind: "f64", value: 42 }, result: 3 },
  },
])(
  "forgets the constants of a buffer at its end, and keeps the enclosing ones: $of",
  ({ outer, own, join, folded }) => {
    // const a = …; if (c) { const b = …; if (c) { a + b } } else { a + b(of the other arm) }
    const sibling = join(4, 1, 2);
    const fn = functionOf([outer, branch([own, branch([join(3, 1, 2)])], [sibling])], 5);
    const [, arms] = constantFold(fn).blocks[0]!.instrs as [IrInstr, Extract<IrInstr, { kind: "if" }>];
    const nested = arms.then[1] as Extract<IrInstr, { kind: "if" }>;
    expect(nested.then[0]).toMatchObject(folded);
    expect(arms.else[0]).toBe(sibling);
  },
);

it("takes the arm that a constant decides where it is asked to, and retires the allocations of the other (#8891)", () => {
  const registry = new AllocSiteRegistry();
  const allocated = (id: number, value: string) => ({
    ...text(id, value),
    alloc: registry.fresh("string", { kind: "string" }),
  });
  const [taken, dropped] = [allocated(1, "a"), allocated(2, "b")];
  const always: IrInstr = { ...constant(CONDITION, 1), value: { kind: "bool", value: true }, resultType: I32 };
  const fn = { ...functionOf([always, branch([taken], [dropped])], 3), params: [] };
  expect(constantFold(fn, registry)).toBe(fn);
  expect(constantFold(fn, registry, "take-arm").blocks[0]!.instrs).toEqual([always, taken]);
  expect([taken, dropped].map(({ alloc }) => registry.resolve(alloc)?.id)).toEqual([taken.alloc, undefined]);
});

it.each([
  [2, "a"],
  [0, "b"],
])("takes the arm of an i32 condition of %i (#9139)", (value, arm) => {
  const always: IrInstr = { ...constant(CONDITION, 1), value: { kind: "i32", value }, resultType: I32 };
  const fn = { ...functionOf([always, branch([text(1, "a")], [text(1, "b")])], 2), params: [] };
  expect(constantFold(fn, undefined, "take-arm").blocks[0]!.instrs).toEqual([always, text(1, arm)]);
});

it("knows the condition of a branch in its arms, however deep, and not behind it (#9139)", () => {
  const onOther = (then: IrInstr[]): IrInstr => ({ ...branch(then), cond: asValueId(1) }) as IrInstr;
  const asked = branch([constant(2, 2)], [constant(3, 3)]);
  const [inThen, inElse] = [asked, asked].map((nested) => [constant(4, 4), onOther([nested]), nested]);
  const fn: IrFunction = { ...functionOf([branch(inThen, inElse), asked], 5) };
  const [first, behind] = constantFold(fn, undefined, "take-arm").blocks[0]!.instrs;
  const taken = (id: number) => [constant(4, 4), onOther([constant(id, id)]), constant(id, id)];
  expect(first).toEqual(branch(taken(2), taken(3)));
  expect(behind).toBe(asked);
  expect(constantFold(fn)).toBe(fn);
});

it("does not take an arm that jumps, and still knows the condition behind it (#9139)", () => {
  const jump = { kind: "br.label", label: 0, mode: "break", result: null, resultType: null } as unknown as IrInstr;
  const jumps = branch([constant(1, 1), jump]);
  const fn = functionOf([branch([jumps, branch([constant(2, 2)], [constant(3, 3)])])], 4);
  expect(constantFold(fn, undefined, "take-arm").blocks[0]!.instrs).toEqual([branch([jumps, constant(2, 2)])]);
});
