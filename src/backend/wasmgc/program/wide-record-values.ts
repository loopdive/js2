// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448, #9685) The values of a wide record (`wide-record-layout.ts`): a slot below {@link FIXED} is a field, any other one
// a row of the array.
import {
  block,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectNull,
  recordGet,
  recordSet,
  whileLoopInstrs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { ANY_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { emptyFixed } from "./wide-record-markers.js";
import { objectHeader } from "./record-allocation.js";
import { FIXED, hashKeys, hasRow, rowOf, SHAPE, shapeOf, type WideLayout } from "./wide-record-layout.js";

const data = flags.writable | flags.enumerable | flags.configurable;
// One object with many keys must not make every later one large.
const MAX_ROOM = 24;

const valuesOf = (d: WideLayout, owner: number): NeutralInstr[] => [get(owner), recordGet(d.record, d.valuesField)];

/** An object without properties that starts at the shape in `root`. */
export const allocateWideRecord = (d: WideLayout, prototype: number, root: number): NeutralInstr[] => [
  ...objectHeader(d, prototype, d.shapeField),
  get(root),
  objectNull(d.values),
  ...Array.from({ length: FIXED }, (_, i) => emptyFixed(d, i)).flat(),
  ...(d.expected ? [objectNull(d.values)] : []),
  { op: "record.new", type: d.record },
];

export const loadWideValue = (d: WideLayout, owner: number, slot: number): NeutralInstr[] => [
  get(owner),
  get(slot),
  { op: "call", funcIdx: d.load },
];

export const storeWideValue = (d: WideLayout, owner: number, slot: number, value: number): NeutralInstr[] => [
  get(owner),
  get(slot),
  get(value),
  { op: "call", funcIdx: d.store },
];

export const loadRow = (d: WideLayout, owner: number, row: readonly NeutralInstr[]): NeutralInstr[] => [
  ...valuesOf(d, owner),
  ...row,
  { op: "sequence.get", type: d.values },
];

export const storeRow = (d: WideLayout, owner: number, row: readonly NeutralInstr[], value: number): NeutralInstr[] => [
  ...valuesOf(d, owner),
  ...row,
  get(value),
  { op: "sequence.set", type: d.values },
];

export function getFixed(d: WideLayout, fixed: number): NeutralInstr {
  const field = d.expected?.get(fixed);
  return field ? { op: "call", funcIdx: field.read } : recordGet(d.record, d.fixedField + fixed);
}

export const setFixed = (d: WideLayout, owner: number, fixed: number, value: NeutralInstr): NeutralInstr[] => [
  get(owner),
  value,
  d.expected?.has(fixed)
    ? { op: "call", funcIdx: d.expected.get(fixed)!.write }
    : recordSet(d.record, d.fixedField + fixed),
];

/** Runs `fixed` for the fixed slot in the local `slot`, and goes on behind it for any other. `fixed` must return. */
function bySlot(slot: number, fixed: (index: number) => NeutralInstr[]): NeutralInstr[] {
  const targets = Array.from({ length: FIXED }, (_, i) => i);
  const jump: NeutralInstr[] = [get(slot), { op: "br_table", targets, defaultDepth: FIXED }];
  return [block(targets.reduce((body, i) => [block(body), ...fixed(i), { op: "return" }], jump))];
}

/** (record, slot): the value. */
export const wideLoad = (d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> => ({
  name: "__wide_load",
  typeIdx,
  exported: false,
  locals: [],
  body: [...bySlot(1, (i) => [get(0), getFixed(d, i)]), ...loadRow(d, 0, rowOf(1))],
});

/** (record, slot, value) */
export const wideStore = (d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> => ({
  name: "__wide_store",
  typeIdx,
  exported: false,
  locals: [],
  body: [...bySlot(1, (i) => setFixed(d, 0, i, get(2))), ...storeRow(d, 0, rowOf(1), 2)],
});

/** The record becomes an ordinary object for good. The table is published last. */
export function wideMaterializer(d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(1, {
    table: { name: "table", type: nullableRef(d.propMap) },
    cursor: { name: "cursor", type: nullableRef(d.shape) },
    mask: i32Local("mask"),
    probe: i32Local("probe"),
    slot: i32Local("slot"),
  });
  const entry: NeutralInstr[] = [
    get(at.cursor),
    recordGet(d.shape, SHAPE.slot),
    set(at.slot),
    get(at.cursor),
    recordGet(d.shape, SHAPE.key),
    ...loadWideValue(d, 0, at.slot),
    n(data),
    ...[get(at.cursor), recordGet(d.shape, SHAPE.count), n(1), { op: "i32.sub" } as const],
    objectNull(ANY_OBJECT),
    objectNull(ANY_OBJECT),
    { op: "record.new", type: d.propEntry },
  ];
  return {
    name: "__materialize_wide_record",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...hashKeys(d, shapeOf(d, 0), d.propMap, at, entry),
      get(0),
      objectNull(d.shape),
      recordSet(d.record, d.shapeField),
      get(0),
      objectNull(d.values),
      recordSet(d.record, d.valuesField),
      ...Array.from({ length: FIXED }, (_, i) => [
        get(0),
        ...emptyFixed(d, i),
        recordSet(d.record, d.fixedField + i),
      ]).flat(),
      ...(d.expected ? [get(0), objectNull(d.values), recordSet(d.record, d.fixedField + FIXED)] : []),
      get(0),
      get(at.table),
      recordSet(d.object, O.props),
      get(at.table),
    ],
  };
}

/** The record gets the shape that `next` loads and its number of keys. */
export function publishShape(d: WideLayout, owner: number, next: readonly NeutralInstr[]): NeutralInstr[] {
  const count: NeutralInstr[] = [...next, recordGet(d.shape, SHAPE.count)];
  return [
    ...[get(owner), ...next, recordSet(d.record, d.shapeField)],
    ...[get(owner), ...count, recordSet(d.object, O.count)],
    ...[get(owner), ...count, recordSet(d.object, O.nextSeq)],
  ];
}

/** (record, next shape, value): the record gets the last key of the shape. */
export function wideAppend(d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const [owner, next, value] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    values: { name: "values", type: nullableRef(d.values) },
    slot: i32Local("slot"),
    row: i32Local("row"),
    room: i32Local("room"),
    start: { name: "start", type: nullableRef(d.shape) },
  });
  const publishValues: NeutralInstr[] = [get(owner), get(at.values), recordSet(d.record, d.valuesField)];
  // The next object that starts like this one gets the room at once: the array is made at the first key with a row.
  const rememberRoom: NeutralInstr[] = [
    get(next),
    set(at.start),
    ...whileLoopInstrs<NeutralInstr>([
      get(at.start),
      recordGet(d.shape, SHAPE.slot),
      n(FIXED),
      { op: "i32.eq" },
      { op: "br_if", depth: 1 },
      get(at.start),
      recordGet(d.shape, SHAPE.parent),
      set(at.start),
    ]),
    get(at.room),
    get(at.start),
    recordGet(d.shape, SHAPE.room),
    { op: "i32.gt_u" },
    get(at.room),
    n(MAX_ROOM),
    { op: "i32.le_u" },
    { op: "i32.and" },
    ifEmpty<NeutralInstr>([get(at.start), get(at.room), recordSet(d.shape, SHAPE.room)]),
  ];
  const grow: NeutralInstr[] = [
    get(at.row),
    get(at.row),
    n(1),
    { op: "i32.shr_u" },
    { op: "i32.add" },
    n(2),
    { op: "i32.add" },
    tee(at.room),
    { op: "sequence.new_default", type: d.values },
    tee(at.values),
    n(0),
    ...valuesOf(d, owner),
    n(0),
    get(at.row),
    { op: "sequence.copy", to: d.values, from: d.values },
    ...publishValues,
    ...rememberRoom,
  ];
  return {
    name: "__wide_append",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...[get(next), recordGet(d.shape, SHAPE.slot), set(at.slot), ...hasRow(at.slot)],
      ifEmpty<NeutralInstr>(
        [
          ...[...rowOf(at.slot), set(at.row)],
          ...[...valuesOf(d, owner), tee(at.values), { op: "object.is_null" } as const],
          ifEmpty<NeutralInstr>(
            [
              get(next),
              recordGet(d.shape, SHAPE.room),
              { op: "sequence.new_default", type: d.values },
              set(at.values),
              ...publishValues,
            ],
            [get(at.row), get(at.values), { op: "sequence.length" }, { op: "i32.ge_u" }, ifEmpty<NeutralInstr>(grow)],
          ),
          // All three paths leave the current array in values, including growth.
          get(at.values),
          get(at.row),
          get(value),
          { op: "sequence.set", type: d.values },
        ],
        storeWideValue(d, owner, at.slot, value),
      ),
      ...publishShape(d, owner, [get(next)]),
    ],
  };
}
