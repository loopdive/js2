// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What one property site remembers of the last compact record it read. A shape fixes the own keys of a record, so with
 * the shape known the site needs no search: an own key has a known slot, and an inherited one a known cell, as long as
 * every prototype on the way to it still has the same parent and gained no property. The cell keeps its identity while
 * the property is live, and its flags tell once it is deleted or an accessor.
 *
 * A site whose receiver is a variable of the module remembers an own cell of that one object instead: `Direction.UP`,
 * `Strength.weaker`, a variable in the module's own scope object.
 *
 * A site keeps at most one shape and one prototype chain, or one such object, alive.
 *
 * `recordRead` is the code in place, and `ownerRead` that of a module variable. Its code for a compact record is in a
 * function that all such sites share (`missedOwnerRead`): their object seldom changes.
 */
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  recordGet as field,
  objectNull as nil,
  nullableRef as nullable,
  recordSet as store,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { guardOrdinaryObject } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { COMPARABLE_OBJECT, NO_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import { loadValue, recordSlots, shapeKey, type RecordLayout } from "./compact-record-storage.js";

/** Prototypes that a cached inherited read can pass before it reaches the holder. */
const PASSED = 2;
const passed = Array.from({ length: PASSED }, (_, i) => i);
const ret: NeutralInstr = { op: "return" };
const i32 = { kind: "i32" } as const;

/**
 * After this many failures in a row a site stops trying, so the original call costs what it did. Where the receiver is a
 * module variable that holds a record, a read tries both fills and counts twice. A fill that succeeds is worth its price
 * also where the shapes alternate: it answers the read, and the record stays compact.
 */
const FAILURES = 32;

const SITE = { shape: 0, slot: 1, proto: 2, cell: 3, owner: 4, failures: 5 } as const;
/** The next prototype and the insertion count of the i-th prototype that lacks the key. */
const nextField = (i: number) => 6 + 2 * i;
const countField = (i: number) => 7 + 2 * i;

export interface SiteTypes {
  readonly site: number;
  readonly fill: number;
  readonly chain: number;
  readonly slot: number;
}

export function siteType(d: RecordLayout): StructTypeDef {
  const mutable = true;
  return {
    kind: "struct",
    name: "$PropertySite",
    role: "cache",
    final: true,
    superTypeIdx: -1,
    fields: [
      { name: "shape", type: nullable(d.shape), mutable },
      { name: "slot", type: i32, mutable },
      { name: "proto", type: nullable(d.object), mutable },
      { name: "cell", type: nullable(d.propEntry), mutable },
      { name: "owner", type: { kind: "eqref" }, mutable },
      { name: "failures", type: i32, mutable },
      ...passed.flatMap((i) => [
        { name: "next" + i, type: nullable(d.object), mutable },
        { name: "count" + i, type: i32, mutable },
      ]),
    ],
  };
}

export function emptySite(site: number): NeutralInstr[] {
  const none = nil(NO_OBJECT);
  return [none, n(0), none, none, none, n(0), ...passed.flatMap(() => [none, n(0)]), { op: "record.new", type: site }];
}

const unknown: NeutralInstr[] = [n(0), ret];
const eq = { op: "object.as", type: COMPARABLE_OBJECT } as const;
/** Count a failure in advance. `filled` takes it back. Before the realm is there nothing counts. */
const attempt = (d: RecordLayout, t: SiteTypes, site: number): NeutralInstr[] => [
  { op: "global.get", index: d.state },
  n(BUILTIN_REALM_INITIALIZED),
  { op: "i32.ne" },
  ifEmpty(unknown),
  get(site),
  field(t.site, SITE.failures),
  n(FAILURES),
  { op: "i32.ge_u" },
  ifEmpty(unknown),
  get(site),
  get(site),
  field(t.site, SITE.failures),
  n(1),
  { op: "i32.add" },
  store(t.site, SITE.failures),
];
const filled = (t: SiteTypes, site: number): NeutralInstr[] => [
  get(site),
  n(0),
  store(t.site, SITE.failures),
  n(1),
  ret,
];

// Both functions that fill a site answer whether they did. The site then answers the read: the original call would turn a
// compact record into an ordinary object to look for an inherited property.

/** Remember the own data cell of `key` (parameter 1) in the object of a module variable (parameter 0). */
export function fillOwnerSite(d: RecordLayout, t: SiteTypes, typeIdx: number): WasmFunction<NeutralInstr> {
  const [receiver, key, site] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    table: { name: "table", type: { kind: "anyref" } },
    holder: { name: "holder", type: nullable(d.object) },
    cell: { name: "cell", type: nullable(d.propEntry) },
  });
  const closure = d.records!.closure;
  return {
    name: "__fill_owner_site",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...attempt(d, t, site),
      get(site),
      { op: "object.null", type: COMPARABLE_OBJECT },
      store(t.site, SITE.owner),
      get(receiver),
      set(at.table),
      ...(closure
        ? [
            get(receiver),
            { op: "object.is", type: closure.root } as const,
            ifEmpty([
              get(receiver),
              { op: "call", funcIdx: closure.match },
              n(closure.source),
              { op: "i32.ne" },
              ifEmpty(unknown),
              get(receiver),
              { op: "object.as", type: closure.root },
              field(closure.root, CLOSURE_BAG_FIELD_IDX),
              set(at.table),
            ]),
          ]
        : []),
      get(at.table),
      { op: "object.is", type: d.object },
      { op: "i32.eqz" },
      ifEmpty(unknown),
      get(at.table),
      { op: "object.as", type: d.object },
      // A compact record has no table, and `fillSite` remembers its shape.
      tee(at.holder),
      field(d.object, O.props),
      { op: "object.is_null" },
      ifEmpty(unknown),
      get(at.holder),
      { op: "object.non_null" },
      get(key),
      { op: "call", funcIdx: d.findOwn },
      tee(at.cell),
      { op: "object.is_null" },
      ifEmpty(unknown),
      ...maskOwnDataEntryFlags(d.propEntry, at.cell),
      ifEmpty(unknown),
      get(site),
      get(at.cell),
      store(t.site, SITE.cell),
      get(site),
      nil(d.shape),
      store(t.site, SITE.shape),
      get(site),
      get(receiver),
      eq,
      store(t.site, SITE.owner),
      ...filled(t, site),
    ],
  };
}

