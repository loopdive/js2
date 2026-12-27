// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10000) `js.object.try-copy-own(source, target) -> done`: CopyDataProperties of a plain object that lost no property
 * and holds only enumerable data properties, onto a new object without any. Reading those runs no code, so the table is
 * copied as it is: each entry keeps its place, and the number it was created by. Anything else answers 0 before any
 * change, and the specified steps run (`dynamic-copy-properties.ts`).
 */
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { Definition } from "./dense-array-bodies.js";
import {
  i32Const as n,
  i32Local,
  localGet as get,
  localSet as set,
  localSlotTable,
  nullableRef,
  objectAs,
  recordSet,
} from "./emit-idioms.js";
import { freshOrdinaryDataEntry } from "./fresh-ordinary-record-body.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import {
  admitPlainObject,
  eachEntry,
  entryField,
  entryFlag,
  objectField,
  type PlainObjectOperands,
  SCAN_DEPTH,
} from "./plain-own-entries.js";

const TARGET = 1;

export function buildPlainOwnCopy(d: PlainObjectOperands): Definition {
  const { locals, at } = localSlotTable(2, {
    owner: { name: "owner", type: nullableRef(d.objectTypeIdx) },
    fresh: { name: "fresh", type: nullableRef(d.objectTypeIdx) },
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
    cursor: i32Local("cursor"),
    capacity: i32Local("capacity"),
    copy: { name: "copy", type: nullableRef(d.mapTypeIdx) },
  });
  const { owner, fresh, cursor, copy } = at;
  const leave: NeutralInstr = { op: "br_if", depth: 0 };
  const publish = (field: number, value: NeutralInstr[]): NeutralInstr[] => [
    get(fresh),
    ...value,
    recordSet(d.objectTypeIdx, field),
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
          set(fresh),
          ...objectField(d, fresh, OBJECT_FIELD.nextSeq),
          // The place of an entry can depend on a deleted one before it.
          ...objectField(d, owner, OBJECT_FIELD.tombstones),
          { op: "i32.or" },
          leave,
          // Neither has a table while it is a record: reading that makes the record an ordinary object
          // (`record-table-reads.ts`).
          ...objectField(d, fresh, OBJECT_FIELD.props),
          { op: "object.is_null" },
          leave,
          ...objectField(d, owner, OBJECT_FIELD.props),
          { op: "sequence.length" },
          { op: "sequence.new_default", type: d.mapTypeIdx },
          set(copy),
          ...eachEntry(d, at, owner, [
            ...entryFlag(d, at, flags.enumerable | flags.accessor | flags.moduleBinding),
            n(flags.enumerable),
            { op: "i32.ne" },
            { op: "br_if", depth: SCAN_DEPTH },
            get(copy),
            get(cursor),
            ...freshOrdinaryDataEntry(
              d.entryTypeIdx,
              [...entryField(d, at, PROP_ENTRY_FIELD.key), objectAs(COMPARABLE_OBJECT)],
              entryField(d, at, PROP_ENTRY_FIELD.value),
              flags.writable | flags.enumerable | flags.configurable,
              entryField(d, at, PROP_ENTRY_FIELD.seq),
            ),
            { op: "sequence.set", type: d.mapTypeIdx },
          ]),
          ...publish(OBJECT_FIELD.props, [get(copy), { op: "object.non_null" }]),
          ...[OBJECT_FIELD.count, OBJECT_FIELD.nextSeq].flatMap((field) =>
            publish(field, objectField(d, owner, field)),
          ),
          n(1),
          { op: "return" },
        ],
      },
      n(0),
    ],
  };
}
