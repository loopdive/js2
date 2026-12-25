// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes the test that an f64 is an index cheap (#9313). `i32.trunc_sat_f64_s` rounds, converts back and compares to find
 * out whether it has to saturate, and an access does not need that: `analysis/index-variables.ts` tells which
 * conversions only make an index.
 *
 * A variable that a loop moves by a constant gets an i64 beside its f64: the integer it is, or `NO_INDEX` where that is
 * unknown. Its accesses then compare that i64 with the length, unsigned. The f64 stays for every other use. Each step
 * asks an unknown one again, because it can come to be an index: `2147483648 - 1024`, or `1e-20 + 1`, which is 1.
 *
 * The variables are slots, so the pass runs before `slotsToValues` takes slots away.
 */
import { usesOf } from "../analysis/function-uses.js";
import {
  indexConversionsOf,
  indexStepOf,
  indexVariablesOf,
  testedConversion,
  type IndexStep,
} from "../analysis/index-variables.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import type {
  IrFunction,
  IrInstr,
  IrInstrBinary,
  IrInstrSlotRead,
  IrInstrSlotWrite,
  IrInstrUnary,
  IrSlotDef,
  IrValueId,
} from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { FreshValues, rewriteBlocks } from "./rewriting.js";

const I32 = irVal({ kind: "i32" });
const I64 = irVal({ kind: "i64" });
const F64 = irVal({ kind: "f64" });

/**
 * Added to an integer below 2^51, it gives an f64 whose low 32 bits are the ones of the integer. Any other number gives
 * some low 32 bits, so converting them back tells whether they are the number.
 */
const INTEGER_BIAS = 2 ** 52 + 2 ** 51;

/** Less than any integer that steps from an int32 come to. */
const NO_INDEX = -(1n << 62n);

export function convertIndexes(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const defs = definitionsOf(fn);
  const uses = usesOf(fn);
  const conversions = indexConversionsOf(fn, defs, uses);
  if (conversions.size === 0) return fn;
  return new IndexConverting(fn, defs, conversions, indexVariablesOf(fn, defs, uses, conversions)).apply();
}

class IndexConverting {
  /** The slot of the i64 beside each variable. */
  private readonly slots: ReadonlyMap<number, IrSlotDef>;
  /** The i64 beside each number that is some steps away from a variable. */
  private readonly indexes = new Map<IrValueId, IrValueId>();
  private readonly fresh: FreshValues;

  constructor(
    private readonly fn: IrFunction,
    private readonly defs: IrDefinitions,
    private readonly conversions: ReadonlySet<IrInstrUnary>,
    variables: ReadonlySet<number>,
  ) {
    const first = fn.slots?.length ?? 0;
    this.slots = new Map(
      [...variables].map((slot, at) => [
        slot,
        { index: first + at, name: `${fn.slots![slot]!.name}$index`, type: { kind: "i64" } },
      ]),
    );
    this.fresh = new FreshValues(fn.valueCount);
  }

  apply(): IrFunction {
    const { fn } = this;
    const blocks = rewriteBlocks(fn, this.rewrite);
    return { ...fn, blocks, slots: [...(fn.slots ?? []), ...this.slots.values()], valueCount: this.fresh.count };
  }

  private readonly rewrite = (instr: IrInstr, out: IrInstr[]): void => {
    if (instr.kind === "unary" && this.conversions.has(instr)) {
      const rand = this.indexes.get(instr.rand) ?? this.biasedBits(instr.rand, instr, out);
      out.push({ ...instr, op: "i32.wrap_i64", rand });
      return;
    }
    if (instr.kind === "binary" && this.testIndex(instr, out)) return;
    out.push(instr);
    const step = indexStepOf(instr, this.defs);
    if (instr.kind === "slot.read") this.readIndex(instr, out);
    else if (instr.kind === "slot.write") this.writeIndex(instr, out);
    else if (step) this.moveIndex(instr.result!, step, instr, out);
  };

  private readIndex(read: IrInstrSlotRead, out: IrInstr[]): void {
    const slot = this.slots.get(read.slotIndex);
    if (!slot) return;
    const result = this.fresh.next();
    out.push({ ...read, slotIndex: slot.index, result, resultType: I64 });
    this.indexes.set(read.result!, result);
  }

