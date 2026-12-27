// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10000) `js.object.try-copy-own(source, target, excluded) -> done`: CopyDataProperties of a plain object that holds
 * only enumerable data properties, onto the object of a literal or a rest element. Reading those runs no code. Onto a
 * target without properties the table is copied as it is: each entry keeps its place, and the number it was created by.
 * (#10006) Otherwise, and without the property keys in the argument vector `excluded` (null for none), each property is
 * defined in turn. Anything else answers 0 before any change, and the specified steps run
 * (`dynamic-copy-properties.ts`).
 */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { argumentVectorEach, argumentVectorElement } from "./argument-vector-bodies.js";
import type { Definition } from "./dense-array-bodies.js";
import {
  f64Const,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  objectAs,
  objectNull,
  recordSet,
} from "./emit-idioms.js";
import { freshOrdinaryDataEntry } from "./fresh-ordinary-record-body.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { eachInOrder, entryValue, gatherInOrder, gatherOwnData, ownDataSlots } from "./own-data-in-order.js";
import { admitPlainObject, entryField, objectField, type PlainObjectOperands } from "./plain-own-entries.js";

const [TARGET, EXCLUDED] = [1, 2];

export function buildPlainOwnCopy(d: PlainObjectOperands): Definition {
  const { locals, at } = localSlotTable(3, ownDataSlots(d));
  const { owner, target, cursor, entry, gathered } = at;
  const leave: NeutralInstr = { op: "br_if", depth: 0 };
  const done: NeutralInstr[] = [n(1), { op: "return" }];
  const publish = (field: number, value: NeutralInstr[]): NeutralInstr[] => [
    get(target),
    ...value,
    recordSet(d.objectTypeIdx, field),
  ];
  const leaveOutExcluded: NeutralInstr[] = [
    get(EXCLUDED),
    { op: "object.is_null" },
    ifEmpty<NeutralInstr>(
      [],
      argumentVectorEach(d, [get(EXCLUDED)], cursor, 1, [
        get(owner),
        { op: "object.non_null" },
        ...argumentVectorElement(d, [get(EXCLUDED)], [get(cursor)]),
        { op: "call", funcIdx: d.findOrdinary },
        tee(entry),
        { op: "object.is_null" },
        ifEmpty<NeutralInstr>(
          [],
          [
            get(gathered),
            ...entryField(d, at, PROP_ENTRY_FIELD.seq),
            objectNull(d.entryTypeIdx),
            { op: "sequence.set", type: d.mapTypeIdx },
          ],
        ),
      ]),
    ),
  ];
  const oneByOne: NeutralInstr[] = [
    ...gatherInOrder(d, at, 1),
    ...leaveOutExcluded,
    ...eachInOrder(d, at, [
      get(TARGET),
      ...entryValue(d, at, PROP_ENTRY_FIELD.key),
      ...entryValue(d, at, PROP_ENTRY_FIELD.value),
      f64Const(FULL_DATA_DESCRIPTOR),
      { op: "call", funcIdx: d.defineData },
    ]),
    ...done,
  ];
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...admitPlainObject(d, owner),
          get(TARGET),
          { op: "value.to_object" },
          objectAs(d.objectTypeIdx),
          set(target),
          // Neither has a table while it is a record: reading that makes the record an ordinary object
          // (`record-table-reads.ts`).
          ...objectField(d, target, OBJECT_FIELD.props),
          { op: "object.is_null" },
          leave,
          get(EXCLUDED),
          { op: "object.is_null" },
          { op: "i32.eqz" },
          ...objectField(d, target, OBJECT_FIELD.nextSeq),
          { op: "i32.or" },
          // The place of an entry can depend on a deleted one before it.
          ...objectField(d, owner, OBJECT_FIELD.tombstones),
          { op: "i32.or" },
          ifEmpty(oneByOne),
          ...gatherOwnData(
            d,
            at,
            {
              length: [...objectField(d, owner, OBJECT_FIELD.props), { op: "sequence.length" }],
              place: [get(cursor)],
              value: freshOrdinaryDataEntry(
                d.entryTypeIdx,
                [...entryField(d, at, PROP_ENTRY_FIELD.key), objectAs(COMPARABLE_OBJECT)],
                entryField(d, at, PROP_ENTRY_FIELD.value),
                flags.writable | flags.enumerable | flags.configurable,
                entryField(d, at, PROP_ENTRY_FIELD.seq),
              ),
            },
            0,
          ),
          ...publish(OBJECT_FIELD.props, [get(gathered), { op: "object.non_null" }]),
          ...[OBJECT_FIELD.count, OBJECT_FIELD.nextSeq].flatMap((field) =>
            publish(field, objectField(d, owner, field)),
          ),
          ...done,
        ],
      },
      n(0),
    ],
  };
}
