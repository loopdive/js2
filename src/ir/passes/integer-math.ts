// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `-x`, `Math.abs`, `Math.min` and `Math.max` of integers become a difference and a choice (#9320). The passes behind
 * this one compute those as i32 or i64, and have no such form of the f64 operators.
 */
import { numberComparisonOperator, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import { int32Range } from "../analysis/integer-range.js";
import { extremeRelationOf } from "../analysis/number-choices.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { WordOperations } from "../analysis/word-operations.js";
import type { IrInstr, IrInstrIntrinsic, IrInstrUnary, IrValueId } from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { Op } from "../packed/codes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { replaceInstruction, rewriteInstructions } from "../packed/edits.js";
import type { NumberLists } from "../packed/number-lists.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { Users } from "../packed/users.js";
import { type Computation, PackedNewValues } from "./new-values.js";

const BOOLEAN = irVal({ kind: "i32", boolean: true });

/** Answers whether anything changed. */
export function mathOfIntegers(packed: PackedFunction, ranges: IntegerRanges): boolean {
  const integers = new IntegerMath(packed, ranges);
  let changed = false;
  rewriteInstructions(packed, (instr, out) => {
    const object = packed.sources[instr]!;
    const form = integers.formOf(object, out);
    if (form) {
      const { result, resultType, site } = object;
      replaceInstruction(packed, instr, { ...form, result, resultType, site } as IrInstr);
      changed = true;
    }
    out.add(instr);
  });
  return changed;
}

class IntegerMath {
  private readonly fresh: PackedNewValues;
  private readonly operations: WordOperations;
  /** The users of the values, which only `f64.abs` asks for. */
  private readonly users: NumberLists | undefined;

  constructor(
    private readonly packed: PackedFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.fresh = new PackedNewValues(packed);
    this.operations = new WordOperations(ranges);
    if (packed.does(Op["f64.abs"])) this.users = new Users(packed).users;
  }

  /** The integer form of `instr`, whose operands are added to `out`. */
  formOf(instr: IrInstr, out: BufferWriter): Computation | undefined {
    if (instr.kind === "intrinsic") return this.extreme(instr, out);
    if (instr.kind !== "unary") return undefined;
    if (instr.op === "f64.neg") return this.negation(instr, out);
    return instr.op === "f64.abs" ? this.magnitude(instr, out) : undefined;
  }

  /** An answer that has a range is an integer, or a zero whose sign nobody asks for. */
  private negation(instr: IrInstrUnary, out: BufferWriter): Computation | undefined {
    if (!this.ranges.rangeOf(instr.result!)) return undefined;
    return { kind: "binary", op: "f64.sub", lhs: this.zero(instr, out), rhs: instr.rand };
  }

  private magnitude(instr: IrInstrUnary, out: BufferWriter): Computation | undefined {
    const { rand, result } = instr;
    // `abs(x) > 0` is one test of the word.
    if (!this.isInt32(rand) || this.isOnlyTested(result!)) return undefined;
    const zero = this.zero(instr, out);
    const negated = this.fresh.number({ kind: "binary", op: "f64.sub", lhs: zero, rhs: rand }, instr, out);
    return this.choice(["gt", rand, zero], negated, instr, out);
  }

  /** The users of a value all come behind it, so they are as they were. */
  private isOnlyTested(magnitude: IrValueId): boolean {
    const users = this.users!.of(magnitude);
    return (
      users.length > 0 && users.every((user) => this.operations.isTruthTest(this.packed.result[user]! as IrValueId))
    );
  }

  private extreme(instr: IrInstrIntrinsic, out: BufferWriter): Computation | undefined {
    const relation = extremeRelationOf(instr.id);
    if (!relation || !instr.args.every(this.isInt32)) return undefined;
    const [first, second] = instr.args as [IrValueId, IrValueId];
    return this.choice([relation, first, second], second, instr, out);
  }

  /** `lhs`, where the comparison holds. */
  private choice(
    [relation, lhs, rhs]: readonly [NumberRelation, IrValueId, IrValueId],
    whenFalse: IrValueId,
    user: IrInstr,
    out: BufferWriter,
  ): Computation {
    const op = numberComparisonOperator(relation, "f64");
    const condition = this.fresh.define({ kind: "binary", op, lhs, rhs }, BOOLEAN, user, out);
    return { kind: "select", condition, whenTrue: lhs, whenFalse };
  }

  private zero(user: IrInstr, out: BufferWriter): IrValueId {
    return this.fresh.constantNumber(0, user, out);
  }

  private readonly isInt32 = (value: IrValueId): boolean => int32Range(this.ranges.rangeOf(value)) !== undefined;
}
