// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `-x`, `Math.abs`, `Math.min` and `Math.max` of integers become a difference and a choice (#9320). The passes behind
 * this one compute those as i32 or i64, and have no such form of the f64 operators.
 */
import { numberComparisonOperator, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import { usesOf } from "../analysis/function-uses.js";
import { int32Range } from "../analysis/integer-range.js";
import { extremeRelationOf } from "../analysis/number-choices.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { WordOperations } from "../analysis/word-operations.js";
import type { IrFunction, IrInstr, IrInstrIntrinsic, IrInstrUnary, IrValueId } from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { FreshValues, rewriteBlocks, type Computation } from "./rewriting.js";

const F64 = irVal({ kind: "f64" });
const BOOLEAN = irVal({ kind: "i32", boolean: true });

export function mathOfIntegers(fn: IrFunction, ranges: IntegerRanges): IrFunction {
  if (fn.asyncPlan) return fn;
  const integers = new IntegerMath(fn, ranges);
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const { result, resultType, site } = instr;
    const form = integers.formOf(instr, out);
    out.push(form ? ({ ...form, result, resultType, site } as IrInstr) : instr);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: integers.fresh.count };
}

class IntegerMath {
  readonly fresh: FreshValues;
  private readonly operations: WordOperations;
  private readonly users: ReadonlyMap<IrValueId, readonly IrInstr[]>;

  constructor(
    fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.fresh = new FreshValues(fn.valueCount);
    this.operations = new WordOperations(ranges);
    this.users = usesOf(fn).users;
  }

  /** The integer form of `instr`, whose operands are added to `out`. */
  formOf(instr: IrInstr, out: IrInstr[]): Computation | undefined {
    if (instr.kind === "intrinsic") return this.extreme(instr, out);
    if (instr.kind !== "unary") return undefined;
    if (instr.op === "f64.neg") return this.negation(instr, out);
    return instr.op === "f64.abs" ? this.magnitude(instr, out) : undefined;
  }

  /** An answer that has a range is an integer, or a zero whose sign nobody asks for. */
  private negation(instr: IrInstrUnary, out: IrInstr[]): Computation | undefined {
    if (!this.ranges.rangeOf(instr.result!)) return undefined;
    return { kind: "binary", op: "f64.sub", lhs: this.zero(instr, out), rhs: instr.rand };
  }

  private magnitude(instr: IrInstrUnary, out: IrInstr[]): Computation | undefined {
    const { rand, result } = instr;
    // `abs(x) > 0` is one test of the word.
    if (!this.isInt32(rand) || this.users.get(result!)?.every(this.operations.isTruthTest)) return undefined;
    const zero = this.zero(instr, out);
    const negated = this.fresh.answer({ kind: "binary", op: "f64.sub", lhs: zero, rhs: rand }, F64, instr, out);
    return this.choice(["gt", rand, zero], negated, instr, out);
  }

  private extreme(instr: IrInstrIntrinsic, out: IrInstr[]): Computation | undefined {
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
    out: IrInstr[],
  ): Computation {
    const op = numberComparisonOperator(relation, "f64");
    const condition = this.fresh.answer({ kind: "binary", op, lhs, rhs }, BOOLEAN, user, out);
    return { kind: "select", condition, whenTrue: lhs, whenFalse };
  }

  private zero(user: IrInstr, out: IrInstr[]): IrValueId {
    return this.fresh.answer({ kind: "const", value: { kind: "f64", value: 0 } }, F64, user, out);
  }

  private readonly isInt32 = (value: IrValueId): boolean => int32Range(this.ranges.rangeOf(value)) !== undefined;
}
