// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes the test that an f64 is an index cheap (#9313). `i32.trunc_sat_f64_s` rounds, converts back and compares to find
 * out whether it has to saturate, and an access does not need that: `analysis/index-variables.ts` tells which
 * conversions only make an index.
 *
 * A variable that a loop moves by a constant gets an i64 beside its f64: the integer it is, or `NO_INDEX` where that is
 * unknown. Its accesses then compare that i64 with the length, unsigned. The i64 is made in front of the outermost loop
 * that reads the variable, and kept inside of that loop only. The f64 stays for every other use. Each step
 * asks an unknown one again, because it can come to be an index: `2147483648 - 1024`, or `1e-20 + 1`, which is 1.
 *
 * The variables are slots, so the pass runs before `slotsToValues` takes slots away.
 */
import {
  indexLoopsOf,
  testedConversionsOf,
  indexStepOf,
  indexVariablesOf,
  testedConversion,
  type IndexLoops,
  type IndexStep,
} from "../analysis/index-variables.js";
import { isLength } from "../analysis/slot-tests.js";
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
import { readSlot, writeSlot } from "../core/statements.js";
import { INTEGER_BIAS } from "../../shared/contracts/integer-bias.js";
import { Op } from "../packed/codes.js";
import { definitionsIn, type Definitions } from "../packed/definitions.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { replaceInstruction, rewriteInstructions } from "../packed/edits.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/reading.js";
import { F64, I64, type InstrSink, type NewValues, PackedNewValues } from "./new-values.js";

/** Less than any integer that steps from an int32 come to. */
const NO_INDEX = -(1n << 62n);

export function convertIndexes(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const defs = definitionsIn(fn);
  const conversions = testedConversionsOf(fn, defs);
  if (!conversions.includes(1)) return fn;
  const variables = indexVariablesOf(fn, defs, conversions);
  return onPacked(fn, (packed) => new IndexConverting(packed, defs, conversions, variables).run());
}

class IndexConverting {
  /** The slot of the i64 beside each variable. */
  private readonly slots: ReadonlyMap<number, IrSlotDef>;
  /** The i64 beside each number that is some steps away from a variable. */
  private readonly indexes = new Map<IrValueId, IrValueId>();
  private readonly added: NewValues;
  private readonly loops: IndexLoops;

  constructor(
    private readonly packed: PackedFunction,
    private readonly defs: Definitions,
    private readonly conversions: Uint8Array,
    variables: readonly number[],
  ) {
    const before = packed.fn.slots ?? [];
    this.slots = new Map(
      variables.map((slot, at) => [
        slot,
        { index: before.length + at, name: `${before[slot]!.name}$index`, type: { kind: "i64" } },
      ]),
    );
    this.added = new PackedNewValues(packed);
    this.loops = indexLoopsOf(packed, new Set(variables));
  }

  /** There is a conversion, and every one changes. */
  run(): boolean {
    const { packed, slots } = this;
    rewriteInstructions(packed, this.rewrite);
    packed.fn = { ...packed.fn, slots: [...(packed.fn.slots ?? []), ...slots.values()] };
    return true;
  }

  private readonly rewrite = (row: number, out: BufferWriter): void => {
    const instr = this.packed.sources[row]!;
    const next =
      instr.kind === "unary"
        ? this.convert(instr, out)
        : instr.kind === "binary"
          ? this.testIndex(instr, out)
          : undefined;
    if (next) replaceInstruction(this.packed, row, next);
    for (const slot of this.loops.read.get(row) ?? []) this.startIndex(slot, instr, out);
    out.add(row);
    if (next || this.loops.around[row] === NONE) return;
    const step = instr.result === null ? undefined : indexStepOf(instr.result, this.defs);
    if (instr.kind === "slot.read") this.readIndex(instr, out);
    else if (instr.kind === "slot.write") this.writeIndex(row, instr, out);
    else if (step) this.moveIndex(instr.result!, step, instr, out);
  };

  private convert(instr: IrInstrUnary, out: BufferWriter): IrInstr | undefined {
    if (!this.conversions[instr.result!]) return undefined;
    const rand = this.indexes.get(instr.rand) ?? this.biasedBits(instr.rand, instr, out);
    return { ...instr, op: "i32.wrap_i64", rand };
  }

  /** In front of `loop`, which reads the variable. */
  private startIndex(variable: number, loop: IrInstr, out: BufferWriter): void {
    const number = this.added.next();
    out.push({ ...readSlot(variable, number, F64), site: loop.site });
    const { index } = this.slots.get(variable)!;
    out.push({ ...writeSlot(index, this.indexOf(number, loop, out)), site: loop.site });
  }

