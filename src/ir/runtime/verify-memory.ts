// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the row of `memory.load` and `memory.store` does not say: a stored number has the kind of its place. */
import { MEMORY_ACCESSES } from "../core/memory-access.js";
import type { IrInstrMemoryLoad, IrInstrMemoryStore, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { valKindOf } from "./value-kinds.js";

export function memoryProblems(
  instr: IrInstrMemoryLoad | IrInstrMemoryStore,
  typeOf: ReadonlyMap<IrValueId, IrType>,
): string[] {
  const { kind, offset } = instr;
  const messages: string[] = [];
  if (kind === "memory.store") {
    const wanted = MEMORY_ACCESSES[instr.access].value;
    const stored = valKindOf(typeOf, instr.newValue);
    if (stored !== null && stored !== wanted) messages.push(`${kind} newValue must be ${wanted}, got ${stored}`);
  }
  if (!(Number.isInteger(offset) && offset >= 0 && offset < 2 ** 32)) messages.push(`${kind} has the offset ${offset}`);
  return messages;
}
