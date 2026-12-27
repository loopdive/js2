// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { GLOBAL_OBJECT_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { GlobalVariableSlots } from "./global-variable-cells.js";
import type { NativeRealmReservations } from "./native-realm.js";
import { type CellKernel, cellSlots } from "./realm-cells.js";

/** (#9030) The `var`s that the realm stores in its global object, of a program that reads some of them by name. */
export function globalVariableSlots(
  tx: PhysicalModuleReservations,
  { requirements, strings }: NativeRealmReservations,
  kernel: CellKernel,
  helper: (name: "js.object.get" | "js.object.set") => number | undefined,
): GlobalVariableSlots | undefined {
  const get = helper("js.object.get");
  const cells = cellSlots(tx, kernel, GLOBAL_OBJECT_ID);
  const stored = new Set(
    requirements.description.globalKeys?.declared.flatMap(({ name, state }) => (state === "stored" ? [name] : [])),
  );
  const names = strings.strings.literals.flatMap((literal) =>
    literal.kind === "global" && stored.has(literal.text) ? [literal.global] : [],
  );
  if (get === undefined || !cells || names.length === 0) return undefined;
  return { ...cells, names: tx.physicalIndices(names), get, set: helper("js.object.set") };
}
