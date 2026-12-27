// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9925) The words that describe an instruction as numbers: what an enum is in another language. They are the same for
 * every function of a compiler, but not from one version of the compiler to the next.
 */
import { numberComparisonOf, type NumberComparison } from "../../shared/contracts/number-comparisons.js";
import { INSTR_KINDS } from "../core/instruction-fields.js";
import { NUMBER_OPERATORS } from "../core/number-operators.js";
import type { IrBinop, IrInstr, IrUnop } from "../core/nodes.js";
import { asVal, irTypeIsBoolean, type IrType } from "../core/types.js";

/** Not said: no operator, no slot, no definition. */
export const NOTHING = -1;

const numbered = <Name extends string>(names: readonly Name[]): Readonly<Record<Name, number>> =>
  Object.fromEntries(names.map((name, number) => [name, number])) as Record<Name, number>;

export const Kind = numbered<IrInstr["kind"]>(INSTR_KINDS);

/** The operators of `unary` and `binary`, by their number. */
export const OPERATORS = Object.keys(NUMBER_OPERATORS) as readonly (IrUnop | IrBinop)[];
export const Op = numbered(OPERATORS);

const IS_WORD_OPERATOR = Uint8Array.from(OPERATORS, (operator) =>
  NUMBER_OPERATORS[operator].word === undefined ? 0 : 1,
);
/** Whether the operator with this number takes ToInt32 of its operands, see `isWordOperator`. */
export const isWordOperation = (operator: number): boolean => IS_WORD_OPERATOR[operator] === 1;

const COMPARISONS = OPERATORS.map(numberComparisonOf);
/** What the operator with this number asks of two numbers, if it compares any. */
export const comparisonOf = (operator: number): NumberComparison | undefined => COMPARISONS[operator];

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
