// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { objectAs, recordGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { CodeEntry, PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import type { PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import type { BuiltinSingletonReadSlots } from "./builtin-singleton-reads.js";
import { guardsOrdinaryBase, ownDataInliner, ownDataProbe } from "./inline-own-data-read.js";

/** Only called at a validated singleton getter. The receiver is fixed, its
 * property table is not. Borrow Get's live own-data hit on the current bag.
 * A miss still runs Get on the function, never on its storage. */
export function builtinOwnData(
  mod: PackedStorage,
  types: readonly PhysicalTypeEntry[],
  { ownData, functionObjects }: BuiltinSingletonReadSlots,
  closed: readonly WasmFunction<NeutralInstr>[],
) {
  if (ownData?.get === undefined || !functionObjects) return;
  const propertyGet = ownData.get;
  const { code } = mod;
  // Record layouts can prepend other probes to Get during specialization.
  // Borrow the original ordinary read, but keep the final Get on every miss.
  const getter = closed[propertyGet];
  if (!getter || getter.typeIdx !== mod.functions[propertyGet]?.typeIdx) return;
  const signature = types[getter.typeIdx]?.definition;
  const fast = getter.body[0];
  if (
    fast?.op !== "block" ||
    !guardsOrdinaryBase(fast, ownData.object) ||
    signature?.kind !== "func" ||
    signature.params.length !== 3 ||
    signature.params.some((t) => t.kind !== "anyref") ||
    signature.results.length !== 1 ||
    signature.results[0]?.kind !== "anyref"
  )
    return;
  const probe = ownDataProbe(fast, getter);
  if (!probe) return;
  const calls = rowCallMatcher(mod);
  return (allocate: (slot: LocalDef) => number) => {
    const inline = ownDataInliner(probe, allocate);
    /** `load` reads the object that the getter in `row` answers. */
    return (row: number, listEnd: number, load: number) => {
      const save = row + 1;
      const base = builtinReceiverAfterCopies(code, save, listEnd);
      if (base === undefined) return;
      const type = mod.globals[code.word(load, 0)]?.type;
      if ((type?.kind !== "ref_null" && type?.kind !== "ref") || !functionObjects.builtinTypes.has(type.typeIdx))
        return;
      // A method call can leave a second copy below the Get operands.
      const last = base + (code.sameLocal(base, base + 1) ? 4 : 3);
      const [object, key, receiver] = [last - 3, last - 2, last - 1];
      if (
        last >= listEnd ||
        !code.is(key, "global.get") ||
        mod.globals[code.word(key, 0)]?.mutable !== false ||
        !code.sameLocal(base, receiver) ||
        !calls(last, propertyGet)
      )
        return;
      const instruction = (at: number) => code.instruction(at) as NeutralInstr;
      const bag = [instruction(base), objectAs(type.typeIdx), recordGet(type.typeIdx, CLOSURE_BAG_FIELD_IDX)];
      const rest: CodeEntry[] = [];
      for (let at = save; at < object; at++) rest.push(at);
      return { last, body: [...rest, inline(bag, instruction(key), [object, key, receiver, last].map(instruction))] };
    };
  };
}

/** Replay copies in order, stopping before any write that could replace the saved builtin. */
export function builtinReceiverAfterCopies(code: PackedCode, save: number, end: number): number | undefined {
  if (save >= end || !(code.is(save, "local.set") || code.is(save, "local.tee"))) return;
  const saved = code.word(save, 0);
  let base = save + 1;
  if (base < end && code.is(save, "local.tee") && code.is(base, "local.set")) base++;
  while (base + 1 < end && code.is(base, "local.get") && code.is(base + 1, "local.set")) {
    if (code.word(base + 1, 0) === saved) return;
    base += 2;
  }
  return base + 3 < end && code.is(base, "local.get", saved) ? base : undefined;
}
