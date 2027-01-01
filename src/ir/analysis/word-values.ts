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
import type { IrBinop, IrFunction, IrInstrCall, IrValueId } from "../core/nodes.js";
import { comparisonOf, Held, isWordOperation, Kind, Op, operatorOfWords } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf, usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import { int32Range } from "./integer-range.js";
import { NumberedQuestions } from "./numbered-questions.js";
import type { IntegerRanges } from "./value-ranges.js";
import type { WordCalls, WordSignature } from "./word-calls.js";
import { ARITHMETIC, WordOperations } from "./word-operations.js";

/**
 * All of it is found before the function changes. The questions look for a reason against the word, so a cycle of
 * variables that no reason enters has words. There are two for each value and one for each slot:
 *
 * - whether some user takes the f64, which is widened from the word if the number has one,
 * - whether the number is computed as an f64,
 * - whether the slot holds an f64.
 */
export class WordValues extends NumberedQuestions {
  /** Which numbers the function gets and returns as words. */
  readonly signature: WordSignature;

  private readonly packed: PackedFunction;
  private readonly defs: Definitions;
  private readonly operations: WordOperations;
  private readonly uses: Users;
  /** 1 for a parameter that is a word. */
  private readonly isWordParameter: Uint8Array;
  /** 1 for a number that a block hands on as an f64. A result that is a word is no use of the f64. */
  private readonly isPassedOn: Uint8Array;
  /** 1 for what the function returns behind its last instruction. */
  private readonly isAnswer: Uint8Array;
  private readonly words: Uint8Array;
  private readonly leftOver: Uint8Array;

  constructor(
    fn: IrFunction,
    private readonly ranges: IntegerRanges,
    private readonly calls: WordCalls,
  ) {
    const { range } = ranges.defs;
    super(2 * range + (fn.slots?.length ?? 0));
    this.packed = readingOf(fn);
    this.defs = ranges.defs;
    this.signature = calls.signatureOf(fn);
    this.operations = new WordOperations(ranges);
    this.uses = usersIn(fn);
    this.isWordParameter = new Uint8Array(range);
    this.isPassedOn = new Uint8Array(range);
    this.isAnswer = new Uint8Array(range);
    this.words = new Uint8Array(range);
    this.leftOver = new Uint8Array(range);
    fn.params.forEach(({ value }, index) => (this.isWordParameter[value] = this.signature.parameters[index] ? 1 : 0));
    this.packed.markTerminatorUses(this.isAnswer, true);
    this.packed.markTerminatorUses(this.isPassedOn, false);
    if (!this.signature.result) this.packed.markTerminatorUses(this.isPassedOn, true);
    this.solve();
  }

  private solve(): void {
    const { range } = this.defs;
    for (let value = 0 as IrValueId; value < range; value++) {
      if (!this.isF64(value)) continue;
      this.ask(value);
      this.ask(range + value);
    }
    for (let slot = 0; slot < this.uses.isPlainSlot.length; slot++) this.ask(2 * range + slot);
    this.settle();
    for (let value = 0 as IrValueId; value < range; value++) {
      if (!this.isF64(value)) continue;
      if (this.isComputedAsWord(value)) this.words[value] = 1;
      if (this.isUnused(value)) this.leftOver[value] = 1;
    }
  }

  isF64(value: IrValueId): boolean {
    return this.defs.isF64(value);
  }

  /** (#8934) An i32 whose type says that it is a truth value: a callable that takes a position does not take it. */
  isBoolean(value: IrValueId): boolean {
    return this.defs.heldIn(value) === Held.truth;
  }

  /** The number is computed as its word. */
  isWord(value: IrValueId): boolean {
    return this.words[value] === 1;
  }

  isWordSlot(slot: number): boolean {
    return !this.staysNumberSlot(slot);
  }

  /** Some user takes the f64 of the number, which is widened from the word if it has one. */
  isReadAsNumber(number: IrValueId): boolean {
    return this.isYes(number);
  }

  /** The operator that takes the words of the operands, where the one that answers `value` takes them. */
  wordOperatorOf(value: IrValueId): IrBinop | undefined {
    const { defs } = this;
    const operator = defs.operationOf(value);
    const ofWords = operatorOfWords(operator);
    if (ofWords) return ofWords;
    const arithmetic = ARITHMETIC.get(operator);
    if (arithmetic) return this.isWord(value) ? arithmetic.word : undefined;
    if (comparisonOf(operator)?.operands !== "f64" || this.areBothNumbers(value)) return undefined;
    return this.operations.wordComparisonOf(value);
  }

  /** The number that `value` tells from zero, where its word does. */
  testedWord(value: IrValueId): IrValueId | undefined {
    const number = this.operations.testedNumber(value);
    return number !== undefined && this.isWord(number) ? number : undefined;
  }

  /** `value` is a number converted to an i32 that its word gives. */
  isWordConversion(value: IrValueId): boolean {
    const number = this.defs.operandUnder(Op["i32.trunc_sat_f64_s"], value);
    if (number === undefined) return false;
    return this.divisorOf(number) !== undefined || (this.isWord(number) && this.operations.isInWord(number));
  }

  /** A word conversion saturates where its number is past int32, as a uint32 can be. */
  canSaturate(conversion: IrValueId): boolean {
    const number = this.defs.operandOf(conversion, 0);
    return this.divisorOf(number) === undefined && int32Range(this.ranges.rangeOf(number)) === undefined;
  }

  divisorOf(number: IrValueId): IrValueId | undefined {
    return this.operations.divisorOf(number);
  }

  /** `value` is a quotient or a magnitude, and all its users take words of what it is computed from. */
  isLeftOver(value: IrValueId): boolean {
    return this.leftOver[value] === 1;
  }

