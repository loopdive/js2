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
import { collectTerminatorUses, directUses, forEachInstrDeep, type IrBinop, type IrFunction } from "../core/nodes.js";
import type { IrInstr, IrInstrBinary, IrInstrUnary, IrType, IrValueId } from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { signedNumberComparison } from "../../shared/contracts/dynamic-operator-helpers.js";
import { stateSlotsOf } from "./effects.js";
import { I32_MAX } from "./counter-bounds.js";
import { int32Range, uint32Range } from "./integer-range.js";
import { leastFixpointOfQuestions } from "./least-fixpoint.js";
import type { IntegerRanges } from "./value-ranges.js";

/** The operators that read their operands' low 32 bits only. */
export const WORD_OPERATORS: ReadonlySet<IrBinop> = new Set([
  "js.bitand",
  "js.bitor",
  "js.bitxor",
  "js.shl",
  "js.shr_s",
  "js.shr_u",
]);

export interface WordValues {
  readonly isF64: (value: IrValueId) => boolean;
  /** The number is computed as its word. */
  readonly isWord: (value: IrValueId) => boolean;
  readonly isWordSlot: (slot: number) => boolean;
  /** Some user takes the f64, which is widened from the word. */
  readonly hasNumberUser: (number: IrValueId) => boolean;
  /** The operator that takes the words of the operands, where `instr` takes them. */
  readonly wordOperatorOf: (instr: IrInstrBinary) => IrBinop | undefined;
  /** The number that `instr` tells from zero, where its word does. */
  readonly testedWord: (instr: IrInstrBinary) => IrValueId | undefined;
  /** `instr` converts a number to an i32 that its word gives. */
  readonly isWordConversion: (instr: IrInstrUnary) => boolean;
  /**
   * The constant by which an int32 is divided. The number keeps the fraction; where a user takes the word, i32.div_s
   * computes it. f64 rounds the quotient of two int32 to the nearest of numbers far closer together than 1 / divisor, so
   * it never reaches the next integer, and both drop the fraction towards zero.
   */
  readonly divisorOf: (number: IrValueId) => number | undefined;
  /** `instr` computes a quotient or a magnitude, and all its users take words of what it is computed from. */
  readonly isLeftOver: (instr: IrInstr) => boolean;
}

