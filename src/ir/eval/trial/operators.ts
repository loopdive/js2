// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The operators of a trial run on primitives, which the compiler's own JavaScript computes. */
import { MAX_BITS, MAX_TEXT } from "./limits.js";
import { type Primitive, type Unknown, UNKNOWN } from "./values.js";

// The operands are any primitives, as in JavaScript; TypeScript allows few of these pairs.
type Operand = never;

const BINARY: Readonly<Record<string, (left: Operand, right: Operand) => Primitive>> = {
  "+": (left, right) => left + right,
  "-": (left, right) => left - right,
  "*": (left, right) => left * right,
  "/": (left, right) => left / right,
  "%": (left, right) => left % right,
  "<<": (left, right) => left << right,
  ">>": (left, right) => left >> right,
  ">>>": (left, right) => left >>> right,
  "&": (left, right) => left & right,
  "|": (left, right) => left | right,
  "^": (left, right) => left ^ right,
  "<": (left, right) => left < right,
  ">": (left, right) => left > right,
  "<=": (left, right) => left <= right,
  ">=": (left, right) => left >= right,
  // biome-ignore lint/suspicious/noDoubleEquals: the operator that the program uses
  "==": (left, right) => left == right,
  // biome-ignore lint/suspicious/noDoubleEquals: the operator that the program uses
  "!=": (left, right) => left != right,
  "===": (left, right) => left === right,
  "!==": (left, right) => left !== right,
};

const UNARY: Readonly<Record<string, (operand: Operand) => Primitive>> = {
  "+": (operand) => +operand,
  "-": (operand) => -operand,
  "~": (operand) => ~operand,
  "++": (operand) => +operand + 1,
  "--": (operand) => +operand - 1,
};

export const binary = (operator: string, left: Primitive, right: Primitive): Primitive | Unknown =>
  typeof right === "bigint" && /^(?:<<|>>)$/.test(operator) && (right > MAX_BITS || right < -MAX_BITS)
    ? UNKNOWN
    : computed(() => BINARY[operator]?.(left as Operand, right as Operand) ?? UNKNOWN);

export const unary = (operator: string, operand: Primitive): Primitive | Unknown =>
  computed(() => UNARY[operator]?.(operand as Operand) ?? UNKNOWN);

const isHuge = (value: unknown): boolean => typeof value === "bigint" && BigInt.asIntN(MAX_BITS, value) !== value;

/** What `compute` answers; unknown where it throws, as `1n + 1` does, or makes a text too long to be a program or a number as large. */
export function computed<T>(compute: () => T): T | Unknown {
  try {
    const value = compute();
    return isHuge(value) || (typeof value === "string" && value.length > MAX_TEXT) ? UNKNOWN : value;
  } catch {
    return UNKNOWN;
  }
}
