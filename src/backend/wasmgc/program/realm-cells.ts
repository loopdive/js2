// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Table entries of an object of the realm, each in a global that the realm sets once it has started. The entry of a key
// stays the same while the table grows: a deletion or an accessor marks it (`tombstoneOwnEntry`), and a new property of
// the same name gets another one.
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  PhysicalModuleStorage,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";

export interface RealmCellSlots {
  /** The global that holds the object. */
  readonly object: number;
  readonly objectType: number;
  readonly entryType: number;
  readonly findOwn: number;
  /** The function that starts the realm, and so defines the properties. */
  readonly initialize: number;
}

/** The parts of the realm's kernel that an entry of one of its objects is found with. */
export interface CellKernel {
  readonly kernel: {
    readonly objects: readonly { readonly id: string; readonly global: GlobalReservation }[];
    readonly functions: { readonly initialize: FunctionReservation };
  };
  readonly layouts: { readonly object: TypeReservation; readonly propEntry: TypeReservation };
  readonly lookup: { readonly findOwn: FunctionReservation };
}

/** What finds the entries of the object `id`, where the realm has it. */
export function cellSlots(
  tx: PhysicalModuleReservations,
  { kernel, layouts, lookup }: CellKernel,
  id: string,
): RealmCellSlots | undefined {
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

export function realmCells(mod: PhysicalModuleStorage<NeutralInstr>, slots: RealmCellSlots) {
  const cells = new Map<number, number>();
  const type = { kind: "ref_null", typeIdx: slots.entryType } as const;
  return {
    type,
    /** The global with the entry of the key that the global `key` holds. It is null before the start and for no entry. */
    of(key: number): number {
      const cell = cells.get(key) ?? mod.globals.length + cells.size;
      cells.set(key, cell);
      return cell;
    },
    used: () => cells.size > 0,
    globals: (): GlobalDef<NeutralInstr>[] => [
      ...mod.globals,
      ...[...cells].map(
        ([key]): GlobalDef<NeutralInstr> => ({
          name: `${mod.globals[key]!.name}:cell`,
          type,
          mutable: true,
          init: [{ op: "object.null", type: slots.entryType }],
        }),
      ),
    ],
    /** `functions`, where the start of the realm sets the cells. It returns early the next time, and throws if it fails. */
    setAtStart: (functions: readonly WasmFunction<NeutralInstr>[]): WasmFunction<NeutralInstr>[] =>
      functions.map((fn, index) =>
        index !== slots.initialize
          ? fn
          : {
              ...fn,
              body: [
                ...fn.body,
                ...[...cells].flatMap(([key, cell]): NeutralInstr[] => [
                  { op: "global.get", index: slots.object },
                  { op: "object.as", type: slots.objectType },
                  { op: "global.get", index: key },
                  { op: "call", funcIdx: slots.findOwn },
                  { op: "global.set", index: cell },
                ]),
              ],
            },
      ),
  };
}
