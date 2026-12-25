// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Computes integers as i32 (#8891): `WordValues` says which numbers and variables of a function have a word, and this
 * pass gives each of them its i32. A user that takes the word reads the i32, and the f64 that another one reads is
 * widened from it. The f64 forms nobody uses die in the following hygiene round. (#9479) A variable whose integers do not
 * fit a word gets an i64.
 */
import { I32_MAX } from "../analysis/counter-bounds.js";
import { int32Range } from "../analysis/integer-range.js";
import { mapWithRanges } from "../analysis/program-ranges.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { isWordOperator } from "../analysis/operator-ranges.js";
import { ARITHMETIC } from "../analysis/word-operations.js";
import { WordValues } from "../analysis/word-values.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import {
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrSlotRead,
  type IrInstrUnary,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";
import { type Computation, F64, I32, I64, NewValues } from "./new-values.js";
import { rewriteBuffer } from "./rewriting.js";

/** `functions` are all of a program: what its globals can hold follows from what they write. */
export function narrowIntegers(functions: readonly IrFunction[]): readonly IrFunction[] {
  return mapWithRanges(functions, (fn, ranges) => new IntegerNarrowing(fn, ranges).apply());
}

class IntegerNarrowing {
  private readonly values: WordValues;
  /** The i32 of each number that is computed as one. */
  private readonly words = new Map<IrValueId, IrValueId>();
  /** The word that takes the place of an i32 converted from its number. */
  private readonly rename = new Map<IrValueId, IrValueId>();
  private readonly added: NewValues;

  constructor(
    private readonly fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.values = new WordValues(fn, ranges);
    this.added = new NewValues(fn.valueCount);
  }

  apply(): IrFunction {
    const { fn, values } = this;
    const blocks = mapArray(fn.blocks, (block) => {
      const instrs = rewriteBuffer(block.instrs, this.rewriteInstr);
      const terminator = renameTerminatorOperands(block.terminator, this.rename);
      return instrs === block.instrs && terminator === block.terminator ? block : { ...block, instrs, terminator };
    });
    if (blocks === fn.blocks) return fn;
    const slots = fn.slots?.map((slot): IrSlotDef => {
      if (values.isWordSlot(slot.index)) return { ...slot, type: { kind: "i32" } };
      return values.isWideSlot(slot.index) ? { ...slot, type: { kind: "i64" } } : slot;
    });
    return { ...fn, blocks, slots, valueCount: this.added.valueCount };
  }

  /** Rewrites one instruction, whose buffers already are. */
  private readonly rewriteInstr = (instr: IrInstr, out: IrInstr[]): void => {
    const { values, rename } = this;
    const toWord = (value: IrValueId): IrValueId => this.wordOf(value, instr, out);
    if (values.isLeftOver(instr)) return;
    // Where a comparison has one answer only, constant folding takes the arm it decides.
    const constant = instr.kind === "binary" ? this.ranges.constantOf(instr.result!) : undefined;
    if (constant !== undefined) {
      const { result, resultType, site } = instr;
      const kind = values.isF64(result!) ? "f64" : "i32";
      out.push({ kind: "const", value: { kind, value: constant }, result, resultType, site });
    } else if (instr.result !== null && values.isWord(instr.result)) {
      this.defineWord(instr, instr.result, out);
    } else if (instr.kind === "unary" && values.isWordConversion(instr)) {
      this.convertWord(instr, toWord(instr.rand), out);
    } else if (instr.kind === "slot.write" && values.isWordSlot(instr.slotIndex)) {
      out.push(mapDirectUses(instr, toWord));
    } else if (instr.kind === "slot.write" && values.isWideSlot(instr.slotIndex)) {
      out.push({ ...instr, value: this.wideOf(instr.value, instr, out) });
    } else if (instr.kind === "slot.read" && values.isWideSlot(instr.slotIndex)) {
      this.readWide(instr, out);
    } else if (instr.kind === "binary" && values.testedWord(instr) !== undefined) {
      const lhs = toWord(values.testedWord(instr)!);
      out.push({ ...instr, op: "i32.ne", lhs, rhs: this.added.constantWord(0, instr, out) });
    } else if (instr.kind === "binary" && values.wordOperatorOf(instr)) {
      out.push(this.withWords(instr, out));
    } else {
      out.push(renameDirectOperands(instr, rename));
    }
  };

  /**
   * `i32.trunc_sat_f64_s` of a number with a word: it saturates where the word is a uint32 past int32. (#8934) A truth
   * value's word is no number, so its conversion stays.
   */
  private convertWord(instr: IrInstrUnary, word: IrValueId, out: IrInstr[]): void {
    const { ranges, values } = this;
    const { rand, result, site } = instr;
    if (values.isBoolean(word)) {
      out.push(renameDirectOperands(instr, this.rename));
      return;
    }
    if (int32Range(ranges.rangeOf(rand)) || values.divisorOf(rand) !== undefined) {
      this.rename.set(result!, word);
      return;
    }
    const zero = this.added.constantWord(0, { site }, out);
    const condition = this.added.word({ kind: "binary", op: "i32.lt_s", lhs: word, rhs: zero }, { site }, out);
    const whenTrue = this.added.constantWord(I32_MAX, { site }, out);
    out.push({ kind: "select", condition, whenTrue, whenFalse: word, result, resultType: I32, site });
  }

  private defineWord(instr: IrInstr, number: IrValueId, out: IrInstr[]): void {
    if (instr.kind === "unary") {
      // The front end widened a word itself.
      const widened = renameDirectOperands(instr, this.rename) as IrInstrUnary;
      this.words.set(number, widened.rand);
      out.push(widened);
      return;
    }
    const word = this.added.word(this.withWords(instr, out), instr, out);
    this.words.set(number, word);
    if (!this.values.isReadAsNumber(number)) return;
    const isInt32 = int32Range(this.ranges.rangeOf(number)) !== undefined;
    const widened: Computation = isInt32
      ? { kind: "unary", op: "f64.convert_i32_s", rand: word }
      : { kind: "binary", op: "js.shr_u", lhs: word, rhs: this.added.constantWord(0, instr, out) };
    out.push({ ...widened, result: number, resultType: F64, site: instr.site });
  }

  private readWide(read: IrInstrSlotRead, out: IrInstr[]): void {
    const { added } = this;
    const [number, wide] = [read.result!, added.next()];
    out.push({ ...read, result: wide, resultType: I64 });
    this.words.set(number, added.word({ kind: "unary", op: "i32.wrap_i64", rand: wide }, read, out));
    const { site } = read;
    out.push({ kind: "unary", op: "f64.convert_i64_s", rand: wide, result: number, resultType: F64, site });
  }

  /** The i64 of a sum of words. What is `-0` in it adds nothing. */
  private wideOf(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const { added, ranges } = this;
    if (int32Range(ranges.rangeOf(number)))
      return added.wide({ kind: "unary", op: "i64.extend_i32_s", rand: this.wordOf(number, user, out) }, user, out);
    const { op, lhs, rhs } = ranges.defs.get(number) as IrInstrBinary;
    const [left, right] = [this.wideOf(lhs, user, out), this.wideOf(rhs, user, out)];
    return added.wide({ kind: "binary", op: ARITHMETIC.get(op)!.wide, lhs: left, rhs: right }, user, out);
  }

  /** `instr` on the words of its operands. */
  private withWords(instr: IrInstr, out: IrInstr[]): IrInstr {
    if (instr.kind === "if") {
      const [then, otherwise] = [[...instr.then], [...instr.else]];
      const thenValue = this.wordOf(instr.thenValue, instr, then);
      const elseValue = this.wordOf(instr.elseValue, instr, otherwise);
      return { ...instr, then, thenValue, else: otherwise, elseValue };
    }
    const converted = mapDirectUses(instr, (value) => this.wordOf(value, instr, out));
    const op = instr.kind === "binary" ? this.values.wordOperatorOf(instr) : undefined;
    return op && op !== (instr as IrInstrBinary).op ? ({ ...converted, op } as IrInstrBinary) : converted;
  }

  /** An operand of `user` as a word. A number that is not computed as one is converted here. */
  private wordOf(value: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    if (!this.values.isF64(value)) return this.rename.get(value) ?? value;
    const word = this.words.get(value);
    if (word !== undefined) return word;
    const def = this.ranges.defs.get(value);
    const known = def?.kind === "const" && def.value.kind === "f64" ? def.value.value : this.ranges.constantOf(value);
    if (known !== undefined) return this.added.constantWord(known | 0, user, out);
    const divisor = this.values.divisorOf(value);
    if (divisor !== undefined) {
      const lhs = this.wordOf((def as IrInstrBinary).lhs, user, out);
      const rhs = this.added.constantWord(divisor, user, out);
      return this.added.word({ kind: "binary", op: "i32.div_s", lhs, rhs }, user, out);
    }
    if (int32Range(this.ranges.rangeOf(value)))
      return this.added.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: value }, user, out);
    // A bitwise operator converts its operands itself.
    if (user.kind === "binary" && isWordOperator(user.op)) return value;
    return this.added.word(
      { kind: "binary", op: "js.bitor", lhs: value, rhs: this.added.constantWord(0, user, out) },
      user,
      out,
    );
  }
}
