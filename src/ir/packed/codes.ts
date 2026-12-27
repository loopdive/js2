// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9925) The words that describe an instruction as numbers: what an enum is in another language. They are the same for
 * every function of a compiler, but not from one version of the compiler to the next.
 */
import { numberComparisonOf, type NumberComparison } from "../../shared/contracts/number-comparisons.js";
import { INSTRUCTION_KINDS } from "../core/instruction-fields.js";
import { isWordOperator } from "../core/number-operators.js";
import type { IrBinop } from "../core/nodes.js";
import { asVal, irTypeIsBoolean, type IrType } from "../core/types.js";
import { operation, OPERATORS, type NumberOperator } from "./operations.js";

const numbered = <Name extends Parameters<typeof operation>[0]>(
  names: readonly Name[],
): Readonly<Record<Name, number>> =>
  Object.fromEntries(names.map((name) => [name, operation(name)])) as Record<Name, number>;

export const Kind = numbered(INSTRUCTION_KINDS);
/** The operators of `unary` and `binary`. */
export const Op = numbered(OPERATORS);

/** What `ask` answers for each operator, by its number; no other operation has an entry. */
export function byOperator<Answer>(ask: (operator: NumberOperator) => Answer): readonly (Answer | undefined)[] {
  const answers = new Array<Answer | undefined>(INSTRUCTION_KINDS.length + OPERATORS.length).fill(undefined);
  for (const operator of OPERATORS) answers[operation(operator)] = ask(operator);
  return answers;
}

const WORD_OPERATORS = byOperator((operator) =>
  isWordOperator(operator as IrBinop) ? (operator as IrBinop) : undefined,
);
/** The operator with this number, if it takes ToInt32 of its operands, see `isWordOperator`. */
export const operatorOfWords = (operation: number): IrBinop | undefined => WORD_OPERATORS[operation];
export const isWordOperation = (operation: number): boolean => operatorOfWords(operation) !== undefined;

const COMPARISONS = byOperator(numberComparisonOf);
/** What the operator with this number asks of two numbers, if it compares any. */
export const comparisonOf = (operation: number): NumberComparison | undefined => COMPARISONS[operation];

/** What a value is held in. */
export const Held = { none: 0, i32: 1, /** An i32 that says yes or no. */ truth: 2, i64: 3, f64: 4, other: 5 } as const;

export function heldIn(type: IrType | null | undefined): number {
  if (!type) return Held.none;
  switch (asVal(type)?.kind) {
    case "i32":
      return irTypeIsBoolean(type) ? Held.truth : Held.i32;
    case "i64":
      return Held.i64;
    case "f64":
      return Held.f64;
    default:
      return Held.other;
  }
}