export function wordValuesOf(fn: IrFunction, ranges: IntegerRanges): WordValues {
  const { defs } = ranges;
  const { users, returned, slots } = usersOf(fn);
  const numberParameters = numberParametersOf(fn);
  const solved = leastFixpointOfQuestions();

  const isInt32 = (value: IrValueId): boolean => int32Range(ranges.rangeOf(value)) !== undefined;
  const isUint32 = (value: IrValueId): boolean => uint32Range(ranges.rangeOf(value)) !== undefined;
  const usersOfValue = (value: IrValueId): readonly IrInstr[] => users.get(value) ?? [];

  const divisorOf = (number: IrValueId): number | undefined => {
    const def = defs.get(number);
    if (def?.kind !== "binary" || def.op !== "f64.div" || !isInt32(def.lhs)) return undefined;
    const divisor = ranges.constantOf(def.rhs);
    return divisor !== undefined && divisor >= 2 && divisor <= I32_MAX ? divisor : undefined;
  };
  /** The word operator of a comparison whose operands compare as their words do. */
  const comparisonOf = ({ op, lhs, rhs }: IrInstrBinary): IrBinop | undefined => {
    const signed = signedNumberComparison(op);
    if (!signed || (isInt32(lhs) && isInt32(rhs))) return signed;
    return isUint32(lhs) && isUint32(rhs) ? UNSIGNED.get(signed) : undefined;
  };
  /** `x` of `abs(x) > 0`, which is how the truth of a number is asked for (NaN is false). */
  const testedNumber = ({ op, lhs, rhs }: IrInstrBinary): IrValueId | undefined => {
    const magnitude = defs.get(lhs);
    if (op !== "f64.gt" || magnitude?.kind !== "unary" || magnitude.op !== "f64.abs") return undefined;
    const { rand } = magnitude;
    const bound = defs.get(rhs);
    // Either zero.
    const isZero = bound?.kind === "const" && bound.value.kind === "f64" && bound.value.value === 0;
    return isZero && (isInt32(rand) || isUint32(rand)) ? rand : undefined;
  };

  // Each question asks for a reason against the word, so a cycle of variables that no reason enters has words.
  const needsNumber = (user: IrInstr, number: IrValueId): boolean => {
    switch (user.kind) {
      case "slot.write":
        return isNumberSlot(user.slotIndex);
      case "if":
      case "select":
        return isNumber(user.result!);
      case "unary":
        if (user.op === "i32.trunc_sat_f64_s")
          return !isInt32(number) && !isUint32(number) && divisorOf(number) === undefined;
        return !isLeftOver(user);
      case "binary": {
        if (WORD_OPERATORS.has(user.op)) return false;
        const tested = testedNumber(user);
        if (tested !== undefined) return isNumber(tested);
        if (signedNumberComparison(user.op)) return !comparisonOf(user) || (isNumber(user.lhs) && isNumber(user.rhs));
        return divisorOf(user.result!) === undefined ? isNumber(user.result!) : !isLeftOver(user);
      }
      default:
        return true;
    }
  };
  const isTest = (user: IrInstr): boolean => user.kind === "binary" && testedNumber(user) !== undefined;
  const isMagnitude = (instr: IrInstr): boolean => instr.kind === "unary" && instr.op === "f64.abs";
  const isLeftOver = (instr: IrInstr): boolean => {
    const { result } = instr;
    if (result === null || hasNumberUser(result)) return false;
    return divisorOf(result) !== undefined || (isMagnitude(instr) && usersOfValue(result).every(isTest));
  };
  const hasNumberUser = solved(
    (number: IrValueId): boolean =>
      returned.has(number) || usersOfValue(number).some((user) => needsNumber(user, number)),
  );
  const isNumber = solved((number: IrValueId): boolean => {
    if (hasNumberUser(number) && !isInt32(number) && !isUint32(number)) return true;
    const def = defs.get(number);
    switch (def?.kind) {
      case "slot.read":
        return isNumberSlot(def.slotIndex);
      case "if":
        return isNumber(def.thenValue) && isNumber(def.elseValue);
      case "select":
        return isNumber(def.whenTrue) && isNumber(def.whenFalse);
      case "unary":
        return def.op !== "f64.convert_i32_s";
      case "binary":
        if (WORD_OPERATORS.has(def.op)) return false;
        return !WORD_ARITHMETIC.has(def.op) || !ranges.rangeOf(number) || (isNumber(def.lhs) && isNumber(def.rhs));
      default:
        return true;
    }
  });
  const isNumberSlot = solved((slot: number): boolean => {
    const { reads, writes } = slots.get(slot)!;
    if (!writes) return true;
    const asNumber = reads.filter(hasNumberUser);
    if (!asNumber.every((read) => isInt32(read) || isUint32(read))) return true;
    return asNumber.length > 0 && writes.every(isNumber);
  });

  const isF64 = (value: IrValueId): boolean => {
    const def = defs.get(value);
    return def ? isF64Type(def.resultType) : numberParameters.has(value);
  };
  /** Its operation answers a word, and only a user of the word makes a difference. */
  const isConversion = (def: IrInstr | undefined): boolean =>
    (def?.kind === "binary" && WORD_OPERATORS.has(def.op)) || (def?.kind === "unary" && def.op === "f64.convert_i32_s");
  /** `user` takes the word of `number`, or its own users do. */
  const takesWord = (user: IrInstr, number: IrValueId): boolean => {
    if (!needsNumber(user, number)) return true;
    const ownUsers = user.result === null ? [] : usersOfValue(user.result);
    if (isMagnitude(user)) return ownUsers.some(isTest);
    return (
      user.result !== null &&
      divisorOf(user.result) !== undefined &&
      ownUsers.some((own) => !needsNumber(own, user.result!))
    );
  };
  const isWord = (value: IrValueId): boolean =>
    isF64(value) &&
    !isNumber(value) &&
    (!isConversion(defs.get(value)) || usersOfValue(value).some((user) => takesWord(user, value)));
  return {
    isF64,
    isWord,
    isWordSlot: (slot) => !isNumberSlot(slot),
    hasNumberUser,
    divisorOf,
    isLeftOver,
    isWordConversion: ({ op, rand }) =>
      op === "i32.trunc_sat_f64_s" &&
      ((isWord(rand) && (isInt32(rand) || isUint32(rand))) || divisorOf(rand) !== undefined),
    testedWord: (instr) => {
      const number = testedNumber(instr);
      return number !== undefined && isWord(number) ? number : undefined;
    },
    wordOperatorOf: (instr) => {
      if (WORD_OPERATORS.has(instr.op)) return instr.op;
      if (WORD_ARITHMETIC.has(instr.op)) return isWord(instr.result!) ? WORD_ARITHMETIC.get(instr.op) : undefined;
      return isNumber(instr.lhs) && isNumber(instr.rhs) ? undefined : comparisonOf(instr);
    },
  };
}

