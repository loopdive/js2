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
  asValueId,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrConst,
  type IrInstrSelect,
  type IrInstrUnary,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import { irVal } from "../core/types.js";

const I32 = irVal({ kind: "i32" });
const I64 = irVal({ kind: "i64" });
const F64 = irVal({ kind: "f64" });

/** What stands for NaN, and the least i64 that stands for a number. */
const NAN = -(1n << 62n);
const LEAST_NUMBER = BigInt(Number.MIN_SAFE_INTEGER);

export function widenIntegers(fn: IrFunction, program: ProgramRanges): IrFunction {
  return fn.asyncPlan ? fn : new IntegerWidening(fn, program.rangesOfNarrowed(fn)).apply();
}

type Computation =
  | Pick<IrInstrBinary, "kind" | "op" | "lhs" | "rhs">
  | Pick<IrInstrConst, "kind" | "value">
  | Pick<IrInstrSelect, "kind" | "condition" | "whenTrue" | "whenFalse">
  | Pick<IrInstrUnary, "kind" | "op" | "rand">;

const lowBits = (wide: IrValueId): Computation => ({ kind: "unary", op: "i32.wrap_i64", rand: wide });

class IntegerWidening {
  private readonly values: WideValues;
  /** The i64 of a number that is an f64 too, or that another one stands for. */
  private readonly rename = new Map<IrValueId, IrValueId>();
  private valueCount: number;

  constructor(
    private readonly fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.values = new WideValues(fn, ranges);
    this.valueCount = fn.valueCount;
  }

  apply(): IrFunction {
    const { fn, values } = this;
    const blocks = mapArray(fn.blocks, (block) => {
      const instrs = this.rewrite(block.instrs);
      return instrs === block.instrs ? block : { ...block, instrs };
    });
    if (blocks === fn.blocks) return fn;
    const slots = fn.slots?.map((slot) =>
      values.isWideSlot(slot.index) ? { ...slot, type: { kind: "i64" as const } } : slot,
    );
    return { ...fn, blocks, slots, valueCount: this.valueCount };
  }

