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
import type { StringMethodSlots } from "./string-method-cells.js";

/** The parts of the realm's kernel that an entry of one of its objects is found with. */
interface Kernel {
  readonly kernel: {
    readonly objects: readonly { readonly id: string; readonly global: GlobalReservation }[];
    readonly functions: { readonly initialize: FunctionReservation };
  };
  readonly layouts: { readonly object: TypeReservation; readonly propEntry: TypeReservation };
  readonly lookup: { readonly findOwn: FunctionReservation };
}

/** What finds the entries of the object `id`, where the realm has it. */
function cellSlots(tx: PhysicalModuleReservations, { kernel, layouts, lookup }: Kernel, id: string) {
  const object = kernel.objects.find((candidate) => candidate.id === id);
  return (
    object && {
      object: tx.physicalIndex(object.global),
      objectType: layouts.object.typeIndex,
      entryType: layouts.propEntry.typeIndex,
      findOwn: tx.physicalIndex(lookup.findOwn),
      initialize: tx.physicalIndex(kernel.functions.initialize),
    }
  );
}

/** (#9030) The `var`s that the realm stores in its global object, of a program that reads some of them by name. */
export function globalVariableSlots(
  tx: PhysicalModuleReservations,
  { requirements, strings }: NativeRealmReservations,
  kernel: Kernel,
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

/** (#9614) The methods of texts, of a program that reads some of them by name. */
export function stringMethodSlots(
  tx: PhysicalModuleReservations,
  { strings }: NativeRealmReservations,
  kernel: Kernel,
  helper: (name: "js.object.try-read-string-prototype-data") => number | undefined,
): StringMethodSlots | undefined {
  const read = helper("js.object.try-read-string-prototype-data");
  const cells = cellSlots(tx, kernel, "%String.prototype%");
  if (read === undefined || !cells) return undefined;
  const { anyStrTypeIdx: text, hashedStrTypeIdx: hashedString } = strings.strings.layout;
  return { ...cells, read, text, hashedString };
}
