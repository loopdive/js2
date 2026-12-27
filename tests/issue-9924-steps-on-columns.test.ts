// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9924 — what the steps on boxed numbers and type tests ask of a function in columns, and how they change it.
import { describe, expect, it } from "vitest";
import { asBlockId, asLabelId, asValueId, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { labeledBlock, leave, statementIf, writeSlot } from "../src/ir/core/statements.js";
import { BufferWriter, readInstruction } from "../src/ir/packed/buffer-writer.js";
import { addAround, renameEverywhere } from "../src/ir/packed/edits.js";
import { FixedParts } from "../src/ir/packed/fixed-parts.js";
import { operation, operationOf } from "../src/ir/packed/operations.js";
import { NONE, type PackedFunction } from "../src/ir/packed/packed-function.js";
import { readFunction } from "../src/ir/packed/read-function.js";
import { unpackFunction } from "../src/ir/packed/unpack-function.js";
import { branchOnOperands } from "../src/ir/passes/branch-on-operands.js";
import { foldIntoArms } from "../src/ir/passes/fold-into-arms.js";
import { intrinsicOf } from "../src/ir/passes/new-values.js";
import { splitTestedValues } from "../src/ir/passes/split-tested-values.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9924");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const BOOL = irVal({ kind: "i32", boolean: true });
const v = asValueId;

const number = (id: number, value: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result: v(id),
  resultType: F64,
});
const word = (id: number, value: number): IrInstr => ({
  kind: "const",
  value: { kind: "i32", value },
  result: v(id),
  resultType: I32,
});
const binary = (id: number, op: "f64.lt" | "f64.add", lhs: number, rhs: number): IrInstr => ({
  kind: "binary",
  op,
  lhs: v(lhs),
  rhs: v(rhs),
  result: v(id),
  resultType: op === "f64.lt" ? BOOL : F64,
});
const choice = (
  id: number,
  cond: number,
  [then, thenValue]: readonly [IrInstr[], number],
  [otherwise, elseValue]: readonly [IrInstr[], number],
  resultType = F64,
): IrInstr => ({
  kind: "if",
  cond: v(cond),
  then,
  thenValue: v(thenValue),
  else: otherwise,
  elseValue: v(elseValue),
  result: v(id),
  resultType,
});

/** `f(p, q, c, d)` of two numbers and two conditions, which are the values 0 to 3, with a slot for a number. */
const functionOf = (instrs: IrInstr[], returned: number): IrFunction => ({
  ...identities.next("f"),
  params: [F64, F64, BOOL, BOOL].map((type, value) => ({ value: v(value), type, name: `p${value}` })),
  resultTypes: [F64],
  exported: true,
  valueCount: 40,
  slots: [{ index: 0, name: "x", type: { kind: "f64" } }],
  blocks: [
    {
      id: asBlockId(0),
      blockArgs: [],
      blockArgTypes: [],
      instrs,
      terminator: { kind: "return", values: [v(returned)] },
    },
  ],
});

const packedOf = (instrs: IrInstr[], returned = 0): PackedFunction =>
  readFunction(functionOf(instrs, returned), new FixedParts());

describe("the number of an operation", () => {
  it("tells operators and operations of the runtime apart, not types and constants", () => {
    expect(operationOf(binary(4, "f64.lt", 0, 1))).toBe(operation("f64.lt"));
    expect(operationOf(binary(4, "f64.add", 0, 1))).toBe(operation("f64.add"));
    expect(operationOf(number(4, 1))).toBe(operationOf(word(4, 7)));
    expect(operationOf(number(4, 1))).toBe(operation("const"));
  });

  it("knows an intrinsic of a provider as such alone", () => {
    const box = intrinsicOf("js.number.box", v(0), v(4), {});
    expect(operationOf(box)).toBe(operation("js.number.box"));
    expect(operationOf({ ...box, provider: {} } as IrInstr)).toBe(operation("provided intrinsic"));
  });
});

describe("a function in columns", () => {
  it("lists its instructions in program order, each one in front of those inside of it", () => {
    const inner = choice(8, 3, [[number(6, 1)], 6], [[number(7, 2)], 7]);
    const packed = packedOf([number(4, 0), choice(5, 2, [[inner], 8], [[number(9, 3)], 9]), number(10, 4)]);
    expect([...packed.inOrder()].map((instr) => packed.result[instr])).toEqual([4, 5, 8, 6, 7, 9, 10]);
  });

  it("answers an operand and a nested buffer by their places", () => {
    const packed = packedOf([choice(5, 2, [[], 0], [[number(9, 3)], 9])]);
    const [branch, constant] = packed.inOrder();
    expect([0, 1, 2].map((place) => packed.operandOf(branch!, place))).toEqual([2, 0, 9]);
    expect([0, 1].map((place) => packed.bufferOf(branch!, place))).toEqual([NONE, constant]);
  });

  it("renames in nested instructions and in what a block returns", () => {
    const packed = packedOf([choice(5, 2, [[binary(4, "f64.add", 0, 1)], 4], [[], 0])], 5);
    renameEverywhere(packed, new Map([[0, 1]]));
    expect(unpackFunction(packed).blocks[0]!.instrs).toEqual([
      choice(5, 2, [[binary(4, "f64.add", 1, 1)], 4], [[], 1]),
    ]);
    renameEverywhere(packed, new Map([[5, 0]]));
    expect(unpackFunction(packed).blocks[0]!.terminator).toEqual({ kind: "return", values: [0] });
  });

  it("puts an instruction around buffers", () => {
    const packed = packedOf([number(4, 0), number(5, 1)]);
    const first = packed.blockFirst[0]!;
    packed.blockFirst[0] = addAround(packed, statementIf(v(2), []), NONE, first);
    expect(unpackFunction(packed).blocks[0]!.instrs).toEqual([statementIf(v(2), [], [number(4, 0), number(5, 1)])]);
  });
});

