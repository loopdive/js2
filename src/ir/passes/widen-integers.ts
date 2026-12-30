// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Computes integers past int32 as i64 (#8964): `WideValues` says which numbers and variables of a function are one, and
 * this pass gives them that type. It follows `narrowIntegers`, which takes the ones that an i32 can hold.
 */
import { numberComparisonOperator } from "../../shared/contracts/number-comparisons.js";
import { effectsOnlyRead } from "../analysis/effects.js";
import { indexTestOf } from "../analysis/index-conversions.js";
import { isWordOperator } from "../core/number-operators.js";
import type { ProgramRanges } from "../analysis/program-ranges.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { mayHoldWideValues, type WideRelation, WideValues } from "../analysis/wide-values.js";
import { ARITHMETIC } from "../analysis/word-operations.js";
import type { IrFunction, IrInstr, IrInstrBinary, IrValueId } from "../core/nodes.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import { Op } from "../packed/codes.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import {
  dropInstruction,
  join,
  mapArmValues,
  mapOperands,
  recastInstruction,
  renameOperands,
  replaceInstruction,
  rewriteInstructions,
} from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { RowEffects } from "../packed/row-effects.js";
import { type Computation, I64, PackedNewValues } from "./new-values.js";

/** What stands for NaN, and the least i64 that stands for a number. */
const NAN = -(1n << 62n);
const LEAST_NUMBER = BigInt(Number.MIN_SAFE_INTEGER);

export function widenIntegers(
  fn: IrFunction,
  program: ProgramRanges,
  changedBy: (fn: IrFunction, change: (packed: PackedFunction) => boolean) => IrFunction,
): IrFunction {
  if (fn.asyncPlan || !mayHoldWideValues(fn)) return fn;
  const ranges = program.rangesOfNarrowed(fn);
  const values = new WideValues(fn, ranges);
  return changedBy(fn, (packed) => new IntegerWidening(packed, ranges, values).run());
}

/** What the new instructions take their site from. */
type User = Pick<IrInstr, "site">;

const lowBits = (wide: IrValueId): Computation => ({ kind: "unary", op: "i32.wrap_i64", rand: wide });

class IntegerWidening {
  /** The i64 of a rounded number, which is the one of its operand, and what takes the place of a conversion to i64. */
  private readonly rename = new Map<IrValueId, IrValueId>();
  /** The i64 of each parameter that is needed as one, before a loop reads it. */
  private readonly start: BufferWriter;
  private readonly added: PackedNewValues;
  private readonly effects: RowEffects;
  private changed = false;

  constructor(
    private readonly packed: PackedFunction,
    private readonly ranges: IntegerRanges,
    private readonly values: WideValues,
  ) {
    this.start = new BufferWriter(packed);
    this.added = new PackedNewValues(packed);
    this.effects = new RowEffects(packed);
  }

  /** Answers whether anything changed. */
  run(): boolean {
    const { packed, values } = this;
    rewriteInstructions(packed, this.rewrite);
    for (let block = 0; block < packed.blockCount; block++) this.passOnNumbers(block);
    if (!this.changed) return false;
    packed.blockFirst[0] = join(packed, this.start.first, packed.blockFirst[0]!);
    const slots = packed.fn.slots?.map((slot) =>
      values.isWideSlot(slot.index) ? { ...slot, type: { kind: "i64" as const } } : slot,
    );
    packed.fn = { ...packed.fn, slots };
    return true;
  }