/**
 * Remember where `key` (parameter 1) is for the receiver (parameter 0). It runs no JavaScript. A prototype that is itself
 * a compact record becomes an ordinary object, since `findOwn` reads its table.
 */
export function fillSite(d: RecordLayout, t: SiteTypes, typeIdx: number): WasmFunction<NeutralInstr> {
  const [receiver, key, site] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    owner: { name: "owner", type: nullable(d.record) },
    shape: { name: "shape", type: nullable(d.shape) },
    holder: { name: "holder", type: nullable(d.object) },
    cell: { name: "cell", type: nullable(d.propEntry) },
  });
  const own = (i: number): NeutralInstr[] => [get(at.shape), shapeKey(d, i)];
  const hash = field(d.hashedString, HASHED_STRING_HASH_FIELD);
  const remember: NeutralInstr[] = [
    get(site),
    { op: "object.null", type: COMPARABLE_OBJECT },
    store(t.site, SITE.owner),
    get(site),
    get(at.shape),
    store(t.site, SITE.shape),
    ...filled(t, site),
  ];
  // The realm resolves the properties of its own objects on demand. Only plain prototypes have a complete table.
  const ordinary: NeutralInstr[] = [
    get(at.holder),
    { op: "object.is_null" },
    ifEmpty(unknown),
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, at.holder, ifEmpty(unknown)),
  ];
  const find: NeutralInstr[] = [
    ...ordinary,
    get(at.holder),
    { op: "object.non_null" },
    get(key),
    { op: "call", funcIdx: d.findOwn },
    tee(at.cell),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    ifEmpty([
      ...maskOwnDataEntryFlags(d.propEntry, at.cell),
      ifEmpty(unknown),
      get(site),
      get(at.cell),
      store(t.site, SITE.cell),
      ...remember,
    ]),
  ];
  return {
    name: "__fill_property_site",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...attempt(d, t, site),
      get(site),
      nil(d.shape),
      store(t.site, SITE.shape),
      get(receiver),
      { op: "object.is", type: d.record },
      { op: "i32.eqz" },
      ifEmpty(unknown),
      get(receiver),
      { op: "object.as", type: d.record },
      tee(at.owner),
      field(d.record, d.offset),
      tee(at.shape),
      // Its shape says nothing about the keys of a record that became an ordinary object.
      { op: "global.get", index: d.leftShape },
      { op: "object.same" },
      ifEmpty(unknown),
      ...recordSlots.flatMap((i): NeutralInstr[] => [
        ...own(i),
        get(key),
        { op: "object.same" },
        ifEmpty([
          get(site),
          n(i),
          store(t.site, SITE.slot),
          get(site),
          nil(d.propEntry),
          store(t.site, SITE.cell),
          ...remember,
        ]),
      ]),
      // Two strings of one spelling are different references. Their equal hash rules out an absent key.
      get(key),
      hash,
      { op: "i32.eqz" },
      ifEmpty(unknown),
      ...recordSlots.flatMap((i): NeutralInstr[] => [
        ...own(i),
        { op: "object.is_null" },
        { op: "i32.eqz" },
        ifEmpty([...own(i), hash, get(key), hash, { op: "i32.eq" }, ifEmpty(unknown)]),
      ]),
      get(at.owner),
      field(d.object, O.proto),
      set(at.holder),
      get(site),
      get(at.holder),
      store(t.site, SITE.proto),
      ...passed.flatMap((i): NeutralInstr[] => [get(site), nil(d.object), store(t.site, nextField(i))]),
      ...find,
      ...passed.flatMap((i): NeutralInstr[] => [
        get(site),
        get(at.holder),
        field(d.object, O.nextSeq),
        store(t.site, countField(i)),
        get(site),
        get(at.holder),
        field(d.object, O.proto),
        tee(at.holder),
        store(t.site, nextField(i)),
        ...find,
      ]),
      n(0),
    ],
  };
}