  private readonly rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    for (const instr of buffer) this.rewriteInstr(mapNestedBuffers(instr, this.rewrite), out);
    return out.length === buffer.length && out.every((instr, index) => instr === buffer[index]) ? buffer : out;
  };

  /** Rewrites one instruction, whose buffers already are. */
  private rewriteInstr(instr: IrInstr, out: IrInstr[]): void {
    const { values } = this;
    const toWide = (value: IrValueId): IrValueId => this.wideOf(value, out);
    const test = indexTestOf(instr, this.ranges.defs);
    if (test && values.isWide(test.number)) {
      const { result, resultType, site } = instr;
      const rhs = this.constant(BigInt(test.length), out);
      out.push({ kind: "binary", op: "i64.lt_u", lhs: toWide(test.number), rhs, result, resultType, site });
    } else if (instr.kind === "slot.write" && values.isWideSlot(instr.slotIndex)) {
      out.push(mapDirectUses(instr, toWide));
    } else if (instr.result !== null && values.isWide(instr.result)) {
      this.defineWide(instr, instr.result, out);
    } else if (instr.kind === "unary" && values.isWide(instr.rand)) {
      const { rand, result, resultType, site } = instr;
      const word = values.isIndex(instr) ? lowBits(toWide(rand)) : this.wordFrom(rand, out);
      out.push({ ...word, result, resultType, site } as IrInstr);
    } else if (instr.kind === "binary" && values.wideRelationOf(instr)) {
      this.compare(instr, values.wideRelationOf(instr)!, out);
    } else if (instr.kind === "binary" && isWordOperator(instr.op)) {
      out.push(mapDirectUses(instr, (operand) => this.wordOf(operand, out)));
    } else {
      out.push(mapDirectUses(instr, (operand) => this.numberOf(operand, out)));
    }
  }

  private defineWide(instr: IrInstr, number: IrValueId, out: IrInstr[]): void {
    const toWide = (value: IrValueId): IrValueId => this.wideOf(value, out);
    switch (instr.kind) {
      case "unary":
        this.rename.set(number, toWide(instr.rand));
        return;
      case "binary":
        out.push({
          ...instr,
          op: WIDE_ARITHMETIC.get(instr.op)!,
          lhs: toWide(instr.lhs),
          rhs: toWide(instr.rhs),
          resultType: I64,
        });
        return;
      case "select":
        out.push({ ...instr, whenTrue: toWide(instr.whenTrue), whenFalse: toWide(instr.whenFalse), resultType: I64 });
        return;
      case "if": {
        const [then, otherwise] = [[...instr.then], [...instr.else]];
        const thenValue = this.wideOf(instr.thenValue, then);
        const elseValue = this.wideOf(instr.elseValue, otherwise);
        out.push({ ...instr, then, thenValue, else: otherwise, elseValue, resultType: I64 });
        return;
      }
      default:
        out.push({ ...instr, resultType: I64 });
    }
  }

  /** NaN is below every number: that answers for it as long as nothing asks whether it is below, or equal to another. */
  private compare(instr: IrInstrBinary, relation: NumberRelation, out: IrInstr[]): void {
    const { lhs, rhs } = instr;
    const [left, right] = [this.wideOf(lhs, out), this.wideOf(rhs, out)];
    const compared = { ...instr, op: numberComparisonOperator(relation, "int64"), lhs: left, rhs: right };
    const isBelow = { eq: rhs, ne: rhs, lt: lhs, le: lhs, gt: rhs, ge: rhs }[relation];
    const isEquality = relation === "eq" || relation === "ne";
    if (!this.values.canBeNaN(isBelow) || (isEquality && !this.values.canBeNaN(lhs))) {
      out.push(compared);
      return;
    }
    const answer = this.answer({ kind: "binary", op: compared.op, lhs: left, rhs: right }, I32, out);
    const isNumber = this.isNumber(isBelow === lhs ? left : right, relation === "ne" ? "i64.lt_s" : "i64.ge_s", out);
    out.push({ ...instr, op: relation === "ne" ? "i32.or" : "i32.and", lhs: answer, rhs: isNumber });
  }

  private isNumber(wide: IrValueId, op: "i64.ge_s" | "i64.lt_s", out: IrInstr[]): IrValueId {
    return this.answer({ kind: "binary", op, lhs: wide, rhs: this.constant(LEAST_NUMBER, out) }, I32, out);
  }

  /** The i64 of an operand. */
  private wideOf(number: IrValueId, out: IrInstr[]): IrValueId {
    if (this.values.isWide(number)) return this.rename.get(number) ?? number;
    const def = this.ranges.defs.get(number)!;
    if (def.kind === "const") {
      const { value } = def.value as { value: number };
      return this.constant(Number.isNaN(value) ? NAN : BigInt(value), out);
    }
    if (def.kind === "unary") return this.answer({ kind: "unary", op: "i64.extend_i32_s", rand: def.rand }, I64, out);
    const { op, lhs, rhs } = def as IrInstrBinary;
    const [left, right] = [this.wordOf(lhs, out), this.wordOf(rhs, out)];
    const rand = this.answer({ kind: "binary", op, lhs: left, rhs: right }, I32, out);
    return this.answer(
      { kind: "unary", op: op === "js.shr_u" ? "i64.extend_i32_u" : "i64.extend_i32_s", rand },
      I64,
      out,
    );
  }

  /** An operand of a bitwise operator. */
  private wordOf(operand: IrValueId, out: IrInstr[]): IrValueId {
    return this.values.isWide(operand) ? this.answer(this.wordFrom(operand, out), I32, out) : operand;
  }

  /** ToInt32 of a number that is computed as an i64, which is 0 for NaN. */
  private wordFrom(number: IrValueId, out: IrInstr[]): Computation {
    const wide = this.wideOf(number, out);
    if (!this.values.canBeNaN(number)) return lowBits(wide);
    const condition = this.isNumber(wide, "i64.ge_s", out);
    const whenTrue = this.answer(lowBits(wide), I32, out);
    const whenFalse = this.answer({ kind: "const", value: { kind: "i32", value: 0 } }, I32, out);
    return { kind: "select", condition, whenTrue, whenFalse };
  }

  private numberOf(operand: IrValueId, out: IrInstr[]): IrValueId {
    if (!this.values.isWide(operand)) return operand;
    const wide = this.wideOf(operand, out);
    const number = this.answer({ kind: "unary", op: "f64.convert_i64_s", rand: wide }, F64, out);
    if (!this.values.canBeNaN(operand)) return number;
    const condition = this.isNumber(wide, "i64.ge_s", out);
    const whenFalse = this.answer({ kind: "const", value: { kind: "f64", value: NaN } }, F64, out);
    return this.answer({ kind: "select", condition, whenTrue: number, whenFalse }, F64, out);
  }

  private constant(value: bigint, out: IrInstr[]): IrValueId {
    return this.answer({ kind: "const", value: { kind: "i64", value } }, I64, out);
  }

  /** Emits what computes a new value. */
  private answer(computation: Computation, resultType: IrType, out: IrInstr[]): IrValueId {
    const result = asValueId(this.valueCount++);
    out.push({ ...computation, result, resultType } as IrInstr);
    return result;
  }
}
