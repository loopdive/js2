// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9683, #10353) Literal reads from an ordinary table on the object, its prototype or a function.
import {
  i32Const as n,
  i32Local,
  globalGet,
  unlessSame,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  eqz,
  miss,
  block,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { guardOrdinaryObject } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { advanceObjectPropertyProbe, searchByIdentity } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD as E } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  PLAIN_MARKS,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { liveField, propertyCollision } from "./literal-field-tests.js";
import { PLACE, type WideLayout } from "./wide-record-layout.js";

const and = { op: "i32.and" } as const;
const [OBJECT, KEY, KEY_PLACE] = [0, 1, 2];

export const tableLocals = (d: WideLayout) => ({
  owner: { name: "tableOwner", type: nullableRef(d.object) },
  map: { name: "map", type: nullableRef(d.propMap) },
  mask: i32Local("mask"),
  slot: i32Local("tableSlot"),
  entry: { name: "entry", type: nullableRef(d.propEntry) },
});
export type TableLocals = Record<keyof ReturnType<typeof tableLocals>, number>;

/** Leaves where the object in `owner` has no table. */
const loadMap = (d: WideLayout, at: TableLocals): NeutralInstr[] => [
  get(at.owner),
  recordGet(d.object, O.props),
  tee(at.map),
  { op: "object.is_null" },
  miss,
];

export const loadTable = (d: WideLayout, at: TableLocals): NeutralInstr[] => [
  ...loadMap(d, at),
  get(at.map),
  { op: "sequence.length" },
  n(1),
  { op: "i32.sub" },
  set(at.mask),
];

const literalKey = [get(KEY), objectAs(COMPARABLE_OBJECT)];
export const searchTable = (
  d: WideLayout,
  at: TableLocals,
  hit: NeutralInstr[],
  other?: NeutralInstr[],
): NeutralInstr => searchByIdentity({ ...at, entryType: d.propEntry, mapType: d.propMap }, literalKey, hit, other);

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

/** An absent own key can use its last slot in the prototype. A hint miss proves nothing. */
function inheritedData(d: WideLayout, at: TableLocals) {
  return {
    parent: at.owner,
    probe: block([
      ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, at.owner, miss),
      ...loadMap(d, at),
      ...liveField(d, { map: at.map, cell: at.entry }, KEY),
      { op: "return" },
    ]),
  };
}

const hintedSlot = (d: WideLayout, at: TableLocals, skip = 0): NeutralInstr[] => {
  const hash: NeutralInstr[] = [get(KEY_PLACE), recordGet(d.place, PLACE.hash)];
  if (skip) hash.push(n(skip), { op: "i32.add" });
  return [...hash, get(at.mask), and];
};

const dataRead = (d: WideLayout, at: TableLocals, leave = GENERAL): NeutralInstr[] => [
  ...flagsAre(d, at, flags.accessor | flags.tombstone, 0, leave),
  get(at.entry),
  recordGet(d.propEntry, E.value),
  { op: "return" },
];

/** Only a live accessor on the verified parent can bypass general Get. Another
 * realm or a replacement getter misses even if the carrier type is identical. */
function inheritedEntry(d: WideLayout, at: TableLocals) {
  const sizes = d.collectionSizes;
  if (!sizes?.length) return searchTable(d, at, dataRead(d, at));
  const getter = (): NeutralInstr[] => [get(at.entry), recordGet(d.propEntry, E.get)];
  return searchTable(d, at, [
    block(dataRead(d, at, 0)),
    ...flagsAre(d, at, flags.tombstone, 0, GENERAL),
    ...sizes.map(({ type, singleton, read }) =>
      block([
        ...getter(),
        objectIs(type),
        eqz,
        miss,
        ...getter(),
        objectAs(type),
        globalGet(singleton),
        ...unlessSame,
        get(OBJECT),
        { op: "call", funcIdx: read },
        { op: "return" },
      ]),
    ),
    { op: "br", depth: GENERAL },
  ]);
}

/** An array counts its permanent length entry. Map and Set entries live outside the property table.
 * Only selected literal names reach this probe. A missed identity check alone cannot exclude equal string keys.
 * After selecting the immediate prototype, leave to the original getter on every failed guard. */