/** Whether every prototype between the first one and the holder is as it was when the site was filled. */
export function sameChain(d: RecordLayout, t: SiteTypes, typeIdx: number): WasmFunction<NeutralInstr> {
  const [site, cursor] = [0, 1];
  return {
    name: "__same_prototype_chain",
    typeIdx,
    exported: false,
    locals: [{ name: "cursor", type: nullable(d.object) }],
    body: [
      get(site),
      field(t.site, SITE.proto),
      set(cursor),
      ...passed.flatMap((i): NeutralInstr[] => [
        get(site),
        field(t.site, nextField(i)),
        { op: "object.is_null" },
        ifEmpty([n(1), ret]),
        get(cursor),
        field(d.object, O.nextSeq),
        get(site),
        field(t.site, countField(i)),
        { op: "i32.ne" },
        ifEmpty([n(0), ret]),
        get(cursor),
        field(d.object, O.proto),
        tee(cursor),
        get(site),
        field(t.site, nextField(i)),
        { op: "object.same" },
        { op: "i32.eqz" },
        ifEmpty([n(0), ret]),
      ]),
      n(1),
    ],
  };
}

/** The value in the slot that parameter 1 numbers. */
export function slotValue(d: RecordLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const last = recordSlots.length - 1;
  return {
    name: "__record_slot",
    typeIdx,
    exported: false,
    locals: [],
    body: [
      ...recordSlots
        .slice(0, last)
        .flatMap((i): NeutralInstr[] => [get(1), n(i), { op: "i32.eq" }, ifEmpty([...loadValue(d, 0, i), ret])]),
      ...loadValue(d, 0, last),
    ],
  };
}

/** The locals of the sites of one function, from the index `first`. */
export const siteLocals = (d: RecordLayout, t: SiteTypes, first: number) =>
  localSlotTable(first, {
    owner: { name: "siteOwner", type: nullable(d.record) },
    shape: { name: "siteShape", type: nullable(d.shape) },
    site: { name: "site", type: nullable(t.site) },
    cell: { name: "siteCell", type: nullable(d.propEntry) },
    value: { name: "siteValue", type: { kind: "anyref" } },
  });
export type SiteLocals = ReturnType<typeof siteLocals>["at"];

/** The value of a cell, or `br 0`. Only a null value can belong to a deleted property or an accessor, or be `null`. */
function liveValue(d: RecordLayout, at: SiteLocals): NeutralInstr[] {
  return [
    get(at.cell),
    field(d.propEntry, PROP_ENTRY_FIELD.value),
    tee(at.value),
    { op: "object.is_null" },
    ifEmpty([...maskOwnDataEntryFlags(d.propEntry, at.cell), { op: "br_if", depth: 1 }]),
    get(at.value),
  ];
}

/** As `readSite`, for the object that `fillOwnerSite` remembers, but through `br 0`. Needs neither local set. */
function readOwnerSite(
  d: RecordLayout,
  t: SiteTypes,
  site: NeutralInstr,
  base: NeutralInstr,
  at: SiteLocals,
): NeutralInstr[] {
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  return [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        base,
        { op: "object.is", type: COMPARABLE_OBJECT },
        { op: "i32.eqz" },
        miss,
        site,
        tee(at.site),
        field(t.site, SITE.owner),
        base,
        eq,
        { op: "object.same" },
        { op: "i32.eqz" },
        miss,
        get(at.site),
        field(t.site, SITE.cell),
        set(at.cell),
        ...liveValue(d, at),
        { op: "br", depth: 1 },
      ],
    },
  ];
}

