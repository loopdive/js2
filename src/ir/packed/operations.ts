// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IntrinsicId } from "../core/intrinsics.js";
import type { IrBinop, IrInstr, IrUnop } from "../core/nodes.js";

type OperationName = IrInstr["kind"] | IrBinop | IrUnop | IntrinsicId | "provided intrinsic";

const numbers = new Map<OperationName, number>();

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

// Those that more than one step asks for.
export const IF = operation("if");
export const LABEL_JUMP = operation("br.label");
export const SLOT_READ = operation("slot.read");
export const SLOT_WRITE = operation("slot.write");
export const RAW_WASM = operation("raw.wasm");
export const NUMBER_BOX = operation("js.number.box");
export const NUMBER_UNBOX = operation("js.number.unbox");
export const BOOLEAN_BOX = operation("js.boolean.box");

export function operationOf(instr: IrInstr): number {
  if (instr.kind === "unary" || instr.kind === "binary") return operation(instr.op);
  if (instr.kind === "intrinsic") return operation(instr.provider ? "provided intrinsic" : instr.id);
  return operation(instr.kind);
}
