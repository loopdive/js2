// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Computes integers as i32 (#8891): `WordValues` says which numbers and variables of a function have a word, and this
 * pass gives each of them its i32. A user that takes the word reads the i32, and the f64 that another one reads is
 * widened from it. The f64 forms nobody uses die in the following hygiene round.
 */
import { I32_MAX } from "../analysis/counter-bounds.js";
import { int32Range } from "../analysis/integer-range.js";
import { ProgramRanges } from "../analysis/program-ranges.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { WordCalls } from "../analysis/word-calls.js";
import { isWordOperator } from "../analysis/operator-ranges.js";
import { WordValues } from "../analysis/word-values.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import {
  asValueId,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrConst,
  type IrInstrIf,
  type IrInstrUnary,
  type IrTerminatorReturn,
  type IrValueId,
} from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });

/** `functions` are all of a program: what its globals can hold follows from what they write. */
export function narrowIntegers(functions: readonly IrFunction[]): readonly IrFunction[] {
  const program = new ProgramRanges(functions);
  const calls = new WordCalls(functions, program);
  return functions.map((fn) => (fn.asyncPlan ? fn : new IntegerNarrowing(fn, program.rangesOf(fn), calls).apply()));
}

/** An instruction, or one that has yet to get its answer. */
type Computation =
  | IrInstr
  | Pick<IrInstrBinary, "kind" | "op" | "lhs" | "rhs">
  | Pick<IrInstrConst, "kind" | "value">
  | Pick<IrInstrUnary, "kind" | "op" | "rand">;

class IntegerNarrowing {
  private readonly values: WordValues;
  /** The i32 of each number that is computed as one. */
  private readonly words = new Map<IrValueId, IrValueId>();
  /** The word that takes the place of an i32 converted from its number. */
  private readonly rename = new Map<IrValueId, IrValueId>();
  private valueCount: number;

  constructor(
    private readonly fn: IrFunction,
    private readonly ranges: IntegerRanges,
    private readonly calls: WordCalls,
  ) {
    this.values = new WordValues(fn, ranges, calls);
    this.valueCount = fn.valueCount;
  }

  apply(): IrFunction {
    const { fn, values } = this;
    const { signature } = values;
    const entry: IrInstr[] = [];
    const params = this.parameters(entry);
    const blocks = mapArray(fn.blocks, (block, index) => {
      const instrs = this.rewrite(block.instrs);
      const { terminator } = block;
      const last: IrInstr[] = [];
      const next =
        terminator.kind === "return" && signature.result
          ? { ...terminator, values: terminator.values.map((value) => this.wordOf(value, terminator, last)) }
          : renameTerminatorOperands(terminator, this.rename);
      const first = index === 0 ? entry : [];
      if (instrs === block.instrs && next === terminator && first.length === 0) return block;
      return { ...block, instrs: [...first, ...instrs, ...last], terminator: next };
    });
    if (blocks === fn.blocks && params === fn.params) return fn;
    const slots = fn.slots?.map((slot) =>
      values.isWordSlot(slot.index) ? { ...slot, type: { kind: "i32" as const } } : slot,
    );
    const resultTypes = signature.result ? [I32] : fn.resultTypes;
    return { ...fn, params, resultTypes, blocks, slots, valueCount: this.valueCount };
  }

  /** The parameters of the function. `entry` gets what computes the f64 of a word. */
  private parameters(entry: IrInstr[]): IrFunction["params"] {
    const { fn, values } = this;
    return mapArray(fn.params, (param, index) => {
      if (!values.signature.parameters[index]) return param;
      const word = asValueId(this.valueCount++);
      this.words.set(param.value, word);
      if (values.isReadAsNumber(param.value)) this.widen(param.value, word, {}, entry);
      return { ...param, value: word, type: I32 };
    });
  }

