// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Computes integers as i32 (#8891): `WordValues` says which numbers and variables of a function have a word, and this
 * pass gives each of them its i32. A user that takes the word reads the i32, and the f64 that another one reads is
 * widened from it. The f64 forms nobody uses die in the following hygiene round.
 */
import { I32_MAX } from "../analysis/counter-bounds.js";
import { indexConversionsOf, indexTestOf } from "../analysis/index-conversions.js";
import { testedConversion } from "../analysis/index-variables.js";
import { int32Range, isWordRange, uint32Range } from "../analysis/integer-range.js";
import type { ProgramRanges } from "../analysis/program-ranges.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { WordCalls } from "../analysis/word-calls.js";
import { isWordOperator } from "../core/number-operators.js";
import { WordValues } from "../analysis/word-values.js";
import {
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrUnary,
  type IrTerminatorReturn,
  type IrValueId,
} from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import {
  dropInstruction,
  join,
  mapArmValues,
  mapOperands,
  mapUses,
  recastInstruction,
  replaceInstruction,
  rewriteBuffer,
} from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/reading.js";
import { type Computation, F64, I32, PackedNewValues } from "./new-values.js";

/** `functions` are all of a program: what its globals can hold follows from what they write. */
export function narrowIntegers(functions: readonly IrFunction[], program: ProgramRanges): readonly IrFunction[] {
  const calls = new WordCalls(functions, program);
  return functions.map((fn) => {
    if (fn.asyncPlan) return fn;
    const ranges = program.rangesOf(fn);
    const values = new WordValues(fn, ranges, calls);
    const isIndex = indexConversionsOf(fn, ranges.defs);
    return onPacked(fn, (packed) => new IntegerNarrowing(packed, ranges, values, calls, isIndex).run());
  });
}

class IntegerNarrowing {
  /** The i32 of each number that is computed as one. */
  private readonly words = new Map<IrValueId, IrValueId>();
  /** The word that takes the place of an i32 converted from its number. */
  private readonly rename = new Map<IrValueId, IrValueId>();
  private readonly added: PackedNewValues;
  private changed = false;

  constructor(
    private readonly packed: PackedFunction,
    private readonly ranges: IntegerRanges,
    private readonly values: WordValues,
    private readonly calls: WordCalls,
    /** 1 for each conversion that only makes an index. A word past int32 is below no length, as what it saturates to. */
    private readonly isIndex: Uint8Array,
  ) {
    this.added = new PackedNewValues(packed);
  }

  /** Answers whether anything changed. */
  run(): boolean {
    const { packed, values } = this;
    const entry = new BufferWriter(packed);
    const params = this.parameters(entry);
    for (let block = 0; block < packed.blockCount; block++) {
      const out = rewriteBuffer(packed, packed.blockFirst[block]!, this.rewrite);
      this.endBlock(block, out);
      packed.blockFirst[block] = out.first;
    }
    if (!this.changed) return false;
    packed.blockFirst[0] = join(packed, entry.first, packed.blockFirst[0]!);
    const slots = packed.fn.slots?.map((slot) =>
      values.isWordSlot(slot.index) ? { ...slot, type: { kind: "i32" as const } } : slot,
    );
    const resultTypes = values.signature.result ? [I32] : packed.fn.resultTypes;
    packed.fn = { ...packed.fn, params, resultTypes, slots, valueCount: packed.valueCount };
    return true;
  }

  /** The parameters of the function. `entry` gets what computes the f64 of a word. */
  private parameters(entry: BufferWriter): IrFunction["params"] {
    const { values } = this;
    return mapArray(this.packed.fn.params, (param, index) => {
      if (!values.signature.parameters[index]) return param;
      const word = this.added.next();
      this.words.set(param.value, word);
      this.changed = true;
      if (values.isReadAsNumber(param.value)) this.widen(param.value, word, {}, entry);
      return { ...param, value: word, type: I32 };
    });
  }

  /** What `block` returns, or hands on. */
  private endBlock(block: number, out: BufferWriter): void {
    const { packed } = this;
    const terminator = packed.terminators[block]!;
    const isWord = terminator.kind === "return" && this.values.signature.result;
    const changed = mapUses(packed, packed.blockUses[block]!, packed.blockUseCount[block]!, (value) =>
      isWord ? this.wordOf(value, terminator, out) : this.renamed(value),
    );
    if (changed) this.changed = true;
  }

  /** The i32 that took the place of `value`, or `value` itself. */
  private renamed(value: IrValueId): IrValueId {
    return this.rename.get(value) ?? value;
  }

  private mapOperands(instr: number, map: (value: IrValueId, index: number) => IrValueId): void {
    if (mapOperands(this.packed, instr, map)) this.changed = true;
  }