  private readonly rewrite = (row: number, out: BufferWriter): void => {
    const { packed, values } = this;
    const instr = packed.sources[row]!;
    const toWide = (value: IrValueId): IrValueId => this.wideOf(value, instr, out);
    const relation = instr.kind === "binary" && values.wideRelationOf(instr.result!);
    const test = instr.result === null ? undefined : indexTestOf(instr.result, this.ranges.defs);
    // What the branch of an `if` does is done for a fraction too then.
    if (test && values.isWide(test.number) && (instr.kind !== "if" || effectsOnlyRead(this.effects.of(row)))) {
      const { result, resultType, site } = instr;
      const { value, constant } = test.length;
      // The branch may compute the length of a vector.
      if (instr.kind === "if") out.append(packed.bufferOf(row, 0));
      const rhs =
        constant === undefined
          ? this.added.wide({ kind: "unary", op: "i64.extend_i32_u", rand: value }, instr, out)
          : this.added.constantWide(BigInt(constant), instr, out);
      const lhs = toWide(test.number);
      this.replace(row, { kind: "binary", op: "i64.lt_u", lhs, rhs, result, resultType, site }, out);
    } else if (instr.kind === "slot.write" && values.isWideSlot(instr.slotIndex)) {
      this.mapOperands(row, toWide);
      out.add(row);
    } else if (instr.kind === "unary" && values.isWideConversion(instr.result!)) {
      this.passOn(row, toWide(instr.rand));
    } else if (instr.result !== null && values.isWide(instr.result)) {
      this.defineWide(row, instr, out);
    } else if (instr.kind === "unary" && values.isWide(instr.rand) && values.takesLowBits(instr.result!)) {
      const { rand, result, resultType, site } = instr;
      const word = values.isIndex(instr.result!) ? lowBits(toWide(rand)) : this.wordFrom(rand, instr, out);
      this.replace(row, { ...word, result, resultType, site } as IrInstr, out);
    } else if (instr.kind === "binary" && relation) {
      this.compare(row, instr, relation, out);
    } else if (instr.kind === "if" && (values.isWide(instr.thenValue) || values.isWide(instr.elseValue))) {
      this.mapArms(row, (operand, arm) => this.numberOf(operand, instr, arm));
      out.add(row);
    } else {
      const isOfWords = instr.kind === "binary" && isWordOperator(instr.op);
      this.mapOperands(row, (operand) =>
        isOfWords ? this.wordOf(operand, instr, out) : this.numberOf(operand, instr, out),
      );
      out.add(row);
    }
  };

  private replace(row: number, object: IrInstr, out: BufferWriter): void {
    replaceInstruction(this.packed, row, object);
    out.add(row);
    this.changed = true;
  }

  /** `value` stands for the result of `row`. */
  private passOn(row: number, value: IrValueId): void {
    this.rename.set(this.packed.result[row]! as IrValueId, value);
    dropInstruction(this.packed, row, undefined);
    this.changed = true;
  }

  private mapOperands(row: number, map: (value: IrValueId) => IrValueId): void {
    if (mapOperands(this.packed, row, map)) this.changed = true;
  }

  private mapArms(row: number, valueFor: (value: IrValueId, out: BufferWriter) => IrValueId): void {
    mapArmValues(this.packed, row, valueFor);
    this.changed = true;
  }

  /** The values that `block` hands on, as f64. */
  private passOnNumbers(block: number): void {
    const { packed, values } = this;
    const start = packed.blockUses[block]!;
    const numbers = new Map<IrValueId, IrValueId>();
    const out = new BufferWriter(packed, packed.blockFirst[block]!);
    packed.forEachUse(start, packed.blockUseCount[block]!, (value) => {
      if (values.isWide(value)) numbers.set(value, this.numberOf(value, {}, out));
    });
    packed.blockFirst[block] = out.first;
    if (renameOperands(packed, start, packed.blockUseCount[block]!, numbers)) this.changed = true;
  }

  private defineWide(row: number, instr: IrInstr, out: BufferWriter): void {
    const toWide = (value: IrValueId, buffer = out): IrValueId => this.wideOf(value, instr, buffer);
    if (instr.kind === "unary") {
      this.passOn(row, toWide(instr.rand));
      return;
    }
    let wide: IrInstr = { ...instr, resultType: I64 };
    if (wide.kind === "if") this.mapArms(row, toWide);
    else if (wide.kind === "select") {
      const { condition } = wide;
      this.mapOperands(row, (value) => (value === condition ? value : toWide(value)));
    } else if (wide.kind === "binary") {
      this.mapOperands(row, (value) => toWide(value));
      wide = { ...wide, op: ARITHMETIC.get(Op[wide.op])!.wide };
    }
    recastInstruction(this.packed, row, wide);
    out.add(row);
    this.changed = true;
  }

