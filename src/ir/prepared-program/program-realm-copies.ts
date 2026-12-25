// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { nativeRealmReservationInventory } from "../../backend/wasmgc/program/native-realm.js";
import { realmCopySlots } from "../../backend/wasmgc/program/realm-copies.js";
import type { RealmCopySlots } from "../../wasm/model/module-records.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
} from "../../wasm/physical/module-reservations.js";
import type { IrUnitId } from "../identity.js";
import type { IrFunction } from "../nodes.js";
import { emissionFailed } from "../program/errors.js";
import type { NativeRealmRequirements } from "../program/native-realm-requirements.js";

/** (#8781) The realm-copy slots of a program that makes realms: one whose realm serves `js.object.create-realm`. */
export function realmCopies(
  reservations: PhysicalModuleReservations,
  inventory: ReturnType<typeof nativeRealmReservationInventory> | undefined,
  requirements: NativeRealmRequirements | undefined,
  functions: readonly IrFunction[],
  slots: ReadonlyMap<IrUnitId, FunctionReservation>,
  installedCaller: GlobalReservation | undefined,
): RealmCopySlots | undefined {
  if (!inventory || !requirements) return undefined;
  const entry = inventory.sourceObjects.find(({ feature }) => feature === "js.object.create-realm");
  if (!entry) return undefined;
  // Every call of the entry carries its Script's one count.
  const counts = new Set(
    requirements.access.uses.flatMap(({ feature, selector }) =>
      feature === "js.object.create-realm" ? [selector] : [],
    ),
  );
  const [count] = counts;
  if (counts.size !== 1 || count === undefined || count < 1) emissionFailed("realm entry without one count of realms");
  const routed = functions.flatMap(({ unitId, realmOfParameter: callee }) =>
    callee === undefined ? [] : [{ handle: slots.get(unitId)!.handle, callee }],
  );
  return realmCopySlots(reservations, inventory, entry.token, count, routed, installedCaller);
}
