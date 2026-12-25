// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Replaces a read of a local variable by the constant that every write leading to it stores (#9569). `split-numbers.ts`
 * keeps in such a variable whether another one holds a number, and where the kinds are known it always does.
 */
import { slotSsaOf, unguarded, type SlotDef, type SlotValue } from "../analysis/slot-ssa.js";
import { valueDefinitions } from "../program/prepared-value-flow.js";
import type { IrFunction, IrInstr, IrInstrConst, IrValueId } from "../nodes.js";
import { rewriteBlocks } from "./rewriting.js";

export function constantSlots(fn: IrFunction): IrFunction {
  const reaching = fn.slots?.length ? slotSsaOf(fn)?.reaching : undefined;
  if (!reaching) return fn;
  const definitions = valueDefinitions(fn);
  const constants = new Map<IrValueId, IrInstrConst>();
  for (const [read, def] of reaching) {
    const constant = constantOf(def, definitions);
    if (constant) constants.set(read, constant);
  }
  if (constants.size === 0) return fn;
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const constant = instr.kind === "slot.read" ? constants.get(instr.result!) : undefined;
    const { result, resultType, site } = instr;
    out.push(constant ? { kind: "const", value: constant.value, result, resultType, site } : instr);
  });
  return { ...fn, blocks };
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
