// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9050) The operators on values of any kind, and what each is on two Numbers. */
import {
  IR_DYN_ADD_FN,
  NUMERIC_OPERATORS,
  RELATIONAL_OPERATORS,
} from "../../shared/contracts/dynamic-operator-helpers.js";
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import { asVal } from "../core/types.js";

/** An operation of two operands of any kind, and what it is on two Numbers. */
export interface DynamicOperation {
  readonly number: IrBinop;
  readonly operands: readonly [IrValueId, IrValueId];
}

const NUMBER_OPERATIONS: ReadonlyMap<string, IrBinop> = new Map<string, IrBinop>([
  [IR_DYN_ADD_FN, "f64.add"],
  ...Object.values(RELATIONAL_OPERATORS).map(({ helper, number }) => [helper, number] as const),
  // The remainder and the power of two Numbers are calls.
  ...Object.values(NUMERIC_OPERATORS).flatMap(({ helper, number }) =>
    number === "remainder" || number === "power" ? [] : [[helper, number] as const],
  ),
]);

export function dynamicOperationOf(instr: IrInstr): DynamicOperation | undefined {
  if (instr.kind === "dyn.eq") return { number: instr.negate ? "f64.ne" : "f64.eq", operands: [instr.lhs, instr.rhs] };
  if (instr.kind !== "call" || instr.target.binding.kind !== "runtime") return undefined;
  const number = NUMBER_OPERATIONS.get(instr.target.binding.symbol);
  return number && { number, operands: [instr.args[0]!, instr.args[1]!] };
}

/** The value of any kind that `instr` takes for a Number, or for what its conversion to one gives. */
export const convertedToNumber = (instr: IrInstr): IrValueId | undefined =>
  instr.kind === "dyn.to_number" ||
  (instr.kind === "unbox" && instr.resultType !== null && asVal(instr.resultType)?.kind === "f64")
    ? instr.value
    : undefined;

export const isOnNumbers = (operation: DynamicOperation | undefined, numbers: ReadonlySet<IrValueId>): boolean =>
  operation !== undefined && operation.operands.every((operand) => numbers.has(operand));

export function convertsOneOf(numbers: ReadonlySet<IrValueId>, instr: IrInstr): boolean {
  const value = convertedToNumber(instr);
  return value !== undefined && numbers.has(value);
}
