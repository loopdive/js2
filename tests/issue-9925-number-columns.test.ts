// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9925) The lists, users and questions that the number passes keep as columns. */
import { describe, expect, it } from "vitest";
import { NumberedQuestions } from "../src/ir/analysis/numbered-questions.js";
import {
  asBlockId,
  asValueId,
  irVal,
  type IrFunction,
  type IrInstr,
  type IrType,
  type IrUnitId,
  type IrValueId,
} from "../src/ir/nodes.js";
import { Kind, Op } from "../src/ir/packed/codes.js";
import { dropInstruction } from "../src/ir/packed/edits.js";
import { NumberLists } from "../src/ir/packed/number-lists.js";
import { onPacked, readingOf, usersIn } from "../src/ir/packed/reading.js";
import { INSTRUCTION_KINDS, kindNumber } from "../src/ir/core/instruction-fields.js";
import { operation, OPERATORS } from "../src/ir/packed/operations.js";

const F64: IrType = irVal({ kind: "f64" });
const value = (number: number): IrValueId => asValueId(number);

/** `return -x`, behind a `-x` that nothing uses, with a parameter that nothing uses. */
function negation(): IrFunction {
  const negate = (result: number): IrInstr => ({
    kind: "unary",
    op: "f64.neg",
    rand: value(0),
    result: value(result),
    resultType: F64,
  });
  return {
    unitId: "unit:negation" as IrUnitId,
    name: "negation",
    params: [
      { value: value(0), type: F64, name: "x" },
      { value: value(3), type: F64, name: "unused" },
    ],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [negate(1), negate(2)],
        terminator: { kind: "return", values: [value(2)] },
      },
    ],
    exported: true,
    valueCount: 6,
  };
}

describe("lists by number", () => {
  it("keep the items of a key in their order", () => {
    const lists = new NumberLists(4, [2, 7, 0, 5, 2, 6]);
    expect([0, 1, 2, 3].map((key) => [...lists.of(key)])).toEqual([[5], [], [7, 6], []]);
  });
});

describe("the users of values", () => {
  it("are known for each value, also for one that nothing defines or uses", () => {
    const fn = negation();
    const { users } = usersIn(fn);
    expect(users.keyCount).toBe(fn.valueCount);
    expect([0, 1, 3, 5].map((each) => users.of(each).length)).toEqual([2, 0, 0, 0]);
  });

  it("are found again after a step that changes the columns", () => {
    const fn = negation();
    const before = usersIn(fn);
    expect(usersIn(fn)).toBe(before);
    const after = onPacked(fn, (packed) => {
      const [first] = [...before.users.of(0)];
      packed.blockFirst[0] = packed.next[first!]!;
      dropInstruction(packed, first!, undefined);
      return true;
    });
    const usersOfX = (each: IrFunction): readonly (number | null)[] =>
      Array.from(usersIn(each).users.of(0), (row) => readingOf(each).sources[row]!.result);
    expect(usersOfX(after)).toEqual([2]);
    expect(usersOfX(fn)).toEqual([1, 2]);
  });
});

describe("the numbers of operations", () => {
  it("are those of `operation`, with the kinds and the operators in front", () => {
    expect(INSTRUCTION_KINDS.map((kind) => Kind[kind])).toEqual(INSTRUCTION_KINDS.map(kindNumber));
    expect(Kind["slot.read"]).toBe(operation("slot.read"));
    expect(Op["f64.add"]).toBe(operation("f64.add"));
    expect(Math.max(...Object.values(Kind), ...Object.values(Op))).toBe(
      INSTRUCTION_KINDS.length + OPERATORS.length - 1,
    );
  });
});

describe("questions with numbers", () => {
  /** Each question is a "yes" if it is a reason, or if one that it rests on is. */
  class Reachable extends NumberedQuestions {
    constructor(
      private readonly restsOn: readonly (readonly number[])[],
      private readonly reasons: ReadonlySet<number>,
      asked: readonly number[],
    ) {
      super(restsOn.length);
      for (const question of asked) this.ask(question);
      this.settle();
    }

    protected answer(question: number): boolean {
      return this.reasons.has(question) || this.restsOn[question]!.some((other) => this.isYes(other));
    }

    get answers(): readonly boolean[] {
      return this.restsOn.map((_, question) => this.isYes(question));
    }
  }

  it("answer yes around a cycle only where a reason enters it", () => {
    const cycle = [[1], [2], [0]];
    expect(new Reachable(cycle, new Set(), [0]).answers).toEqual([false, false, false]);
    expect(new Reachable([[1], [2], [0, 3], []], new Set([3]), [0]).answers).toEqual([true, true, true, true]);
  });

  it("ask everyone again who read a no", () => {
    const readers = [[3], [3], [0, 1], [4], []];
    expect(new Reachable(readers, new Set([4]), [2, 1, 0]).answers).toEqual([true, true, true, true, true]);
  });
});
