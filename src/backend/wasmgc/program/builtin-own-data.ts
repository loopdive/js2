// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { objectAs, recordGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import type { BuiltinSingletonReadSlots } from "./builtin-singleton-reads.js";
import { guardsOrdinaryBase, ownDataInliner, ownDataProbe } from "./inline-own-data-read.js";

/** Only called at a validated singleton getter. The receiver is fixed, its
 * property table is not. Borrow Get's live own-data hit on the current bag.
 * A miss still runs Get on the function, never on its storage. */
export function builtinOwnData(
  mod: PhysicalModuleStorage<NeutralInstr>,
  types: readonly PhysicalTypeEntry[],
  { ownData, functionObjects }: BuiltinSingletonReadSlots,
) {
  if (ownData?.get === undefined || !functionObjects) return;
  const propertyGet = ownData.get;
  const getter = mod.functions[propertyGet];
  const signature = getter && types[getter.typeIdx]?.definition;
  const fast = getter?.body[0];
  if (
    !getter ||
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
  const match = directCallMatcher(mod);
  return (allocate: (slot: LocalDef) => number) => {
    const inline = ownDataInliner(probe, allocate);
    return (ops: NeutralInstr[], at: number, load: NeutralInstr) => {
      const save = ops[at + 1];
      if (load.op !== "global.get" || (save?.op !== "local.set" && save?.op !== "local.tee")) return;
      const type = mod.globals[load.index]?.type;
      if ((type?.kind !== "ref_null" && type?.kind !== "ref") || !functionObjects.builtinTypes.has(type.typeIdx))
        return;
      const base = ops[at + 2];
      if (base?.op !== "local.get" || base.index !== save.index) return;
      // A method call can leave a second copy below the Get operands.
      const copy = ops[at + 3];
      const end = at + (copy?.op === "local.get" && copy.index === base.index ? 6 : 5);
      const key = ops[end - 2],
        receiver = ops[end - 1],
        call = ops[end];
      if (
        key?.op !== "global.get" ||
        mod.globals[key.index]?.mutable !== false ||
        receiver?.op !== "local.get" ||
        receiver.index !== base.index ||
        !match(call, propertyGet)
      )
        return;
      const bag = [base, objectAs(type.typeIdx), recordGet(type.typeIdx, CLOSURE_BAG_FIELD_IDX)];
      return { end, body: [...ops.slice(at + 1, end - 3), inline(bag, key, ops.slice(end - 3, end + 1))] };
    };
  };
}