function collectionParent(d: WideLayout, at: TableLocals): NeutralInstr[] {
  const field = (index: number) => [get(at.owner), recordGet(d.object, index)];
  const brand = (mark: number): NeutralInstr[] => [...field(O.flags), n(mark), { op: "i32.eq" }];
  const decline = { op: "br_if", depth: 1 } as const;
  return [
    ...brand(REALM_BRAND.array),
    ifEmpty<NeutralInstr>(
      [...field(O.count), n(1), { op: "i32.ne" }, decline],
      [
        ...field(O.count),
        decline,
        ...brand(REALM_BRAND.Map),
        ...brand(REALM_BRAND.Set),
        { op: "i32.or" },
        eqz,
        decline,
      ],
    ),
    ...field(O.proto),
    tee(at.owner),
    { op: "object.is_null" },
    miss,
    ...guardOrdinaryObject(
      { objectType: d.object, stringWrapperType: d.stringWrapper },
      at.owner,
      miss,
      PLAIN_MARKS | flags.arrayExotic,
    ),
  ];
}

/** A closure's own data lives in its bag. Keep the closure as receiver on every miss. */
function tableReceiver(d: WideLayout, first: number, root?: number) {
  const { at, locals } = localSlotTable(first, tableLocals(d));
  const test = [get(OBJECT), objectIs(d.object)];
  const owner = [get(OBJECT), objectAs(d.object), set(at.owner)];
  if (root === undefined) return { at, locals, select: [...test, eqz, miss, ...owner] };
  const bag = first + locals.length;
  locals.push({ name: "bag", type: { kind: "anyref" } });
  const decline = { op: "br_if", depth: 1 } as const;
  const closure = [
    get(OBJECT),
    objectIs(root),
    eqz,
    decline,
    get(OBJECT),
    objectAs(root),
    recordGet(root, CLOSURE_BAG_FIELD_IDX),
    tee(bag),
    objectIs(d.object),
    eqz,
    decline,
    get(bag),
    objectAs(d.object),
    set(at.owner),
  ];
  return { at, locals, select: [...test, ifEmpty<NeutralInstr>(owner, closure)] };
}

export type TableRead = "get" | "probe" | "collection";

/** A wide record publishes its table only after retiring its shape. A miss can
 * still be a live record, a collision or an accessor, so leave all inputs alone. */
export function firstTableRead(d: WideLayout, kind: TableRead) {
  const root = kind === "get" ? d.records?.closure?.root : undefined;
  const { at, locals, select } = tableReceiver(d, 3, root);
  const index = hintedSlot(d, at);
  const cell = { map: at.map, cell: at.entry };
  const decline = { op: "br_if", depth: 1 } as const;
  const direct: NeutralInstr[] = [
    ...loadTable(d, at),
    // A successful load proves this table is nonempty. Both slots use the same length minus one.
    ...propertyCollision(d, cell, KEY, miss, [...index, tee(at.slot)], { maskedIndex: true }),
    ifEmpty<NeutralInstr>([
      ...advanceObjectPropertyProbe(at.slot, at.mask),
      ...propertyCollision(d, cell, KEY, decline, [get(at.slot)], { inBounds: true }),
      decline,
    ]),
    ...dataRead(d, at, 0),
  ];
  const probe: NeutralInstr[] =
    kind === "collection"
      ? [block(direct), ...collectionParent(d, at), ...loadTable(d, at), ...index, set(at.slot), inheritedEntry(d, at)]
      : direct;
  return { locals, body: block([...select, ...probe]) };
}

/** Continue after the two direct probes. A different receiver or a bad hint can skip
 * an entry, so only a live identity match can bypass the general operation. */
export function tableKeyRead(d: WideLayout, first: number) {
  const { at, locals, select } = tableReceiver(d, first, d.records?.closure?.root);
  return {
    locals,
    inherited: inheritedData(d, at),
    body: block([
      ...select,
      ...loadTable(d, at),
      ...hintedSlot(d, at, 2),
      set(at.slot),
      searchTable(d, at, dataRead(d, at)),
    ]),
  };
}