describe("a writer of buffers", () => {
  const write = () => {
    const packed = packedOf([]);
    const rows = [4, 5, 6].map((id) => readInstruction(packed, number(id, id)));
    const out = new BufferWriter(packed);
    for (const row of rows) out.add(row);
    const results = (): number[] => {
      const found: number[] = [];
      packed.forEach(out.first, (instr) => found.push(packed.result[instr]!));
      return found;
    };
    return { packed, rows, out, results };
  };

  it.each([
    [0, [5, 6, 7]],
    [1, [4, 6, 7]],
    [2, [4, 5, 7]],
  ])("takes out the instruction at %i and goes on behind the others", (at, left) => {
    const { rows, out, results } = write();
    out.takeOut(rows[at]!);
    expect(out.holds(rows[at]!)).toBe(false);
    out.push(number(7, 7));
    expect(results()).toEqual(left);
  });

  it("is empty again once all are taken out", () => {
    const { rows, out } = write();
    for (const row of rows) out.takeOut(row);
    expect([out.first, out.last]).toEqual([NONE, NONE]);
  });

  it("knows what stands in another buffer", () => {
    const { packed, rows, out } = write();
    const other = new BufferWriter(packed);
    other.push(number(8, 8));
    expect(rows.map((row) => out.holds(row))).toEqual([true, true, true]);
    expect([out.holds(other.first), other.holds(rows[0]!)]).toEqual([false, false]);
  });
});

describe("the steps", () => {
  it("compute an operator in the arms where a constant decides it", () => {
    const no: IrInstr = { kind: "const", value: { kind: "bool", value: false }, result: v(41), resultType: BOOL };
    const fn = functionOf(
      [choice(5, 2, [[], 0], [[number(4, NaN)], 4]), binary(6, "f64.lt", 5, 1), choice(7, 6, [[], 0], [[], 1])],
      7,
    );
    expect(foldIntoArms(fn).blocks[0]!.instrs).toEqual([
      choice(6, 2, [[binary(40, "f64.lt", 0, 1)], 40], [[number(4, NaN), no], 41], BOOL),
      choice(7, 6, [[], 0], [[], 1]),
    ]);
  });

  it("branch on each operand of a condition and write what both ways share once", () => {
    const both = choice(5, 2, [[], 3], [[], 2], BOOL);
    const fn = functionOf([both, statementIf(v(5), [writeSlot(0, v(0))], [writeSlot(0, v(1))])], 0);
    const label = asLabelId(0);
    const own = [writeSlot(0, v(0)), leave(label)];
    expect(branchOnOperands(fn).blocks[0]!.instrs).toEqual([
      labeledBlock(label, [statementIf(v(2), [statementIf(v(3), own)]), writeSlot(0, v(1))]),
    ]);
  });

  it("copy a jump that both ways take", () => {
    const either = choice(5, 2, [[], 2], [[], 3], BOOL);
    const label = asLabelId(0);
    const fn = functionOf([labeledBlock(label, [either, statementIf(v(5), [leave(label)])]), number(6, 1)], 6);
    expect(branchOnOperands(fn).blocks[0]!.instrs[0]).toEqual(
      labeledBlock(label, [statementIf(v(2), [leave(label)], [statementIf(v(3), [leave(label)])])]),
    );
  });

  it("give a tested number a read of its own on each way", () => {
    const test = binary(5, "f64.lt", 0, 4);
    const fn = functionOf([number(4, 9), test, choice(6, 5, [[], 0], [[], 0])], 6);
    const after = splitTestedValues(fn);
    const read = (id: number): IrInstr => ({ kind: "slot.read", slotIndex: 1, result: v(id), resultType: F64 });
    expect(after.slots![1]).toEqual({ index: 1, name: "tested0", type: { kind: "f64" } });
    expect(after.blocks[0]!.instrs).toEqual([
      writeSlot(1, v(0)),
      read(40),
      number(4, 9),
      binary(5, "f64.lt", 40, 4),
      choice(6, 5, [[read(41)], 41], [[read(42)], 42]),
    ]);
  });

  it("leave a function alone that has nothing for them", () => {
    const fn = functionOf([binary(4, "f64.add", 0, 1)], 4);
    for (const step of [foldIntoArms, branchOnOperands, splitTestedValues]) expect(step(fn)).toBe(fn);
  });
});