  private ceilingOf(bound: IrValueId): IrValueId {
    const rand = this.added.number({ kind: "unary", op: "f64.ceil", rand: bound }, {}, this.start);
    return this.added.wide({ kind: "unary", op: "i64.trunc_sat_f64_s", rand }, {}, this.start);
  }

  /** NaN is below every number: that answers for it as long as nothing asks whether it is below, or equal to another. */
  private compare(row: number, instr: IrInstrBinary, test: WideRelation, out: BufferWriter): void {
    const lhs = this.wideOf(instr.lhs, instr, out);
    const rhs = test === "belowCeiling" ? this.ceilingOf(instr.rhs) : this.wideOf(instr.rhs, instr, out);
    const relation = test === "belowCeiling" ? "lt" : test;
    const compared = { ...instr, op: numberComparisonOperator(relation, "int64"), lhs, rhs };
    const isBelow = relation === "lt" || relation === "le" ? "lhs" : "rhs";
    if (!this.values.canBeNaN(instr[isBelow])) {
      this.replace(row, compared, out);
      return;
    }
    const answer = this.added.word(compared, instr, out);
    const isNumber = this.isNumber(compared[isBelow], relation === "ne" ? "i64.lt_s" : "i64.ge_s", instr, out);
    this.replace(row, { ...instr, op: relation === "ne" ? "i32.or" : "i32.and", lhs: answer, rhs: isNumber }, out);
  }

  private isNumber(wide: IrValueId, op: "i64.ge_s" | "i64.lt_s", user: User, out: BufferWriter): IrValueId {
    const rhs = this.added.constantWide(LEAST_NUMBER, user, out);
    return this.added.word({ kind: "binary", op, lhs: wide, rhs }, user, out);
  }

  /** The i64 of an operand of `user`. */
  private wideOf(number: IrValueId, user: User, out: BufferWriter): IrValueId {
    if (this.values.isWide(number)) return this.rename.get(number) ?? number;
    const def = this.ranges.defs.get(number);
    if (!def) return this.added.wide({ kind: "unary", op: "i64.trunc_f64_s", rand: number }, {}, this.start);
    if (def.kind === "const") {
      const { value } = def.value as { value: number };
      return this.added.constantWide(Number.isNaN(value) ? NAN : BigInt(value), user, out);
    }
    // What is left is an i32 as a number: widened from it, or the answer of a bitwise operator.
    const rand =
      def.kind === "unary"
        ? def.rand
        : this.added.word(
            mapDirectUses(def, (operand) => this.wordOf(operand, user, out)),
            user,
            out,
          );
    const isUnsigned = def.kind === "binary" && def.op === "js.shr_u";
    const op = isUnsigned ? "i64.extend_i32_u" : "i64.extend_i32_s";
    return this.added.wide({ kind: "unary", op, rand }, user, out);
  }

  /** An operand of a bitwise operator. */
  private wordOf(operand: IrValueId, user: User, out: BufferWriter): IrValueId {
    if (!this.values.isWide(operand)) return operand;
    return this.added.word(this.wordFrom(operand, user, out), user, out);
  }

  /** ToInt32 of a number that is computed as an i64, which is 0 for NaN. */
  private wordFrom(number: IrValueId, user: User, out: BufferWriter): Computation {
    const wide = this.wideOf(number, user, out);
    if (!this.values.canBeNaN(number)) return lowBits(wide);
    const condition = this.isNumber(wide, "i64.ge_s", user, out);
    const whenTrue = this.added.word(lowBits(wide), user, out);
    const whenFalse = this.added.constantWord(0, user, out);
    return { kind: "select", condition, whenTrue, whenFalse };
  }

  /** The f64 of an operand of `user`. */
  private numberOf(operand: IrValueId, user: User, out: BufferWriter): IrValueId {
    if (!this.values.isWide(operand)) return this.rename.get(operand) ?? operand;
    const wide = this.wideOf(operand, user, out);
    const number = this.added.number({ kind: "unary", op: "f64.convert_i64_s", rand: wide }, user, out);
    if (!this.values.canBeNaN(operand)) return number;
    const condition = this.isNumber(wide, "i64.ge_s", user, out);
    const whenFalse = this.added.constantNumber(NaN, user, out);
    return this.added.number({ kind: "select", condition, whenTrue: number, whenFalse }, user, out);
  }
}
