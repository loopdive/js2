// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };
const ret: NeutralInstr = { op: "return" };

/** A raw own lookup, never a Get. A cached cell preserves descriptor identity, so the caller
 * still sees the current getter, writability and value. The layout sentinel is tombstoned.
 * Only the receiver itself invalidates this vector on insertion, so never cache a parent miss. */
function lookup(
  slots: NativeReceiverSlots,
  typeIdx: number,
  receiver: number,
  resolved: number,
  parent: boolean,
  proven = false,
): WasmFunction<NeutralInstr> {
  const { object, propEntry, hashedString } = slots;
  const propMap = receiverViewType(slots);
  // (searched object, actual key, expected literal, private slot [, layout owner]).
  const owner = parent ? 4 : 0;
  const { locals, at } = localSlotTable(parent ? 5 : proven ? 3 : 4, {
    layout: { name: "layout", type: nullable(propMap) },
    cell: { name: "cell", type: nullable(propEntry) },
  });
  const slow: NeutralInstr[] = [get(0), get(1), { op: "call", funcIdx: slots.findOwn }];
  const sameParent: NeutralInstr[] = [
    get(owner),
    { op: "record.get", type: object, field: OBJECT_FIELD.proto },
    get(0),
    { op: "object.same" },
    eqz,
    miss,
  ];
  return {
    name: proven ? "__lookup_known_own" : parent ? "__lookup_layout_parent" : "__lookup_layout_own",
    exported: false,
    typeIdx,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(owner),
          { op: "object.is", type: receiver },
          eqz,
          miss,
          ...(proven
            ? []
            : ([
                get(1),
                { op: "object.is", type: hashedString },
                eqz,
                miss,
                get(1),
                { op: "object.as", type: hashedString },
                get(2),
                { op: "object.same" },
                eqz,
                miss,
              ] as NeutralInstr[])),
          ...(parent ? sameParent : []),
          get(owner),
          { op: "object.as", type: receiver },
          { op: "record.get", type: receiver, field: resolved },
          tee(at.layout),
          get(proven ? 2 : 3),
          { op: "sequence.get", type: propMap },
          set(at.cell),
          ...(!parent ? [get(at.cell), { op: "object.is_null" } as const, ifEmpty([get(at.cell), ret])] : []),
          get(at.cell),
          { op: "record.get", type: propEntry, field: PROP_ENTRY_FIELD.flags },
          n(flags.tombstone),
          { op: "i32.and" },
          eqz,
          ifEmpty([get(at.cell), ret]),
          ...slow,
          set(at.cell),
          ...(parent ? [get(at.cell), { op: "object.is_null" } as const, ifEmpty([get(at.cell), ret])] : []),
          get(at.layout),
          get(proven ? 2 : 3),
          get(at.cell),
          ...(parent ? ([{ op: "object.non_null" }] satisfies NeutralInstr[]) : []),
          { op: "sequence.set", type: propMap },
          get(at.cell),
          ret,
        ],
      },
      ...slow,
    ],
  };
}

/** Keep these slots separate from each other and from ordinary Get results. A resolved Get
 * carries no ownership proof. All three portions retire in place with the existing vector. */
export function helperLayout(start: number) {
  const own = new Map<number, number>();
  const parents = new Map<number, number>();
  let size = start;
  function reserve(key: number, parent: boolean) {
    const slots = parent ? parents : own;
    if (!slots.has(key)) slots.set(key, size++);
    return slots.get(key)!;
  }
  const ownSlot = (key: number) => own.get(key);
  function emit(mod: PhysicalModuleStorage<NeutralInstr>, slots: NativeReceiverSlots, receiver: number, field: number) {
    const object = nullable(slots.object);
    const literal = nullable(slots.hashedString);
    const params: ValType[] = [object, { kind: "anyref" }, literal, { kind: "i32" }];
    let nextType = indexPhysicalTypes(mod.types).entries.length;
    const append = (parent: boolean, proven = false) => {
      const typeIdx = nextType++;
      mod.types.push({
        kind: "func",
        params: proven ? [object, { kind: "anyref" }, { kind: "i32" }] : parent ? [...params, object] : params,
        results: [nullable(slots.propEntry)],
      });
      return mod.functions.push(lookup(slots, typeIdx, receiver, field, parent, proven)) - 1;
    };

    const direct = own.size ? append(false) : -1;
    const inherited = parents.size ? append(true) : -1;
    type Probe = { key: number; owner?: number; proven?: boolean };
    const known = own.size ? append(false, true) : -1;
    const slotOf = ({ key, owner }: Probe) => (owner === undefined ? own : parents).get(key)!;
    const resolve = ({ key, owner, proven }: Probe): NeutralInstr[] =>
      proven && owner === undefined
        ? [n(slotOf({ key })), { op: "call", funcIdx: known }]
        : [
            { op: "global.get", index: key },
            { op: "object.as", type: slots.hashedString },
            n(slotOf({ key, owner })),
            ...(owner === undefined ? [] : [get(owner)]),
            { op: "call", funcIdx: owner === undefined ? direct : inherited },
          ];
    return { resolve, direct, known, slotOf, ownSlot, receiver, resolved: field };
  }
  return { reserve, ownSlot, emit, size: () => size };
}

export type HelperLookup = ReturnType<ReturnType<typeof helperLayout>["emit"]>;
