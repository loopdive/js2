// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The type rules of `memory.*`: addresses and lengths are i32, and a stored number has the kind of its place. */
import { MEMORY_ACCESSES } from "../core/memory-access.js";
import { directUses, type IrMemoryInstr, type IrValueId } from "../core/nodes.js";

export function memoryOperandMismatches(
  instr: IrMemoryInstr,
  /** Null where it is not known. */
  kindOf: (value: IrValueId) => string | null,
): string[] {
  const stored = instr.kind === "memory.store" ? instr.newValue : undefined;
  const messages: string[] = [];
  const check = (value: IrValueId, wanted: string): void => {
    const kind = kindOf(value);
    if (kind !== null && kind !== wanted) messages.push(`${instr.kind} takes ${wanted}, got ${kind} (value ${value})`);
  };
  for (const value of directUses(instr)) if (value !== stored) check(value, "i32");
  if (instr.kind === "memory.store") check(instr.newValue, MEMORY_ACCESSES[instr.access].value);
  if ("offset" in instr && !(Number.isInteger(instr.offset) && instr.offset >= 0 && instr.offset < 2 ** 32))
    messages.push(`${instr.kind} has the offset ${instr.offset}`);
  return messages;
}