  private writeIndex(write: IrInstrSlotWrite, out: IrInstr[]): void {
    const slot = this.slots.get(write.slotIndex);
    if (!slot) return;
    const value = this.indexes.get(write.value) ?? this.indexOf(write.value, write, out);
    out.push({ ...write, slotIndex: slot.index, value });
  }

  private moveIndex(number: IrValueId, { from, by }: IndexStep, user: IrInstr, out: IrInstr[]): void {
    const lhs = this.indexes.get(from);
    if (lhs === undefined) return;
    const { fresh } = this;
    const unknown = this.constant(NO_INDEX, user, out);
    const cond = fresh.answer({ kind: "binary", op: "i64.eq", lhs, rhs: unknown }, I32, user, out);
    const [then, otherwise]: IrInstr[][] = [[], []];
    const thenValue = this.indexOf(number, user, then);
    const rhs = this.constant(BigInt(by), user, otherwise);
    const elseValue = fresh.answer({ kind: "binary", op: "i64.add", lhs, rhs }, I64, user, otherwise);
    const moved = fresh.answer({ kind: "if", cond, then, thenValue, else: otherwise, elseValue }, I64, user, out);
    this.indexes.set(number, moved);
  }

  /** `test` on the i64 beside its key: whether that is an int32, or an index below a length. */
  private testIndex(test: IrInstrBinary, out: IrInstr[]): boolean {
    const below = this.testBelowLength(test);
    if (below) {
      const rhs = this.widened("i64.extend_i32_u", below.length, test, out);
      out.push({ ...test, op: "i64.lt_u", lhs: below.index, rhs });
      return true;
    }
    const conversion = testedConversion(test, this.defs);
    const rhs = conversion && this.indexes.get(conversion.rand);
    if (rhs === undefined) return false;
    out.push({ ...test, op: "i64.eq", lhs: this.widened("i64.extend_i32_s", conversion!.result!, test, out), rhs });
    return true;
  }

  /** The operands of `f64(i32(key)) == key && i32(key) < length`, where the length is one of a vector. */
  private testBelowLength({ op, lhs, rhs }: IrInstrBinary) {
    const [isInt32, isBelow] = [this.defs.get(lhs), this.defs.get(rhs)];
    if (op !== "i32.and" || isInt32?.kind !== "binary" || isBelow?.kind !== "binary") return undefined;
    const conversion = testedConversion(isInt32, this.defs);
    const index = conversion && this.indexes.get(conversion.rand);
    const isTest = isBelow.op === "i32.lt_u" && isBelow.lhs === conversion?.result;
    if (index === undefined || !isTest || this.defs.get(isBelow.rhs)?.kind !== "vec.len") return undefined;
    return { index, length: isBelow.rhs };
  }

  /** The i64 of a number that nothing is known of. */
  private indexOf(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const { fresh } = this;
    const bits = this.biasedBits(number, user, out);
    const word = fresh.answer({ kind: "unary", op: "i32.wrap_i64", rand: bits }, I32, user, out);
    const back = fresh.answer({ kind: "unary", op: "f64.convert_i32_s", rand: word }, F64, user, out);
    const condition = fresh.answer({ kind: "binary", op: "f64.eq", lhs: back, rhs: number }, I32, user, out);
    const whenTrue = this.widened("i64.extend_i32_s", word, user, out);
    const whenFalse = this.constant(NO_INDEX, user, out);
    return fresh.answer({ kind: "select", condition, whenTrue, whenFalse }, I64, user, out);
  }

  /** An i64 with the low 32 bits of an int32 `number`, and with any others for another number. */
  private biasedBits(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const { fresh } = this;
    const bias = fresh.answer({ kind: "const", value: { kind: "f64", value: INTEGER_BIAS } }, F64, user, out);
    const biased = fresh.answer({ kind: "binary", op: "f64.add", lhs: number, rhs: bias }, F64, user, out);
    return fresh.answer({ kind: "unary", op: "i64.reinterpret_f64", rand: biased }, I64, user, out);
  }

  private widened(
    op: "i64.extend_i32_s" | "i64.extend_i32_u",
    word: IrValueId,
    user: IrInstr,
    out: IrInstr[],
  ): IrValueId {
    return this.fresh.answer({ kind: "unary", op, rand: word }, I64, user, out);
  }

  private constant(value: bigint, user: IrInstr, out: IrInstr[]): IrValueId {
    return this.fresh.answer({ kind: "const", value: { kind: "i64", value } }, I64, user, out);
  }
}
