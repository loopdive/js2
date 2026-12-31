// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `-x`, `Math.abs`, `Math.min` and `Math.max` of integers become a difference and a choice (#9320). The passes behind
 * this one compute those as i32 or i64, and have no such form of the f64 operators. A sum with -0 is no work for them.
 */
import { numberComparisonOperator, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import { int32Range } from "../analysis/integer-range.js";
import { extremeRelationOf } from "../analysis/number-choices.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { ROUNDINGS } from "../analysis/wide-values.js";
import { WordOperations } from "../analysis/word-operations.js";
import type { IrInstr, IrInstrBinary, IrInstrIntrinsic, IrInstrUnary, IrValueId } from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { Held, Op } from "../packed/codes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { renameEverywhere, replaceInstruction, rewriteInstructions } from "../packed/edits.js";
import type { NumberLists } from "../packed/number-lists.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { Users } from "../packed/users.js";
import { type Computation, PackedNewValues } from "./new-values.js";

const BOOLEAN = irVal({ kind: "i32", boolean: true });

/** Answers whether anything changed. */
export function mathOfIntegers(packed: PackedFunction, ranges: IntegerRanges): boolean {
  const integers = new IntegerMath(packed, ranges);
  const aliases = new Map<IrValueId, IrValueId>();
  let changed = false;
  rewriteInstructions(packed, (instr, out) => {
    const object = packed.sources[instr]!;
    const form = integers.formOf(object, out);
    if (typeof form === "number") aliases.set(object.result!, aliases.get(form) ?? form);
    else if (form) {
      const { result, resultType, site } = object;
      replaceInstruction(packed, instr, { ...form, result, resultType, site } as IrInstr);
      changed = true;
    }
    out.add(instr);
  });
  // The shared cleanup removes the unused definitions.
  renameEverywhere(packed, aliases);
  return changed || aliases.size > 0;
}

type Form = Computation | IrValueId | undefined;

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
  formOf(instr: IrInstr, out: BufferWriter): Form {
    if (instr.kind === "intrinsic") return this.extreme(instr, out);
    if (instr.kind === "binary") return this.quieted(instr);
    if (instr.kind !== "unary") return undefined;
    if (ROUNDINGS.has(Op[instr.op])) return this.ranges.rangeOf(instr.rand) ? instr.rand : undefined;
    if (instr.op === "f64.neg") return this.negation(instr, out);
    return instr.op === "f64.abs" ? this.magnitude(instr, out) : undefined;
  }

  /** (#10720) `x + -0`, which makes a NaN quiet, is an integer as it is. */
  private quieted({ op, lhs, rhs }: IrInstrBinary): IrValueId | undefined {
    const { defs } = this.ranges;
    const addsNothing = op === "f64.add" && defs.constantIn(rhs) === Held.f64 && Object.is(defs.constantOf(rhs), -0);
    return addsNothing && this.ranges.rangeOf(lhs) ? lhs : undefined;
  }

  /** An answer that has a range is an integer, or a zero whose sign nobody asks for. */
  private negation(instr: IrInstrUnary, out: BufferWriter): Computation | undefined {
    if (!this.ranges.rangeOf(instr.result!)) return undefined;
    return { kind: "binary", op: "f64.sub", lhs: this.zero(instr, out), rhs: instr.rand };
  }

  private magnitude(instr: IrInstrUnary, out: BufferWriter): Computation | undefined {
    const { rand, result } = instr;
    // `abs(x) > 0` is one test of the word.
    if (!int32Range(this.ranges.rangeOf(rand)) || this.isOnlyTested(result!)) return undefined;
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

  private extreme(instr: IrInstrIntrinsic, out: BufferWriter): Form {
    const relation = extremeRelationOf(instr.id);
    if (!relation || instr.provider || instr.args.length !== 2) return undefined;
    const [first, second] = instr.args as [IrValueId, IrValueId];
    const left = this.ranges.rangeOf(first);
    const right = this.ranges.rangeOf(second);
    if (!left || !right) return undefined;
    // A strict separation rules out ties between zeros with different signs.
    if (left.max < right.min) return relation === "lt" ? first : second;
    if (right.max < left.min) return relation === "lt" ? second : first;
    if (!int32Range(left) || !int32Range(right)) return undefined;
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
}
