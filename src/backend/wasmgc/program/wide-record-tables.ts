// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9683) The search for a literal key in the property table of an object that is no wide record, or of a function.
import {
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
  unlessSame,
  eqz,
  block,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { searchByIdentity } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD as E } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { hashOf, PLACE, type WideLayout } from "./wide-record-layout.js";

const and = { op: "i32.and" } as const;
const [OBJECT, KEY] = [0, 1];

export const tableLocals = (d: WideLayout) => ({
  owner: { name: "tableOwner", type: nullableRef(d.object) },
  map: { name: "map", type: nullableRef(d.propMap) },
  mask: i32Local("mask"),
  slot: i32Local("tableSlot"),
  entry: { name: "entry", type: nullableRef(d.propEntry) },
});
export type TableLocals = Record<keyof ReturnType<typeof tableLocals>, number>;

/** Leaves where the object in `owner` has no table. */
export const loadTable = (d: WideLayout, at: TableLocals): NeutralInstr[] => [
  get(at.owner),
  recordGet(d.object, O.props),
  tee(at.map),
  { op: "object.is_null" },
  { op: "br_if", depth: 0 },
  get(at.map),
  { op: "sequence.length" },
  n(1),
  { op: "i32.sub" },
  set(at.mask),
];
export const searchTable = (
  d: WideLayout,
  at: TableLocals,
  hit: NeutralInstr[],
  other?: NeutralInstr[],
): NeutralInstr =>
  searchByIdentity(
    { ...at, entryType: d.propEntry, mapType: d.propMap },
    [get(KEY), objectAs(d.hashedString)],
    hit,
    other,
  );
/** Leaves unless the entry's `asked` flags are the `wanted` ones. */
export const flagsAre = (
  d: WideLayout,
  at: TableLocals,
  asked: number,
  wanted: number,
  depth: number,
): NeutralInstr[] => [
  get(at.entry),
  recordGet(d.propEntry, E.flags),
  n(asked),
  and,
  n(wanted),
  { op: "i32.ne" },
  { op: "br_if", depth },
];

/** The block's end is the general operation: out of `hit`, the loop, its block and the block around them. */
export const GENERAL = 3;

/**
 * Returns the value of an own data property from the table of an object or of a function. Most programs call the functions
 * of one object by most names, as in `scanner.next()`, so the key's place remembers the object and its entry. A table keeps
 * the entry of a key until the key is deleted, which marks the entry.
 */
export function tableKeyRead(d: WideLayout, place: number, first: number) {
  const { at, locals } = localSlotTable(first, tableLocals(d));
  const root = d.records?.closure?.root;
  const functionTable: NeutralInstr[] =
    root === undefined
      ? [{ op: "br", depth: 1 }]
      : [
          get(OBJECT),
          objectIs(root),
          eqz,
          { op: "br_if", depth: 1 },
          get(OBJECT),
          objectAs(root),
          recordGet(root, CLOSURE_BAG_FIELD_IDX),
          objectIs(d.object),
          eqz,
          { op: "br_if", depth: 1 },
          get(OBJECT),
          objectAs(root),
          recordGet(root, CLOSURE_BAG_FIELD_IDX),
          objectAs(d.object),
          set(at.owner),
        ];
  const value: NeutralInstr[] = [get(at.entry), recordGet(d.propEntry, E.value), { op: "return" }];
  const isData = (depth: number) => flagsAre(d, at, flags.accessor | flags.tombstone, 0, depth);
  const remembered = block([
    ...[get(OBJECT), get(place), recordGet(d.place, PLACE.holder), ...unlessSame],
    ...[get(place), recordGet(d.place, PLACE.entry), set(at.entry)],
    ...isData(0),
    ...value,
  ]);
  const remember: NeutralInstr[] = [
    ...[get(place), get(OBJECT), recordSet(d.place, PLACE.holder)],
    ...[get(place), get(at.entry), recordSet(d.place, PLACE.entry)],
  ];
  return {
    locals,
    body: block([
      remembered,
      get(OBJECT),
      objectIs(d.object),
      ifEmpty<NeutralInstr>([get(OBJECT), objectAs(d.object), set(at.owner)], functionTable),
      ...loadTable(d, at),
      get(KEY),
      objectAs(d.hashedString),
      hashOf(d),
      get(at.mask),
      and,
      set(at.slot),
      searchTable(d, at, [...isData(GENERAL), ...remember, ...value]),
    ]),
  };
}
