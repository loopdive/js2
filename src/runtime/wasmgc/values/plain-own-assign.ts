// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10006) `js.object.try-assign-own(source, target) -> done`: one source of `Object.assign`. The source is a plain
 * object that holds only enumerable data properties whose keys are names, the target a plain extensible one. Each
 * [[Set]] changes the value of a writable data property of the target or adds a property that no prototype has. None of
 * this runs code, and names come in the specified order. So where it meets another property it answers 0, and the
 * specified steps (`dynamic-copy-properties.ts`) begin at the first property: they store the same values once more,
 * then go on.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { Definition } from "./dense-array-bodies.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import { eachOrdinaryParent } from "./fresh-ordinary-record-body.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import {
  defineOnTarget,
  eachInOrder,
  gatherInOrder,
  IN_ORDER_DEPTH,
  ownDataSlots,
  TARGET,
} from "./own-data-in-order.js";
import {
  admitPlainObject,
  ALLOWED_MARKS,
  entryField,
  entryValue,
  objectField,
  passedObject,
  type PlainObjectOperands,
  refuseUnlessName,
} from "./plain-own-entries.js";

const SOURCE = 0;

export function buildPlainOwnAssign(d: PlainObjectOperands): Definition {
  const { locals, at } = localSlotTable(2, {
    ...ownDataSlots(d),
    held: { name: "held", type: nullableRef(d.entryTypeIdx) },
    parent: { name: "parent", type: nullableRef(d.objectTypeIdx) },
    next: { name: "next", type: nullableRef(d.objectTypeIdx) },
  });
  const { owner, target, held, parent, next } = at;
  const done: NeutralInstr[] = [n(1), { op: "return" }];
  const leave = (depth: number): NeutralInstr => ({ op: "br_if", depth });
  /** The property of the object in `holder` under the key of the entry. */
  const find = (holder: number): NeutralInstr[] => [
    get(holder),
    { op: "object.non_null" },
    ...entryValue(d, at, PROP_ENTRY_FIELD.key),
    { op: "call", funcIdx: d.findOrdinary },
  ];
  const add: NeutralInstr[] = [
    get(target),
    set(parent),
    eachOrdinaryParent(
      { objectType: d.objectTypeIdx, stringWrapperType: d.stringWrapperType },
      { cursor: parent, next },
      {
        fail: (depth) => leave(IN_ORDER_DEPTH + 1 + depth),
        allowed: ALLOWED_MARKS,
        body: [...find(parent), { op: "object.is_null" }, { op: "i32.eqz" }, leave(IN_ORDER_DEPTH + 3)],
      },
    ),
    ...defineOnTarget(d, at),
  ];
  const change: NeutralInstr[] = [
    get(held),
    recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.flags),
    n(flags.writable | flags.accessor | flags.moduleBinding),
    { op: "i32.and" },
    n(flags.writable),
    { op: "i32.ne" },
    leave(IN_ORDER_DEPTH + 1),
    get(held),
    ...entryField(d, at, PROP_ENTRY_FIELD.value),
    recordSet(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
  ];
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...admitPlainObject(d, owner, passedObject(SOURCE)),
          // Where there is nothing to store, a target that is a record stays one.
          ...objectField(d, owner, OBJECT_FIELD.count),
          { op: "i32.eqz" },
          ifEmpty(done),
          ...admitPlainObject(d, target, passedObject(TARGET), flags.nullPrototype),
          // A record becomes an ordinary object by this (`record-table-reads.ts`).
          ...objectField(d, target, OBJECT_FIELD.props),
          { op: "object.is_null" },
          leave(0),
          ...gatherInOrder(d, at, 0, (depth) => refuseUnlessName(d, at, depth)),
          ...eachInOrder(d, at, [...find(target), tee(held), { op: "object.is_null" }, ifEmpty(add, change)]),
          ...done,
        ],
      },
      n(0),
    ],
  };
}