/** Leave the value of the read through `br 2`, or fall through with no value. `at.owner` and `at.shape` are set. */
function readSite(d: RecordLayout, t: SiteTypes, site: NeutralInstr, at: SiteLocals): NeutralInstr[] {
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  return [
    site,
    tee(at.site),
    field(t.site, SITE.shape),
    get(at.shape),
    { op: "object.same" },
    { op: "i32.eqz" },
    miss,
    get(at.site),
    field(t.site, SITE.cell),
    tee(at.cell),
    { op: "object.is_null" },
    ifEmpty([
      get(at.owner),
      get(at.site),
      field(t.site, SITE.slot),
      { op: "call", funcIdx: t.slot },
      { op: "br", depth: 3 },
    ]),
    get(at.owner),
    field(d.object, O.proto),
    get(at.site),
    field(t.site, SITE.proto),
    { op: "object.same" },
    { op: "i32.eqz" },
    miss,
    get(at.site),
    field(t.site, nextField(0)),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    ifEmpty([get(at.site), { op: "call", funcIdx: t.chain }, { op: "i32.eqz" }, { op: "br_if", depth: 1 }]),
    ...liveValue(d, at),
    { op: "br", depth: 2 },
  ];
}

/**
 * Run `body` if the receiver is a compact record, with `at.owner` and `at.shape` set. V8 drops the check of a cast in the
 * arm that its test guards, but not behind a branch on the negated test.
 */
export function whenRecord(d: RecordLayout, base: NeutralInstr, at: SiteLocals, body: NeutralInstr[]): NeutralInstr[] {
  return [
    base,
    { op: "object.is", type: d.record },
    ifEmpty([
      base,
      { op: "object.as", type: d.record },
      tee(at.owner),
      field(d.record, d.offset),
      set(at.shape),
      ...body,
    ]),
  ];
}

export interface NamedRead {
  /** What pushes the receiver, the key and the site again. */
  readonly base: NeutralInstr;
  readonly key: NeutralInstr;
  readonly site: NeutralInstr;
  readonly at: SiteLocals;
}

/** Fill the site with `filler`. If it did, leave the read `depth` levels out with the value that `found` gives. */
const fillThen = (d: RecordLayout, filler: number, read: NamedRead, found: NeutralInstr[], depth: number) => [
  read.base,
  read.key,
  { op: "object.as", type: d.hashedString } as const,
  read.site,
  { op: "call", funcIdx: filler } as const,
  ifEmpty([...found, { op: "br", depth }]),
];

/**
 * A read of a compact record through its site. `predicted` tests the record before the site is asked, and leaves with the
 * value through `br 2`. `otherwise` answers for every other receiver.
 */
export function recordRead(
  d: RecordLayout,
  t: SiteTypes,
  read: NamedRead,
  predicted: readonly NeutralInstr[],
  otherwise: readonly NeutralInstr[],
): NeutralInstr {
  const { base, site, at } = read;
  const found: NeutralInstr[] = [
    site,
    field(t.site, SITE.cell),
    tee(at.cell),
    { op: "object.is_null" },
    ifEmpty([
      get(at.owner),
      site,
      field(t.site, SITE.slot),
      { op: "call", funcIdx: t.slot },
      // if, if, the arm of a record, the read
      { op: "br", depth: 3 },
    ]),
    get(at.cell),
    field(d.propEntry, PROP_ENTRY_FIELD.value),
  ];
  return {
    op: "block",
    blockType: { kind: "val", type: { kind: "anyref" } },
    body: [
      ...whenRecord(d, base, at, [
        ...predicted,
        { op: "block", blockType: { kind: "empty" }, body: readSite(d, t, site, at) },
        ...fillThen(d, t.fill, read, found, 2),
      ]),
      ...otherwise,
    ],
  };
}

/** A read of the object of a module variable. `missed` answers when the site knows another object or none. */
export function ownerRead(
  d: RecordLayout,
  t: SiteTypes,
  { base, site, at }: NamedRead,
  missed: readonly NeutralInstr[],
): NeutralInstr {
  return {
    op: "block",
    blockType: { kind: "val", type: { kind: "anyref" } },
    body: [...readOwnerSite(d, t, site, base, at), ...missed],
  };
}

/**
 * What the reads of module variables share. The last parameter is the site, the others are the operands of the original
 * read `funcIdx`.
 */
export function missedOwnerRead(
  d: RecordLayout,
  t: SiteTypes,
  funcIdx: number,
  fillOwner: number,
  typeIdx: number,
): WasmFunction<NeutralInstr> {
  const { at, locals } = siteLocals(d, t, 4);
  const read: NamedRead = { base: get(0), key: get(1), site: get(3), at };
  const found = [read.site, field(t.site, SITE.cell), field(d.propEntry, PROP_ENTRY_FIELD.value)];
  const original: NeutralInstr[] = [get(0), get(1), get(2), { op: "call", funcIdx }];
  return {
    name: "__missed_owner_read",
    typeIdx,
    exported: false,
    locals,
    body: [recordRead(d, t, read, [], [...fillThen(d, fillOwner, read, found, 1), ...original])],
  };
}
