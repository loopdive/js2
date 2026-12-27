// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9853 — a function as columns of numbers comes back as itself, or with exactly what a pass changed.
import { describe, expect, it } from "vitest";
import { ByValue } from "../src/ir/analysis/by-value.js";
import { asBlockId, asValueId, irVal, type IrBlock, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { dropInstruction, join, keepBlocks, renameOperands } from "../src/ir/packed/edits.js";
import { FixedParts } from "../src/ir/packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../src/ir/packed/packed-function.js";
import { readFunction } from "../src/ir/packed/read-function.js";
import { readingOf } from "../src/ir/packed/reading.js";
import { unpackFunction } from "../src/ir/packed/unpack-function.js";
import { ValueNumbers } from "../src/ir/packed/value-numbers.js";
import { cleanUp } from "../src/ir/passes/clean-up.js";
import { createGvnCounters, reuseValues } from "../src/ir/passes/gvn-core.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9853");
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
const choice = (id: number, condition: number, then: IrInstr[], otherwise: IrInstr[]): IrInstr => ({
  kind: "if",
  cond: v(condition),
  then,
  else: otherwise,
  thenValue: v(then.at(-1)!.result!),
  elseValue: v(otherwise.at(-1)!.result!),
  result: v(id),
  resultType: F64,
});

/** `f(p, q, c)` of two numbers and a condition, which are the values 0 to 2. */
function functionOf(...blocks: Pick<IrBlock, "instrs" | "terminator">[]): IrFunction {
  return {
    ...identities.next("f"),
    params: [
      { value: v(0), type: F64, name: "p" },
      { value: v(1), type: F64, name: "q" },
      { value: v(2), type: I32, name: "c" },
    ],
    resultTypes: [F64],
    exported: true,
    valueCount: 40,
    blocks: blocks.map((block, id) => ({ id: asBlockId(id), blockArgs: [], blockArgTypes: [], ...block })),
  };
}
const returns = (value: number): IrBlock["terminator"] => ({ kind: "return", values: [v(value)] });
const goesTo = (target: number): IrBlock["terminator"] => ({
  kind: "br",
  branch: { target: asBlockId(target), args: [] },
});
const pack = (fn: IrFunction) => readFunction(fn, new FixedParts());

const nested = () =>
  functionOf({
    instrs: [
      times(3, 0, 1),
      choice(6, 2, [choice(4, 2, [times(7, 3, 3)], [number(8, 1)])], [times(5, 1, 1)]),
      times(9, 6, 3),
    ],
    terminator: returns(9),
  });

describe("a packed function", () => {
  it("reserves the rows for nested instructions and their operands on the first read", () => {
    const fn = nested();
    const packed = pack(fn);
    expect([packed.instrCount, packed.operandCount, packed.firstCount]).toEqual([7, 15, 4]);
    expect(packed.part).toHaveLength(packed.instrCount);
    expect(packed.operands).toHaveLength(packed.operandCount);
    expect(packed.firsts).toHaveLength(packed.firstCount);
    expect(unpackFunction(packed)).toBe(fn);
  });

  it("counts empty arms and block terminators separately", () => {
    const empty: IrInstr = { kind: "if.stmt", cond: v(2), then: [], else: [], result: null, resultType: null };
    const fn = functionOf({ instrs: [empty], terminator: goesTo(1) }, { instrs: [], terminator: returns(0) });
    const packed = pack(fn);
    expect(packed.part).toHaveLength(1);
    expect([...packed.operands]).toEqual([2, 0]);
    expect([...packed.firsts]).toEqual([NONE, NONE]);
    expect(unpackFunction(packed)).toBe(fn);
  });

  it("comes back as itself when nothing changed", () => {
    const fn = nested();
    expect(unpackFunction(pack(fn))).toBe(fn);
  });

  it("gives new objects only to what changed and to what holds it", () => {
    const fn = nested();
    const packed = pack(fn);
    const [first, outer, last] = fn.blocks[0]!.instrs as [IrInstr, IrInstr & { kind: "if" }, IrInstr];
    const inner = outer.then[0] as IrInstr & { kind: "if" };
    packed.forEach(packed.blockFirst[0]!, (instr) => {
      if (packed.sources[instr] !== inner.then[0]) return;
      expect(renameOperands(packed, packed.uses[instr]!, packed.useCount[instr]!, new Map([[3, 1]]))).toBe(true);
    });
    const after = unpackFunction(packed).blocks[0]!.instrs;
    expect(after[1]).toEqual({ ...outer, then: [{ ...inner, then: [times(7, 1, 1)] }] });
    expect([after[0], after[2]]).toEqual([first, last]);
    expect(after[0]).toBe(first);
    expect((after[1] as typeof outer).else).toBe(outer.else);
    expect(after[2]).toBe(last);
  });

  it("leaves out dropped blocks and leads the others to the new places", () => {
    const fn = functionOf(
      { instrs: [], terminator: goesTo(2) },
      { instrs: [number(3, 1)], terminator: returns(3) },
      { instrs: [], terminator: returns(0) },
    );
    const packed = pack(fn);
    keepBlocks(packed, (block) => block !== 1);
    expect(unpackFunction(packed).blocks).toEqual([
      { ...fn.blocks[0], terminator: goesTo(1) },
      { ...fn.blocks[2], id: asBlockId(1) },
    ]);
    expect(() => keepBlocks(packed, (block) => block !== 1)).toThrow("missing block 1");
  });

  it("links one buffer behind another", () => {
    const packed = pack(functionOf({ instrs: [number(3, 1), number(4, 2)], terminator: returns(3) }));
    const first = packed.blockFirst[0]!;
    const second = packed.next[first]!;
    packed.next[first] = NONE;
    expect(join(packed, NONE, second)).toBe(second);
    expect(join(packed, first, second)).toBe(first);
    expect(unpackFunction(packed)).toBe(packed.fn);
  });

  it("marks a dropped instruction and all inside of it", () => {
    const packed = pack(nested());
    const outer = packed.next[packed.blockFirst[0]!]!;
    const inside: number[] = [];
    packed.forEachInside(outer, (instr) => inside.push(instr));
    dropInstruction(packed, outer, undefined);
    expect(inside.map((instr) => packed.part[instr])).toEqual(new Array(5).fill(NONE));
  });
});