  private readIndex(read: IrInstrSlotRead, out: BufferWriter): void {
    const slot = this.slots.get(read.slotIndex);
    if (!slot) return;
    const result = this.added.next();
    out.push({ ...read, slotIndex: slot.index, result, resultType: I64 });
    this.indexes.set(read.result!, result);
  }

  private writeIndex(row: number, write: IrInstrSlotWrite, out: BufferWriter): void {
    const { around, read } = this.loops;
    const slot = this.slots.get(write.slotIndex);
    if (!slot || !read.get(around[row]!)?.has(write.slotIndex)) return;
    const value = this.indexes.get(write.value) ?? this.indexOf(write.value, write, out);
    out.push({ ...write, slotIndex: slot.index, value });
  }

  private moveIndex(number: IrValueId, { from, by }: IndexStep, user: IrInstr, out: BufferWriter): void {
    const lhs = this.indexes.get(from);
    if (lhs === undefined) return;
    const { added } = this;
    const unknown = added.constantWide(NO_INDEX, user, out);
    const cond = added.word({ kind: "binary", op: "i64.eq", lhs, rhs: unknown }, user, out);
    const [then, otherwise]: IrInstr[][] = [[], []];
    const thenValue = this.indexOf(number, user, then);
    const rhs = added.constantWide(BigInt(by), user, otherwise);
    const elseValue = added.wide({ kind: "binary", op: "i64.add", lhs, rhs }, user, otherwise);
    const moved = added.wide({ kind: "if", cond, then, thenValue, else: otherwise, elseValue }, user, out);
    this.indexes.set(number, moved);
  }

  /** `test` on the i64 beside its key: whether that is an int32, or an index below a length. */
  private testIndex(test: IrInstrBinary, out: BufferWriter): IrInstr | undefined {
    const below = this.testBelowLength(test);
    if (below) {
      const rhs = this.widened("i64.extend_i32_u", below.length, test, out);
      return { ...test, op: "i64.lt_u", lhs: below.index, rhs };
    }
    const conversion = this.conversionTestedBy(test.result!);
    const rhs = conversion === undefined ? undefined : this.indexes.get(this.defs.operandOf(conversion, 0));
    if (rhs === undefined) return undefined;
    return { ...test, op: "i64.eq", lhs: this.widened("i64.extend_i32_s", conversion!, test, out), rhs };
  }

  /** A test by the bits stays, because the i64 of -0 is that of 0. */
  private conversionTestedBy(test: IrValueId): IrValueId | undefined {
    return this.defs.operationOf(test) === Op["f64.eq"] ? testedConversion(test, this.defs) : undefined;
  }

  /** The operands of `f64(i32(key)) == key && i32(key) < length`, where the length is one of a vector or a text. */
  private testBelowLength({ op, lhs, rhs }: IrInstrBinary) {
    const { defs } = this;
    if (op !== "i32.and" || defs.operationOf(rhs) !== Op["i32.lt_u"]) return undefined;
    const conversion = this.conversionTestedBy(lhs);
    if (conversion === undefined || defs.operandOf(rhs, 0) !== conversion) return undefined;
    const index = this.indexes.get(defs.operandOf(conversion, 0));
    const length = defs.operandOf(rhs, 1);
    return index === undefined || !isLength(length, defs) ? undefined : { index, length };
  }

  /** The i64 of a number that nothing is known of. */
  private indexOf(number: IrValueId, user: IrInstr, out: InstrSink): IrValueId {
    const { added } = this;
    const bits = this.biasedBits(number, user, out);
    const word = added.word({ kind: "unary", op: "i32.wrap_i64", rand: bits }, user, out);
    const back = added.number({ kind: "unary", op: "f64.convert_i32_s", rand: word }, user, out);
    const condition = added.word({ kind: "binary", op: "f64.eq", lhs: back, rhs: number }, user, out);
    const whenTrue = this.widened("i64.extend_i32_s", word, user, out);
    const whenFalse = added.constantWide(NO_INDEX, user, out);
    return added.wide({ kind: "select", condition, whenTrue, whenFalse }, user, out);
  }

  /** An i64 with the low 32 bits of an int32 `number`, and with any others for another number. */
  private biasedBits(number: IrValueId, user: IrInstr, out: InstrSink): IrValueId {
    const { added } = this;
    const bias = added.constantNumber(INTEGER_BIAS, user, out);
    const biased = added.number({ kind: "binary", op: "f64.add", lhs: number, rhs: bias }, user, out);
    return added.wide({ kind: "unary", op: "i64.reinterpret_f64", rand: biased }, user, out);
  }

  private widened(
    op: "i64.extend_i32_s" | "i64.extend_i32_u",
    word: IrValueId,
    user: IrInstr,
    out: InstrSink,
  ): IrValueId {
    return this.added.wide({ kind: "unary", op, rand: word }, user, out);
  }
}
