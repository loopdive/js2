// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { GLOBAL_OBJECT_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import type { GlobalVariableSlots } from "./global-variable-cells.js";
import type { NativeRealmReservations } from "./native-realm.js";

/** The parts of the realm's kernel that an entry of the global object is found with. */
interface Kernel {
  readonly kernel: {
    readonly objects: readonly { readonly id: string; readonly global: GlobalReservation }[];
    readonly functions: { readonly initialize: FunctionReservation };
  };
  readonly layouts: { readonly object: TypeReservation; readonly propEntry: TypeReservation };
  readonly lookup: { readonly findOwn: FunctionReservation };
}

/** (#9030) The `var`s that the realm stores in its global object, of a program that reads some of them by name. */
export function globalVariableSlots(
  tx: PhysicalModuleReservations,
  { requirements, strings }: NativeRealmReservations,
  { kernel, layouts, lookup }: Kernel,
  helper: (name: "js.object.get" | "js.object.set") => number | undefined,
): GlobalVariableSlots | undefined {
  const get = helper("js.object.get");
  const object = kernel.objects.find(({ id }) => id === GLOBAL_OBJECT_ID);
  const stored = new Set(
    requirements.description.globalKeys?.declared.flatMap(({ name, state }) => (state === "stored" ? [name] : [])),
  );
  const names = strings.strings.literals.flatMap((literal) =>
    literal.kind === "global" && stored.has(literal.text) ? [literal.global] : [],
  );
  if (get === undefined || !object || names.length === 0) return undefined;
  return {
    object: tx.physicalIndex(object.global),
    names: tx.physicalIndices(names),
    objectType: layouts.object.typeIndex,
    entryType: layouts.propEntry.typeIndex,
    get,
    set: helper("js.object.set"),
    findOwn: tx.physicalIndex(lookup.findOwn),
    initialize: tx.physicalIndex(kernel.functions.initialize),
  };
}