describe("the number of a fixed part", () => {
  const same = (one: IrInstr, other: IrInstr) => {
    const parts = new FixedParts();
    return parts.numberOf(one) === parts.numberOf(other);
  };

  it("is that of an instruction with other operands and another result", () => {
    expect(same(times(3, 0, 1), times(4, 1, 1))).toBe(true);
    expect(same(times(3, 0, 1), { ...times(3, 0, 1), site: { line: 3, column: 1 } } as IrInstr)).toBe(true);
  });

  it("tells constants, operators and types apart", () => {
    expect(same(number(3, 0), number(3, -0))).toBe(false);
    expect(same(number(3, NaN), number(3, Infinity))).toBe(false);
    expect(same(times(3, 0, 1), { ...times(3, 0, 1), op: "f64.add" } as IrInstr)).toBe(false);
    expect(same(times(3, 0, 1), { ...times(3, 0, 1), resultType: I32 } as IrInstr)).toBe(false);
  });
});

describe("numbered lists", () => {
  it("answer the newest value and forget it with its scope", () => {
    const values = new ValueNumbers();
    const ask = (...words: number[]) => {
      values.key.length = 0;
      for (const word of words) values.key.push(word);
      return values.find();
    };
    ask(1, 2);
    values.add(10);
    const outer = values.size;
    ask(1, 2);
    values.add(20);
    for (let word = 0; word < 3000; word++) {
      ask(7, word);
      values.add(word);
    }
    expect([ask(1, 2), ask(7, 2999), ask(1), ask(1, 2, 0)]).toEqual([20, 2999, undefined, undefined]);
    values.leave(outer);
    expect([ask(1, 2), ask(7, 5)]).toEqual([10, undefined]);
    values.leave(0);
    expect(ask(1, 2)).toBeUndefined();
  });
});

describe("the readings of the functions of a program", () => {
  const functions = [
    nested(),
    functionOf({ instrs: [number(3, 2), number(4, 2), times(5, 3, 0), times(6, 4, 0)], terminator: returns(6) }),
    functionOf({ instrs: [times(3, 0, 1), choice(6, 2, [times(4, 0, 1)], [number(5, 1)])], terminator: returns(6) }),
    functionOf(
      { instrs: [number(3, 2)], terminator: goesTo(2) },
      { instrs: [number(4, 1)], terminator: returns(4) },
      { instrs: [times(5, 3, 3)], terminator: returns(5) },
    ),
  ];
  const clean = (fn: IrFunction) =>
    cleanUp(fn, { reuseValues: (packed) => reuseValues(packed, {}, createGvnCounters()) });

  it("change no function, whatever was read before it", () => {
    const alone = functions.map(clean);
    // Copies, which nothing is remembered of.
    const again = structuredClone(functions).reverse().map(clean).reverse();
    expect(again).toEqual(alone);
    expect(alone[1]).not.toBe(functions[1]);
  });

  it("say of a cleaned function what a new reading says", () => {
    const told = (packed: PackedFunction) =>
      packed.blockSources.map((source, block) => {
        const words: unknown[] = [source, packed.terminators[block], ...packed.targetsOf(block)];
        packed.forEachUse(packed.blockUses[block]!, packed.blockUseCount[block]!, (value) => words.push(value));
        packed.forEach(packed.blockFirst[block]!, (instr) => {
          words.push(packed.sources[instr], packed.part[instr], packed.result[instr]);
          words.push(packed.useCount[instr], packed.bufferCount[instr]);
          packed.forEachOperand(instr, (value) => words.push(value));
        });
        return words;
      });
    for (const fn of functions.map(clean)) {
      const reading = readingOf(fn);
      expect(reading.fn).toBe(fn);
      const anew = readFunction(fn, reading.parts);
      expect(told(reading)).toEqual(told(anew));
      expect(reading.valueRange).toBeGreaterThanOrEqual(anew.valueRange);
    }
  });
});

describe("a map by value", () => {
  it("keeps the order in which values were set first", () => {
    const map = new ByValue<string>(4).set(v(3), "a").set(v(1), "b").set(v(3), "c").set(v(9), "d");
    const entries = [
      [3, "c"],
      [1, "b"],
      [9, "d"],
    ];
    expect([...map]).toEqual(entries);
    expect([map.size, map.has(v(0)), map.get(v(9)), [...map.keys()], [...map.values()]]).toEqual([
      3,
      false,
      "d",
      [3, 1, 9],
      ["c", "b", "d"],
    ]);
    const visited: unknown[] = [];
    map.forEach((entry, value) => visited.push([value, entry]));
    expect(visited).toEqual(entries);
  });
});