  private replace(instr: number, object: IrInstr, out: BufferWriter): void {
    replaceInstruction(this.packed, instr, object);
    out.add(instr);
    this.changed = true;
  }

  /** Something else stands for `instr`, or nobody needs it. */
  private drop(instr: number): void {
    dropInstruction(this.packed, instr, undefined);
    this.changed = true;
  }

  private readonly rewrite = (row: number, out: BufferWriter): void => {
    const { packed, values, rename } = this;
    const instr = packed.sources[row]!;
    const toWord = (value: IrValueId): IrValueId => this.wordOf(value, instr, out);
    if (instr.result !== null && values.isLeftOver(instr.result)) {
      this.drop(row);
      return;
    }
    // Where an operator has one answer only, constant folding goes on from it. An i64 is left to that.
    const isWide = asVal(instr.resultType ?? I32)?.kind === "i64";
    const constant = instr.kind === "binary" && !isWide ? this.ranges.constantOf(instr.result!) : undefined;
    if (constant !== undefined) {
      const { result, resultType, site } = instr;
      const kind = values.isF64(result!) ? "f64" : "i32";
      this.replace(row, { kind: "const", value: { kind, value: constant }, result, resultType, site }, out);
    } else if (instr.result !== null && values.isWord(instr.result)) {
      this.defineWord(row, instr, instr.result, out);
    } else if (instr.kind === "binary" && this.passesWord(instr, out)) {
      this.drop(row);
    } else if (instr.kind === "binary" && instr.op === "i32.and" && this.isTestOfWordIndex(instr.result!)) {
      rename.set(instr.result!, this.renamed(instr.rhs));
      this.drop(row);
    } else if (instr.kind === "binary" && this.numberOfSignTest(instr.result!) !== undefined) {
      const lhs = toWord(this.numberOfSignTest(instr.result!)!);
      this.replace(row, { ...instr, op: "i32.ge_s", lhs, rhs: this.added.constantWord(0, instr, out) }, out);
    } else if (instr.kind === "unary" && values.isWordConversion(instr.result!)) {
      this.convertWord(row, instr, toWord(instr.rand), out);
    } else if (
      (instr.kind === "slot.write" && values.isWordSlot(instr.slotIndex)) ||
      (instr.kind === "early.return" && values.signature.result)
    ) {
      this.mapOperands(row, toWord);
      out.add(row);
    } else if (instr.kind === "binary" && values.testedWord(instr.result!) !== undefined) {
      const lhs = toWord(values.testedWord(instr.result!)!);
      this.replace(row, { ...instr, op: "i32.ne", lhs, rhs: this.added.constantWord(0, instr, out) }, out);
    } else {
      if (instr.kind === "call" || (instr.kind === "binary" && values.wordOperatorOf(instr.result!)))
        this.takeWords(row, instr, out);
      else this.mapOperands(row, (value) => this.renamed(value));
      out.add(row);
    }
  };

  /** `exact(x) & i32(x) < length` for an `x` with a word, which the second test answers alone. */
  private isTestOfWordIndex(value: IrValueId): boolean {
    const test = indexTestOf(value, this.ranges.defs);
    return test !== undefined && isWordRange(this.ranges.rangeOf(test.number));
  }

  /** The `x` of `f64(i32(x)) == x`, where its word may be past int32. So the test asks whether that has no high bit. */
  private numberOfSignTest(value: IrValueId): IrValueId | undefined {
    const conversion = testedConversion(value, this.ranges.defs);
    if (conversion === undefined || !this.values.isWordConversion(conversion)) return undefined;
    return this.values.canSaturate(conversion) ? this.ranges.defs.operandOf(conversion, 0) : undefined;
  }

  /** `i32.trunc_sat_f64_s` of a number with a word: it saturates where the word is a uint32 past int32. */
  private convertWord(row: number, instr: IrInstrUnary, word: IrValueId, out: BufferWriter): void {
    const { result, site } = instr;
    if (!this.values.canSaturate(result!) || this.isIndex[result!]) {
      this.rename.set(result!, word);
      this.drop(row);
      return;
    }
    const zero = this.added.constantWord(0, { site }, out);
    const condition = this.added.word({ kind: "binary", op: "i32.lt_s", lhs: word, rhs: zero }, { site }, out);
    const whenTrue = this.added.constantWord(I32_MAX, { site }, out);
    this.replace(row, { kind: "select", condition, whenTrue, whenFalse: word, result, resultType: I32, site }, out);
  }

  /** An i32 `x | 0` is the word of `x`, which takes its place. */
  private passesWord(instr: IrInstrBinary, out: BufferWriter): boolean {
    const word = this.values.isF64(instr.result!) ? undefined : this.keptWord(instr, out);
    if (word === undefined) return false;
    this.rename.set(instr.result!, word);
    return true;
  }