  private isUnused(value: IrValueId): boolean {
    if (this.divisorOf(value) !== undefined) return !this.isReadAsNumber(value);
    return (
      this.operations.isMagnitude(value) &&
      !this.isReadAsNumber(value) &&
      !this.isAnswer[value] &&
      this.usersOf(value).every(this.isTruthTest, this)
    );
  }

  private isComputedAsWord(value: IrValueId): boolean {
    if (this.staysNumber(value)) return false;
    // Its operation answers a word already, which only a user of the word makes a difference to.
    const operator = this.defs.operationOf(value);
    const answersWord = isWordOperation(operator) || operator === Op["f64.convert_i32_s"];
    return !answersWord || this.usersOf(value).some((user) => this.takesWord(user, value));
  }

  protected answer(question: number): boolean {
    const { range } = this.defs;
    if (question < range) return this.hasNumberUser(question as IrValueId);
    if (question < 2 * range) return this.hasToBeNumber((question - range) as IrValueId);
    return this.hasToBeNumberSlot(question - 2 * range);
  }

  /** The number is computed as an f64. */
  private staysNumber(value: IrValueId): boolean {
    return this.isYes(this.defs.range + value);
  }

  private staysNumberSlot(slot: number): boolean {
    return this.isYes(2 * this.defs.range + slot);
  }

  private areBothNumbers(value: IrValueId, first = 0): boolean {
    const { defs } = this;
    return this.staysNumber(defs.operandOf(value, first)) && this.staysNumber(defs.operandOf(value, first + 1));
  }

  private hasNumberUser(number: IrValueId): boolean {
    return this.isPassedOn[number] === 1 || this.usersOf(number).some((user) => this.takesNumber(user, number));
  }

  private hasToBeNumber(number: IrValueId): boolean {
    if (this.isReadAsNumber(number) && !this.operations.isInWord(number)) return true;
    const { defs } = this;
    switch (defs.kindOf(number)) {
      case Kind["slot.read"]:
        return this.staysNumberSlot(defs.slotOf(number));
      case Kind.if:
      case Kind.select:
        return this.areBothNumbers(number, 1);
      case Kind.unary:
        return defs.operationOf(number) !== Op["f64.convert_i32_s"];
      case Kind.call:
        return !this.calls.calledBy(defs.get(number) as IrInstrCall).result;
      case Kind.binary:
        if (isWordOperation(defs.operationOf(number))) return false;
        if (!ARITHMETIC.has(defs.operationOf(number)) || !this.operations.isExact(number)) return true;
        return this.areBothNumbers(number);
      default:
        return this.isWordParameter[number] !== 1;
    }
  }

  private hasToBeNumberSlot(slot: number): boolean {
    if (!this.uses.isPlainSlot[slot]) return true;
    let isRead = false;
    for (const read of this.uses.reads.of(slot) as Iterable<IrValueId>) {
      if (!this.isReadAsNumber(read)) continue;
      if (!this.operations.isInWord(read)) return true;
      isRead = true;
    }
    return isRead && this.uses.writes.of(slot).every((value) => this.staysNumber(value as IrValueId));
  }

  /** The instruction `user` takes the f64 of `number`, not its word. */
  private takesNumber(user: number, number: IrValueId): boolean {
    const { packed } = this;
    const result = packed.result[user]! as IrValueId;
    switch (packed.kindOf(user)) {
      case Kind["slot.write"]:
        return this.staysNumberSlot(packed.slotOf(user));
      case Kind.if:
      case Kind.select:
        return this.staysNumber(result);
      case Kind.unary:
        if (packed.operationOf(user) !== Op["i32.trunc_sat_f64_s"]) return !this.isUnused(result);
        return !this.operations.isInWord(number) && this.divisorOf(number) === undefined;
      case Kind.binary:
        return this.operatorTakesNumber(result);
      case Kind.call:
        return this.callTakesNumber(user, number);
      case Kind["early.return"]:
        return !this.signature.result;
      default:
        return true;
    }
  }

  private callTakesNumber(call: number, number: IrValueId): boolean {
    const { packed } = this;
    const { parameters } = this.calls.calledBy(packed.sources[call] as IrInstrCall);
    for (let index = 0; index < packed.useCount[call]!; index++)
      if (packed.operandOf(call, index) === number && !parameters[index]) return true;
    return false;
  }

  /** The operator that answers `result` takes the f64 of its operands. */
  private operatorTakesNumber(result: IrValueId): boolean {
    const operator = this.defs.operationOf(result);
    if (isWordOperation(operator)) return false;
    const tested = this.operations.testedNumber(result);
    if (tested !== undefined) return this.staysNumber(tested);
    if (comparisonOf(operator))
      return this.operations.wordComparisonOf(result) === undefined || this.areBothNumbers(result);
    return this.divisorOf(result) === undefined ? this.staysNumber(result) : !this.isUnused(result);
  }

  /** `user` takes the word of `number`, or it is left over and its own users take that word. */
  private takesWord(user: number, number: IrValueId): boolean {
    if (!this.takesNumber(user, number)) return true;
    const result = this.packed.result[user]! as IrValueId;
    if (result === NONE) return false;
    if (this.operations.isMagnitude(result)) return this.usersOf(result).some(this.isTruthTest, this);
    const isQuotient = this.divisorOf(result) !== undefined;
    return isQuotient && this.usersOf(result).some((own) => !this.takesNumber(own, result));
  }

  private isTruthTest(user: number): boolean {
    return this.operations.isTruthTest(this.packed.result[user]! as IrValueId);
  }

  private usersOf(value: IrValueId): Int32Array {
    return this.uses.users.of(value);
  }
}
