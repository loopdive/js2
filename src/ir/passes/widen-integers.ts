// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Computes integers past int32 as i64 (#8964): `WideValues` says which numbers and variables of a function are one, and
 * this pass gives them that type. It follows `narrowIntegers`, which takes the ones that an i32 can hold.
 */
import { numberComparisonOperator, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import { indexTestOf } from "../analysis/index-conversions.js";
import { isWordOperator } from "../analysis/operator-ranges.js";
import type { ProgramRanges } from "../analysis/program-ranges.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { WIDE_ARITHMETIC, WideValues } from "../analysis/wide-values.js";
import {
  collectTerminatorUses,
  mapArray,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrUnary,
  type IrValueId,
} from "../core/nodes.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import { irVal } from "../core/types.js";
import { renameTerminatorOperands } from "./inline-small.js";
import { FreshValues, rewriteBlocks, withArmValues, type Computation } from "./rewriting.js";

const I32 = irVal({ kind: "i32" });
const I64 = irVal({ kind: "i64" });
const F64 = irVal({ kind: "f64" });

/** What stands for NaN, and the least i64 that stands for a number. */
const NAN = -(1n << 62n);
const LEAST_NUMBER = BigInt(Number.MIN_SAFE_INTEGER);

export function widenIntegers(fn: IrFunction, program: ProgramRanges): IrFunction {
  return fn.asyncPlan ? fn : new IntegerWidening(fn, program.rangesOfNarrowed(fn)).apply();
}

/** What the new instructions take their site from. */
type User = Pick<IrInstr, "site">;

const lowBits = (wide: IrValueId): Computation => ({ kind: "unary", op: "i32.wrap_i64", rand: wide });

class IntegerWidening {
  private readonly values: WideValues;
  /** The i64 of a rounded number, which is the one of its operand, and what takes the place of a conversion to i64. */
  private readonly rename = new Map<IrValueId, IrValueId>();
  /** The i64 of each parameter that is needed as one, before a loop reads it. */
  private readonly start: IrInstr[] = [];
  private readonly fresh: FreshValues;

  constructor(
    private readonly fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.values = new WideValues(fn, ranges);
    this.fresh = new FreshValues(fn.valueCount);
  }

  apply(): IrFunction {
    const { fn, values } = this;
    const rewritten = mapArray(rewriteBlocks(fn, this.rewrite), this.passOnNumbers);
    if (rewritten === fn.blocks) return fn;
    const [entry, ...others] = rewritten as readonly [IrBlock, ...IrBlock[]];
    const blocks = [{ ...entry, instrs: [...this.start, ...entry.instrs] }, ...others];
    const slots = fn.slots?.map((slot) =>
      values.isWideSlot(slot.index) ? { ...slot, type: { kind: "i64" as const } } : slot,
    );
    return { ...fn, blocks, slots, valueCount: this.fresh.count };
  }

  private readonly rewrite = (instr: IrInstr, out: IrInstr[]): void => {
    const { values } = this;
    const toWide = (value: IrValueId): IrValueId => this.wideOf(value, instr, out);
    const test = indexTestOf(instr, this.ranges.defs);
    if (test && values.isWide(test.number)) {
      const { result, resultType, site } = instr;
      const rhs = this.constant(BigInt(test.length), instr, out);
      out.push({ kind: "binary", op: "i64.lt_u", lhs: toWide(test.number), rhs, result, resultType, site });
    } else if (instr.kind === "slot.write" && values.isWideSlot(instr.slotIndex)) {
      out.push(mapDirectUses(instr, toWide));
    } else if (instr.kind === "unary" && values.isWideConversion(instr)) {
      this.rename.set(instr.result!, toWide(instr.rand));
    } else if (instr.result !== null && values.isWide(instr.result)) {
      this.defineWide(instr, instr.result, out);
    } else if (instr.kind === "unary" && values.isWide(instr.rand) && values.takesLowBits(instr)) {
      const { rand, result, resultType, site } = instr;
      const word = values.isIndex(instr) ? lowBits(toWide(rand)) : this.wordFrom(rand, instr, out);
      out.push({ ...word, result, resultType, site } as IrInstr);
    } else if (instr.kind === "binary" && values.wideRelationOf(instr)) {
      this.compare(instr, values.wideRelationOf(instr)!, out);
    } else if (instr.kind === "binary" && isWordOperator(instr.op)) {
      out.push(mapDirectUses(instr, (operand) => this.wordOf(operand, instr, out)));
    } else if (instr.kind === "if" && (values.isWide(instr.thenValue) || values.isWide(instr.elseValue))) {
      out.push(withArmValues(instr, (operand, arm) => this.numberOf(operand, instr, arm)));
    } else {
      out.push(mapDirectUses(instr, (operand) => this.numberOf(operand, instr, out)));
    }
  };

  private readonly passOnNumbers = (block: IrBlock): IrBlock => {
    const wide = collectTerminatorUses(block).filter((value) => this.values.isWide(value));
    if (wide.length === 0) return block;
    const instrs = [...block.instrs];
    const numbers = new Map(wide.map((value) => [value, this.numberOf(value, {}, instrs)]));
    return { ...block, instrs, terminator: renameTerminatorOperands(block.terminator, numbers) };
  };

  private defineWide(instr: IrInstr, number: IrValueId, out: IrInstr[]): void {
    const toWide = (value: IrValueId, buffer = out): IrValueId => this.wideOf(value, instr, buffer);
    switch (instr.kind) {
      case "unary":
        this.rename.set(number, toWide(instr.rand));
        return;
      case "binary": {
        const op = WIDE_ARITHMETIC.get(instr.op)!;
        out.push({ ...instr, op, lhs: toWide(instr.lhs), rhs: toWide(instr.rhs), resultType: I64 });
        return;
      }
      case "select":
        out.push({ ...instr, whenTrue: toWide(instr.whenTrue), whenFalse: toWide(instr.whenFalse), resultType: I64 });
        return;
      case "if":
        out.push({ ...withArmValues(instr, toWide), resultType: I64 });
        return;
      default:
        out.push({ ...instr, resultType: I64 });
    }
  }

  /** NaN is below every number: that answers for it as long as nothing asks whether it is below, or equal to another. */
  private compare(instr: IrInstrBinary, relation: NumberRelation, out: IrInstr[]): void {
    const [lhs, rhs] = [this.wideOf(instr.lhs, instr, out), this.wideOf(instr.rhs, instr, out)];
    const compared = { ...instr, op: numberComparisonOperator(relation, "int64"), lhs, rhs };
    const isBelow = relation === "lt" || relation === "le" ? "lhs" : "rhs";
    if (!this.values.canBeNaN(instr[isBelow])) {
      out.push(compared);
      return;
    }
    const answer = this.fresh.answer(compared, I32, instr, out);
    const isNumber = this.isNumber(compared[isBelow], relation === "ne" ? "i64.lt_s" : "i64.ge_s", instr, out);
    out.push({ ...instr, op: relation === "ne" ? "i32.or" : "i32.and", lhs: answer, rhs: isNumber });
  }

  private isNumber(wide: IrValueId, op: "i64.ge_s" | "i64.lt_s", user: User, out: IrInstr[]): IrValueId {
    const rhs = this.constant(LEAST_NUMBER, user, out);
    return this.fresh.answer({ kind: "binary", op, lhs: wide, rhs }, I32, user, out);
  }

  /** The i64 of an operand of `user`. */
  private wideOf(number: IrValueId, user: User, out: IrInstr[]): IrValueId {
    if (this.values.isWide(number)) return this.rename.get(number) ?? number;
    const def = this.ranges.defs.get(number);
    if (!def) return this.fresh.answer({ kind: "unary", op: "i64.trunc_f64_s", rand: number }, I64, {}, this.start);
    if (def.kind === "const") {
      const { value } = def.value as { value: number };
      return this.constant(Number.isNaN(value) ? NAN : BigInt(value), user, out);
    }
    // What is left is an i32 as a number: widened from it, or the answer of a bitwise operator.
    const rand =
      def.kind === "unary"
        ? def.rand
        : this.fresh.answer(
            mapDirectUses(def, (operand) => this.wordOf(operand, user, out)),
            I32,
            user,
            out,
          );
    const isUnsigned = def.kind === "binary" && def.op === "js.shr_u";
    const op = isUnsigned ? "i64.extend_i32_u" : "i64.extend_i32_s";
    return this.fresh.answer({ kind: "unary", op, rand }, I64, user, out);
  }

  /** An operand of a bitwise operator. */
  private wordOf(operand: IrValueId, user: User, out: IrInstr[]): IrValueId {
    if (!this.values.isWide(operand)) return operand;
    return this.fresh.answer(this.wordFrom(operand, user, out), I32, user, out);
  }

  /** ToInt32 of a number that is computed as an i64, which is 0 for NaN. */
  private wordFrom(number: IrValueId, user: User, out: IrInstr[]): Computation {
    const wide = this.wideOf(number, user, out);
    if (!this.values.canBeNaN(number)) return lowBits(wide);
    const condition = this.isNumber(wide, "i64.ge_s", user, out);
    const whenTrue = this.fresh.answer(lowBits(wide), I32, user, out);
    const whenFalse = this.fresh.answer({ kind: "const", value: { kind: "i32", value: 0 } }, I32, user, out);
    return { kind: "select", condition, whenTrue, whenFalse };
  }

  /** The f64 of an operand of `user`. */
  private numberOf(operand: IrValueId, user: User, out: IrInstr[]): IrValueId {
    if (!this.values.isWide(operand)) return this.rename.get(operand) ?? operand;
    const wide = this.wideOf(operand, user, out);
    const number = this.fresh.answer({ kind: "unary", op: "f64.convert_i64_s", rand: wide }, F64, user, out);
    if (!this.values.canBeNaN(operand)) return number;
    const condition = this.isNumber(wide, "i64.ge_s", user, out);
    const whenFalse = this.fresh.answer({ kind: "const", value: { kind: "f64", value: NaN } }, F64, user, out);
    return this.fresh.answer({ kind: "select", condition, whenTrue: number, whenFalse }, F64, user, out);
  }

  private constant(value: bigint, user: User, out: IrInstr[]): IrValueId {
    return this.fresh.answer({ kind: "const", value: { kind: "i64", value } }, I64, user, out);
  }
}
