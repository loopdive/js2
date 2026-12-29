// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectFeature } from "../resources/native-source-objects.js";
import type { NativeRealmReservations } from "./native-realm.js";
import { MIN_PROTOTYPE_SIZE } from "./receiver-layout-bodies.js";

/** Only one separator gets a table. Every call checks it, including calls
 * from another function that uses the same keys with a different separator. */
function keyText(tx: PhysicalModuleReservations, pack: NativeRealmReservations, target: number | undefined) {
  const truth = pack.strings.number?.dynamicValues?.toBoolean;
  if (target === undefined || !truth) return;
  const separator = pack.requirements.access.uses.find((u) => u.feature === "js.object.try-joined-keys")?.selector;
  if (separator === undefined) return;
  return { target, separator, truth: tx.physicalIndex(truth), strings: pack.strings.strings.layout };
}
// Counting lowered Set instructions overstates the opportunity because each source
// write can have several dispatch arms. Use distinct keys from the existing IR analysis.
// A large prototype populated with computed keys alone deliberately stays generic.
export function layoutOpportunities(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  index: (feature: NativeSourceObjectFeature) => number | undefined,
) {
  const target = index("js.object.for-in-keys");
  const realm = pack.requirements;
  const keys = new Set<string>();
  const keyLists =
    target === undefined
      ? undefined
      : { target, deleted: new Set<string>(), text: keyText(tx, pack, index("js.object.try-joined-keys")) };
  let methods = false;
  for (const { feature, constantKey } of realm.access.uses) {
    if (constantKey === undefined) continue;
    // A deleted name makes a stable key list unlikely. Computed keys still need the live guards.
    if (feature === "js.object.delete") keyLists?.deleted.add(constantKey);
    if (!methods && feature === "js.object.set" && keys.add(constantKey).size >= MIN_PROTOTYPE_SIZE) {
      methods = true;
      if (!keyLists) break;
    }
  }
  return { methods, keyLists };
}