  private readonly rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    for (const instr of buffer) this.rewriteInstr(mapNestedBuffers(instr, this.rewrite), out);
    return out.length === buffer.length && out.every((instr, index) => instr === buffer[index]) ? buffer : out;
  };

  /** Rewrites one instruction, whose buffers already are. */
  private rewriteInstr(instr: IrInstr, out: IrInstr[]): void {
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
    } else if (
      (instr.kind === "slot.write" && values.isWordSlot(instr.slotIndex)) ||
      (instr.kind === "early.return" && values.signature.result)
    ) {
      out.push(mapDirectUses(instr, toWord));
    } else if (instr.kind === "binary" && values.testedWord(instr) !== undefined) {
      const lhs = toWord(values.testedWord(instr)!);
      out.push({ ...instr, op: "i32.ne", lhs, rhs: this.constant(0, instr, out) });
    } else if (instr.kind === "call" || (instr.kind === "binary" && values.wordOperatorOf(instr))) {
      out.push(this.withWords(instr, out));
    } else {
      out.push(renameDirectOperands(instr, rename));
    }
  }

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
    const zero = this.constant(0, { site }, out);
    const condition = this.answer({ kind: "binary", op: "i32.lt_s", lhs: word, rhs: zero }, { site }, out);
    const whenTrue = this.constant(I32_MAX, { site }, out);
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
    const word = this.answer(this.withWords(instr, out), instr, out);
    this.words.set(number, word);
    if (this.values.isReadAsNumber(number)) this.widen(number, word, instr, out);
  }

  /** Emits what computes `number` from its `word`. */
  private widen(number: IrValueId, word: IrValueId, { site }: Pick<IrInstr, "site">, out: IrInstr[]): void {
    const isInt32 = int32Range(this.ranges.rangeOf(number)) !== undefined;
    const widened: Computation = isInt32
      ? { kind: "unary", op: "f64.convert_i32_s", rand: word }
      : { kind: "binary", op: "js.shr_u", lhs: word, rhs: this.constant(0, { site }, out) };
    out.push({ ...widened, result: number, resultType: F64, site });
  }

  /** `instr` on the words of its operands. */
  private withWords(instr: IrInstr, out: IrInstr[]): IrInstr {
    if (instr.kind === "if") {
      const [then, thenValue] = this.armWithWord(instr, instr.then, instr.thenValue);
      const [otherwise, elseValue] = this.armWithWord(instr, instr.else, instr.elseValue);
      return { ...instr, then, thenValue, else: otherwise, elseValue };
    }
    if (instr.kind === "call") {
      const { parameters } = this.calls.calledBy(instr);
      const args = mapArray(instr.args, (arg, index) =>
        parameters[index] ? this.wordOf(arg, instr, out) : (this.rename.get(arg) ?? arg),
      );
      return args === instr.args ? instr : { ...instr, args };
    }
    const converted = mapDirectUses(instr, (value) => this.wordOf(value, instr, out));
    const op = instr.kind === "binary" ? this.values.wordOperatorOf(instr) : undefined;
    return op && op !== (instr as IrInstrBinary).op ? ({ ...converted, op } as IrInstrBinary) : converted;
  }

  private armWithWord(instr: IrInstrIf, arm: readonly IrInstr[], value: IrValueId) {
    const instrs = [...arm];
    const word = this.wordOf(value, instr, instrs);
    return [instrs, word] as const;
  }

  /** An operand of `user` as a word. A number that is not computed as one is converted here. */
  private wordOf(value: IrValueId, user: IrInstr | IrTerminatorReturn, out: IrInstr[]): IrValueId {
    if (!this.values.isF64(value)) return this.rename.get(value) ?? value;
    const word = this.words.get(value);
    if (word !== undefined) return word;
    const def = this.ranges.defs.get(value);
    const known = def?.kind === "const" && def.value.kind === "f64" ? def.value.value : this.ranges.constantOf(value);
    if (known !== undefined) return this.constant(known | 0, user, out);
    const divisor = this.values.divisorOf(value);
    if (divisor !== undefined) {
      const lhs = this.wordOf((def as IrInstrBinary).lhs, user, out);
      const rhs = this.constant(divisor, user, out);
      return this.answer({ kind: "binary", op: "i32.div_s", lhs, rhs }, user, out);
    }
    if (int32Range(this.ranges.rangeOf(value)))
      return this.answer({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: value }, user, out);
    // A bitwise operator converts its operands itself.
    if (user.kind === "binary" && isWordOperator(user.op)) return value;
    return this.answer({ kind: "binary", op: "js.bitor", lhs: value, rhs: this.constant(0, user, out) }, user, out);
  }

  private constant(value: number, user: Pick<IrInstr, "site">, out: IrInstr[]): IrValueId {
    return this.answer({ kind: "const", value: { kind: "i32", value } }, user, out);
  }

  /** Emits what computes a new i32 for `user`. */
  private answer(computation: Computation, { site }: Pick<IrInstr, "site">, out: IrInstr[]): IrValueId {
    const result = asValueId(this.valueCount++);
    out.push({ ...computation, result, resultType: I32, site } as IrInstr);
    return result;
  }
}
