// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `memory.*`: the memory that a program addresses itself. */
import { directUses, type IrMemoryInstr } from "../core/nodes.js";
import type { IrBodyLoweringContext } from "./body-context.js";

export function emitMemoryInstr<S>(
  instr: IrMemoryInstr,
  { func, emitter, emitValue }: IrBodyLoweringContext<S>,
  out: S,
): void {
  if (!emitter.emitMemory) throw new Error(`ir/lower: the backend has no memory to address (${func.name})`);
  for (const operand of directUses(instr)) emitValue(operand, out);
  emitter.emitMemory(instr, out);
}
