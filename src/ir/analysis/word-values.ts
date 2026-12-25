// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers of a function are computed as a word (#8891).
 *
 * The word of a number is the i32 that `ToInt32` makes of it: the number modulo 2^32. A bitwise operator answers one.
 * A sum, a difference or a product of integers has the sum, the difference or the product of their words, as long as
 * f64 holds it exactly. A variable or a conditional expression has the one of the value it takes.
 *
 * A user that reads the low 32 bits alone (another bitwise operator, a comparison of two int32) takes the word. For
 * any other user the f64 comes back from the word, which takes a number that is an int32 or a uint32.
 */
import { numberComparisonOf } from "../../shared/contracts/number-comparisons.js";
import {
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrUnary,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import { asVal, irTypeIsBoolean } from "../core/types.js";
import { usesOf, type FunctionUses } from "./function-uses.js";
import { int32Range } from "./integer-range.js";
import { leastFixpointOfQuestions } from "./least-fixpoint.js";
import { isWordOperator } from "./operator-ranges.js";
import type { IntegerRanges } from "./value-ranges.js";
import { isMagnitude, WordOperations } from "./word-operations.js";

const WORD_ARITHMETIC: ReadonlyMap<IrBinop, IrBinop> = new Map([
  ["f64.add", "i32.add"],
  ["f64.sub", "i32.sub"],
  ["f64.mul", "i32.mul"],
]);

export const WIDE_ARITHMETIC: ReadonlyMap<IrBinop, IrBinop> = new Map([
  ["f64.add", "i64.add"],
  ["f64.sub", "i64.sub"],
  ["f64.mul", "i64.mul"],
]);

/** How many operators deep an i64 is computed: each write of a variable has the whole tree of its own. */
const MAX_WIDE_DEPTH = 4;

export class WordValues {
  private readonly operations: WordOperations;
  private readonly parameterTypes: ReadonlyMap<IrValueId, IrType>;
  private readonly uses: FunctionUses;

  constructor(
    fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.operations = new WordOperations(ranges);
    this.parameterTypes = parameterTypesOf(fn);
    this.uses = usesOf(fn);
  }

  isF64(value: IrValueId): boolean {
    return isF64Type(this.typeOf(value));
  }

  /** (#8934) An i32 whose type says that it is a truth value: a callable that takes a position does not take it. */
  isBoolean(value: IrValueId): boolean {
    const type = this.typeOf(value);
    return type !== null && irTypeIsBoolean(type);
  }

  private typeOf(value: IrValueId): IrType | null {
    const def = this.ranges.defs.get(value);
    return def ? def.resultType : (this.parameterTypes.get(value) ?? null);
  }

  /** The number is computed as its word. */
  isWord(value: IrValueId): boolean {
    if (!this.isF64(value) || this.staysNumber(value)) return false;
    const def = this.ranges.defs.get(value)!;
    // Its operation answers a word already, which only a user of the word makes a difference to.
    const answersWord =
      (def.kind === "binary" && isWordOperator(def.op)) || (def.kind === "unary" && def.op === "f64.convert_i32_s");
    return !answersWord || this.usersOf(value).some((user) => this.takesWord(user, value));
  }

  isWordSlot(slot: number): boolean {
    return !this.staysNumberSlot(slot);
  }

  /** The number is an integer that i64 computes from int32. */
  private isSumOfWords(number: IrValueId): boolean {
    return this.ranges.rangeOf(number) !== undefined && this.isComputedFromWords(number, MAX_WIDE_DEPTH);
  }

  private isComputedFromWords(number: IrValueId, depth: number): boolean {
    if (int32Range(this.ranges.rangeOf(number))) return true;
    const def = this.ranges.defs.get(number);
    if (depth === 0 || def?.kind !== "binary" || !WIDE_ARITHMETIC.has(def.op)) return false;
    if (!this.operations.isExact(number)) return false;
    return [def.lhs, def.rhs].every((operand) => this.isComputedFromWords(operand, depth - 1));
  }

  /** The operator that takes the words of the operands, where `instr` takes them. */
  wordOperatorOf(instr: IrInstrBinary): IrBinop | undefined {
    if (isWordOperator(instr.op)) return instr.op;
    if (WORD_ARITHMETIC.has(instr.op)) return this.isWord(instr.result!) ? WORD_ARITHMETIC.get(instr.op) : undefined;
    return this.staysNumber(instr.lhs) && this.staysNumber(instr.rhs)
      ? undefined
      : this.operations.wordComparisonOf(instr);
  }

  /** The number that `instr` tells from zero, where its word does. */
  testedWord(instr: IrInstrBinary): IrValueId | undefined {
    const number = this.operations.testedNumber(instr);
    return number !== undefined && this.isWord(number) ? number : undefined;
  }

  /** `instr` converts a number to an i32 that its word gives. */
  isWordConversion({ op, rand }: IrInstrUnary): boolean {
    if (op !== "i32.trunc_sat_f64_s") return false;
    return this.divisorOf(rand) !== undefined || (this.isWord(rand) && this.operations.isInWord(rand));
  }

  divisorOf(number: IrValueId): number | undefined {
    return this.operations.divisorOf(number);
  }

  /** `instr` computes a quotient or a magnitude, and all its users take words of what it is computed from. */
  isLeftOver(instr: IrInstr): boolean {
    const { result } = instr;
    if (result === null || this.isReadAsNumber(result)) return false;
    return this.divisorOf(result) !== undefined || (isMagnitude(instr) && this.usersOf(result).every(this.isTest));
  }

  // The questions below look for a reason against the word, so a cycle of variables that no reason enters has words.
  private readonly solved = leastFixpointOfQuestions();

  /** Some user takes the f64, which is widened from the word if the number has one. */
  readonly isReadAsNumber = this.solved(
    (number: IrValueId): boolean =>
      this.uses.passedOn.has(number) || this.usersOf(number).some((user) => this.takesNumber(user, number)),
  );

  /** The number is computed as an f64. */
  private readonly staysNumber = this.solved((number: IrValueId): boolean => {
    if (this.isReadAsNumber(number) && !this.operations.isInWord(number)) return true;
    const def = this.ranges.defs.get(number);
    switch (def?.kind) {
      case "slot.read":
        return this.staysNumberSlot(def.slotIndex);
      case "if":
        return this.staysNumber(def.thenValue) && this.staysNumber(def.elseValue);
      case "select":
        return this.staysNumber(def.whenTrue) && this.staysNumber(def.whenFalse);
      case "unary":
        return def.op !== "f64.convert_i32_s";
      case "binary":
        if (isWordOperator(def.op)) return false;
        if (!WORD_ARITHMETIC.has(def.op) || !this.operations.isExact(number)) return true;
        return this.staysNumber(def.lhs) && this.staysNumber(def.rhs);
      default:
        return true;
    }
  });

  private readonly staysNumberSlot = this.solved((slot: number): boolean => {
    const { reads, writes } = this.uses.slots.get(slot)!;
    if (!writes) return true;
    const asNumber = reads.filter(this.isReadAsNumber);
    if (!asNumber.every((read) => this.operations.isInWord(read))) return true;
    return asNumber.length > 0 && writes.every(this.staysNumber);
  });

  /**
   * (#9479) The slot holds integers that a word is too small for. They are computed as i64, from words to words: `c` in
   * `s = a[i] + c; c = (s >> 28) + p * q`. In f64 each pass of a loop would wait for two conversions.
   */
  readonly isWideSlot = this.solved((slot: number): boolean => {
    const { reads, writes } = this.uses.slots.get(slot)!;
    if (!writes?.length || this.isWordSlot(slot) || !writes.every((value) => this.isSumOfWords(value))) return false;
    return reads.some((read) => this.usersOf(read).some((user) => this.takesWord(user, read)));
  });

  /** `user` takes the f64 of `number`, not its word. */
  private takesNumber(user: IrInstr, number: IrValueId): boolean {
    switch (user.kind) {
      case "slot.write":
        return this.staysNumberSlot(user.slotIndex);
      case "if":
      case "select":
        return this.staysNumber(user.result!);
      case "unary":
        if (user.op !== "i32.trunc_sat_f64_s") return !this.isLeftOver(user);
        return !this.operations.isInWord(number) && this.divisorOf(number) === undefined;
      case "binary":
        return this.operatorTakesNumber(user);
      default:
        return true;
    }
  }

  private operatorTakesNumber(user: IrInstrBinary): boolean {
    if (isWordOperator(user.op)) return false;
    const tested = this.operations.testedNumber(user);
    if (tested !== undefined) return this.staysNumber(tested);
    if (numberComparisonOf(user.op))
      return !this.operations.wordComparisonOf(user) || (this.staysNumber(user.lhs) && this.staysNumber(user.rhs));
    return this.divisorOf(user.result!) === undefined ? this.staysNumber(user.result!) : !this.isLeftOver(user);
  }

  /** `user` takes the word of `number`, or it is left over and its own users take that word. */
  private takesWord(user: IrInstr, number: IrValueId): boolean {
    if (!this.takesNumber(user, number)) return true;
    if (user.result === null) return false;
    if (isMagnitude(user)) return this.usersOf(user.result).some(this.isTest);
    const isQuotient = this.divisorOf(user.result) !== undefined;
    return isQuotient && this.usersOf(user.result).some((own) => !this.takesNumber(own, user.result!));
  }

  private readonly isTest = (user: IrInstr): boolean =>
    user.kind === "binary" && this.operations.testedNumber(user) !== undefined;

  private usersOf(value: IrValueId): readonly IrInstr[] {
    return this.uses.users.get(value) ?? [];
  }
}

const isF64Type = (type: IrType | null): boolean => type !== null && asVal(type)?.kind === "f64";

function parameterTypesOf({ params, blocks }: IrFunction): ReadonlyMap<IrValueId, IrType> {
  const passed = blocks.flatMap(({ blockArgs, blockArgTypes }) =>
    blockArgs.map((value, index) => ({ value, type: blockArgTypes[index]! })),
  );
  return new Map([...params, ...passed].map(({ value, type }) => [value, type]));
}
