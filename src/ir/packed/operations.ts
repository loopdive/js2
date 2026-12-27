// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IntrinsicId } from "../core/intrinsics.js";
import { INSTRUCTION_KINDS } from "../core/instruction-fields.js";
import { NUMBER_OPERATORS } from "../core/number-operators.js";
import type { IrBinop, IrInstr, IrUnop } from "../core/nodes.js";

export type NumberOperator = IrBinop | IrUnop;
/** The operators of `unary` and `binary`. */
export const OPERATORS = Object.keys(NUMBER_OPERATORS) as readonly NumberOperator[];

type OperationName = IrInstr["kind"] | NumberOperator | IntrinsicId | "provided intrinsic";

/** The kinds and the operators come first, so what is known of each of them fits into a small table. */
const numbers = new Map<OperationName, number>(
  [...INSTRUCTION_KINDS, ...OPERATORS].map((name, number) => [name, number]),
);

/**
 * (#9924) A number for what an instruction does, so that a step tells instructions apart by one comparison: the operator
 * of a unary or a binary one, the operation of the runtime for an intrinsic that no provider gives, else the kind.
 */
export function operation(name: OperationName): number {
  const known = numbers.get(name);
  if (known !== undefined) return known;
  numbers.set(name, numbers.size);
  return numbers.size - 1;
}

// Those of the runtime that more than one step asks for; `codes.ts` has the kinds and the operators.
export const NUMBER_BOX = operation("js.number.box");
export const NUMBER_UNBOX = operation("js.number.unbox");
export const BOOLEAN_BOX = operation("js.boolean.box");

export function operationOf(instr: IrInstr): number {
  if (instr.kind === "unary" || instr.kind === "binary") return operation(instr.op);
  if (instr.kind === "intrinsic") return operation(instr.provider ? "provided intrinsic" : instr.id);
  return operation(instr.kind);
}