const WORD_ARITHMETIC: ReadonlyMap<IrBinop, IrBinop> = new Map([
  ["f64.add", "i32.add"],
  ["f64.sub", "i32.sub"],
  ["f64.mul", "i32.mul"],
]);

const UNSIGNED: ReadonlyMap<IrBinop, IrBinop> = new Map([
  ["i32.eq", "i32.eq"],
  ["i32.ne", "i32.ne"],
  ["i32.lt_s", "i32.lt_u"],
  ["i32.le_s", "i32.le_u"],
  ["i32.gt_s", "i32.gt_u"],
  ["i32.ge_s", "i32.ge_u"],
]);

const isF64Type = (type: IrType | null): boolean => type !== null && asVal(type)?.kind === "f64";

function numberParametersOf({ params, blocks }: IrFunction): ReadonlySet<IrValueId> {
  const passed = blocks.flatMap(({ blockArgs, blockArgTypes }) =>
    blockArgs.map((value, index) => ({ value, type: blockArgTypes[index]! })),
  );
  return new Set([...params, ...passed].filter(({ type }) => isF64Type(type)).map(({ value }) => value));
}

interface SlotUses {
  readonly reads: readonly IrValueId[];
  /** Absent for a slot that is no f64, or that an instruction keeps its own state in. */
  readonly writes?: readonly IrValueId[];
}

function usersOf(fn: IrFunction) {
  const users = new Map<IrValueId, IrInstr[]>();
  const reads = new Map<number, IrValueId[]>();
  const writes = new Map<number, IrValueId[]>();
  const state = new Set((fn.slots ?? []).flatMap((slot) => slot.stringBuilder?.presize?.boundSlot ?? []));
  const add = <K, V>(lists: Map<K, V[]>, key: K, value: V): void => {
    const list = lists.get(key);
    if (list) list.push(value);
    else lists.set(key, [value]);
  };
  for (const { instrs } of fn.blocks) {
    for (const instr of instrs) {
      forEachInstrDeep(instr, (nested) => {
        for (const use of directUses(nested)) add(users, use, nested);
        for (const slot of stateSlotsOf(nested)) state.add(slot);
        if (nested.kind === "slot.read") add(reads, nested.slotIndex, nested.result!);
        else if (nested.kind === "slot.write") add(writes, nested.slotIndex, nested.value);
      });
    }
  }
  const slots = new Map<number, SlotUses>();
  for (const { index, type } of fn.slots ?? []) {
    const isPlain = type.kind === "f64" && !state.has(index);
    slots.set(index, { reads: reads.get(index) ?? [], writes: isPlain ? (writes.get(index) ?? []) : undefined });
  }
  return { users, slots, returned: new Set(fn.blocks.flatMap((block) => collectTerminatorUses(block))) };
}