  /** The word of the `x` that `x | 0` converts, unless only that conversion makes it one. A truth value's is no number. */
  private keptWord(instr: IrInstr, out: BufferWriter): IrValueId | undefined {
    if (instr.kind !== "binary" || instr.op !== "js.bitor" || this.ranges.constantOf(instr.rhs) !== 0) return undefined;
    const word = this.wordOf(instr.lhs, instr, out);
    return this.values.isF64(word) || this.values.isBoolean(word) ? undefined : word;
  }

  private defineWord(row: number, instr: IrInstr, number: IrValueId, out: BufferWriter): void {
    if (instr.kind === "unary") {
      // The front end widened a word itself.
      const word = this.renamed(instr.rand);
      this.mapOperands(row, () => word);
      this.words.set(number, word);
      out.add(row);
      return;
    }
    let word = this.keptWord(instr, out);
    if (word !== undefined) this.drop(row);
    else {
      this.takeWords(row, { ...instr, resultType: I32 }, out);
      word = this.added.next();
      this.packed.result[row] = word;
      out.add(row);
      this.changed = true;
    }
    this.words.set(number, word);
    if (this.values.isReadAsNumber(number)) this.widen(number, word, instr, out);
  }

  /** Emits what computes `number` from its `word`. */
  private widen(number: IrValueId, word: IrValueId, { site }: Pick<IrInstr, "site">, out: BufferWriter): void {
    const isInt32 = int32Range(this.ranges.rangeOf(number)) !== undefined;
    const widened: Computation = isInt32
      ? { kind: "unary", op: "f64.convert_i32_s", rand: word }
      : { kind: "binary", op: "js.shr_u", lhs: word, rhs: this.added.constantWord(0, { site }, out) };
    out.push({ ...widened, result: number, resultType: F64, site });
  }

  /** Gives `row` the words of its operands, and makes it say what `instr` does, with the operator for them. */
  private takeWords(row: number, instr: IrInstr, out: BufferWriter): void {
    const toWord = (value: IrValueId, buffer = out): IrValueId => this.wordOf(value, instr, buffer);
    let taking = instr;
    if (instr.kind === "if") {
      this.mapOperands(row, (value, index) => (index === 0 ? this.renamed(value) : value));
      mapArmValues(this.packed, row, toWord);
    } else if (instr.kind === "call") {
      const { parameters } = this.calls.calledBy(instr);
      this.mapOperands(row, (arg, index) => (parameters[index] ? toWord(arg) : this.renamed(arg)));
    } else {
      this.mapOperands(row, (value) => toWord(value));
      const op = instr.kind === "binary" ? this.values.wordOperatorOf(instr.result!) : undefined;
      if (op) taking = { ...(instr as IrInstrBinary), op };
    }
    recastInstruction(this.packed, row, taking);
  }

  /**
   * An operand of `user` as a word. A number that is not computed as one is converted here, and (#8934) one that is
   * widened from a truth value, whose word is no number: only an operator takes it as it is.
   */
  private wordOf(value: IrValueId, user: IrInstr | IrTerminatorReturn, out: BufferWriter): IrValueId {
    if (!this.values.isF64(value)) return this.renamed(value);
    const word = this.words.get(value);
    if (word !== undefined && (user.kind === "binary" || !this.values.isBoolean(word))) return word;
    const def = this.ranges.defs.get(value);
    const known = def?.kind === "const" && def.value.kind === "f64" ? def.value.value : this.ranges.constantOf(value);
    if (known !== undefined) return this.added.constantWord(known | 0, user, out);
    const divisor = this.values.divisorOf(value);
    if (divisor !== undefined) {
      const lhs = this.wordOf((def as IrInstrBinary).lhs, user, out);
      const rhs = this.wordOf(divisor, user, out);
      return this.added.word({ kind: "binary", op: "i32.div_s", lhs, rhs }, user, out);
    }
    // A slot can stay f64 even when this read is known to fit a word. Above INT32_MAX
    // the signed conversion would saturate instead of preserving the high bit.
    const range = this.ranges.rangeOf(value);
    const op = int32Range(range) ? "i32.trunc_sat_f64_s" : uint32Range(range) ? "i32.trunc_sat_f64_u" : undefined;
    if (op) return this.added.word({ kind: "unary", op, rand: value }, user, out);
    // A bitwise operator converts its operands itself.
    if (user.kind === "binary" && isWordOperator(user.op)) return value;
    return this.added.word(
      { kind: "binary", op: "js.bitor", lhs: value, rhs: this.added.constantWord(0, user, out) },
      user,
      out,
    );
  }
}
