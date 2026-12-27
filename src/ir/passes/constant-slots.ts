// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Replaces a read of a local variable by the constant that every write leading to it stores (#9569). `split-numbers.ts`
 * keeps in such a variable whether another one holds a number, and where the kinds are known it always does.
 */
import { slotSsaOf, unguarded, type SlotDef, type SlotValue } from "../analysis/slot-ssa.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import type { IrFunction, IrInstr, IrInstrConst, IrValueId } from "../nodes.js";
import { replaceInstruction } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";

export function constantSlots(fn: IrFunction): IrFunction {
  const reaching = fn.slots?.length ? slotSsaOf(fn)?.reaching : undefined;
  if (!reaching) return fn;
  const definitions = definitionsOf(fn);
  const constants = new Map<IrValueId, IrInstrConst>();
  for (const [read, def] of reaching) {
    const constant = constantOf(def, definitions);
    if (constant) constants.set(read, constant);
  }
  if (constants.size === 0) return fn;
  return onPacked(fn, (packed) => {
    for (const instr of packed.inOrder()) {
      const { kind, result, resultType, site } = packed.sources[instr]!;
      const constant = kind === "slot.read" ? constants.get(result!) : undefined;
      if (constant)
        replaceInstruction(packed, instr, { kind: "const", value: constant.value, result, resultType, site });
    }
    return true;
  });
}

/** The integer that all writes behind `def` store. */
function constantOf(def: SlotDef, definitions: ReadonlyMap<IrValueId, IrInstr>): IrInstrConst | undefined {
  let found: IrInstrConst | undefined;
  const pending = new Set<SlotValue>([unguarded(def)]);
  for (const next of pending) {
    if (next.kind === "merge") {
      for (const input of next.inputs) pending.add(unguarded(input));
      continue;
    }
    const written = next.kind === "write" ? definitions.get(next.write.value) : undefined;
    if (written?.kind !== "const" || written.value.kind !== "i32") return undefined;
    if (found && (found.value.kind !== "i32" || found.value.value !== written.value.value)) return undefined;
    found = written;
  }
  return found;
}
