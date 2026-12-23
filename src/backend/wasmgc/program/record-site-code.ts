// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The code in place at a site that meets compact records: a named read or write with the slots that the constructors of
 * the module predict for its key, the memory of the site (`record-site-cache.ts`), and the original call.
 */
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { field, loadValue, shapeKey, storeValue, type RecordLayout } from "./compact-record-storage.js";
import { nextField, SITE, type SiteTypes } from "./record-site-cache.js";

export type LocalRead = Extract<NeutralInstr, { op: "local.get" }>;
export type GlobalRead = Extract<NeutralInstr, { op: "global.get" }>;

export interface SiteLocals {
  readonly owner: number;
  readonly shape: number;
  readonly site: number;
  readonly cell: number;
  readonly value: number;
}

/** A read or write of the literal key `key` of the object in the local that `base` reads. */
export interface NamedAccess {
  readonly base: LocalRead;
  readonly key: GlobalRead;
  /** Where the constructors of the module put the key, the most frequent slot first. */
  readonly slots: readonly number[];
  readonly original: NeutralInstr[];
  readonly at: SiteLocals;
}

const empty = { kind: "empty" } as const;

/** Set `at.owner` and `at.shape`, or leave the block `other` levels up if the receiver is no compact record. */
function shapeOf(d: RecordLayout, { base, at }: NamedAccess, other: number): NeutralInstr[] {
  return [
    base,
    { op: "object.is", type: d.record },
    { op: "i32.eqz" },
    { op: "br_if", depth: other },
    base,
    { op: "object.as", type: d.record },
    tee(at.owner),
    field(d.record, d.offset),
    set(at.shape),
  ];
}

const literal = (d: RecordLayout, key: GlobalRead): NeutralInstr[] => [key, { op: "object.as", type: d.hashedString }];

/** For each predicted slot: if the shape has the key there, run `then`. */
function atPredictedSlots(
  d: RecordLayout,
  { key, slots, at }: NamedAccess,
  then: (slot: number) => NeutralInstr[],
): NeutralInstr[] {
  return slots.flatMap((slot): NeutralInstr[] => [
    get(at.shape),
    shapeKey(d, slot),
    ...literal(d, key),
    { op: "object.same" },
    ifEmpty(then(slot)),
  ]);
}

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

/** As `readSite`, for the object that `fillOwnerSite` remembers. Needs neither local set, and falls through on a miss. */
function readOwnerSite(d: RecordLayout, t: SiteTypes, site: number, receiver: number, at: SiteLocals): NeutralInstr[] {
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  return [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        get(receiver),
        { op: "object.is", type: COMPARABLE_OBJECT },
        { op: "i32.eqz" },
        miss,
        { op: "global.get", index: site },
        tee(at.site),
        field(t.site, SITE.owner),
        get(receiver),
        { op: "object.as", type: COMPARABLE_OBJECT },
        { op: "object.same" },
        { op: "i32.eqz" },
        miss,
        get(at.site),
        field(t.site, SITE.cell),
        set(at.cell),
        ...liveValue(d, at),
        // block, HIT, RECORD, READ
        { op: "br", depth: 3 },
      ],
    },
  ];
}

/** Leave the read with its value, or leave `HIT` with none. `at.owner` and `at.shape` are set. */
function readSite(d: RecordLayout, t: SiteTypes, site: number, at: SiteLocals): NeutralInstr[] {
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  return [
    { op: "global.get", index: site },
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
      // if, HIT, RECORD, READ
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
    // HIT, RECORD, READ
    { op: "br", depth: 2 },
  ];
}

/**
 * A named read. Its three blocks, from the outside: READ leaves the value, RECORD ends where the receiver is no record,
 * HIT ends where the site must be filled. The comments at the branches name the levels that each one leaves.
 */
export function namedRead(
  d: RecordLayout,
  t: SiteTypes,
  access: NamedAccess,
  site: number,
  owned: boolean,
): NeutralInstr {
  const { base, key, original, at } = access;
  const fill = (funcIdx: number, read: number): NeutralInstr[] => [
    base,
    ...literal(d, key),
    { op: "global.get", index: site },
    { op: "call", funcIdx },
    ifEmpty([base, { op: "global.get", index: site }, { op: "call", funcIdx: t.value }, { op: "br", depth: read }]),
  ];
  const hit: NeutralInstr[] = [
    ...(owned ? readOwnerSite(d, t, site, base.index, at) : []),
    // HIT, RECORD
    ...shapeOf(d, access, 1),
    // if, HIT, RECORD, READ
    ...atPredictedSlots(d, access, (slot) => [...loadValue(d, at.owner, slot), { op: "br", depth: 3 }]),
    ...readSite(d, t, site, at),
  ];
  return {
    op: "block",
    blockType: { kind: "val", type: { kind: "anyref" } },
    body: [
      // if, RECORD, READ
      { op: "block", blockType: empty, body: [{ op: "block", blockType: empty, body: hit }, ...fill(t.fill, 2)] },
      // if, READ
      ...(owned ? fill(t.fillOwner, 1) : []),
      ...original,
    ],
  };
}

/** A named write. A key of the shape is a writable data property: any other attribute ends the compact record. */
export function namedWrite(d: RecordLayout, access: NamedAccess, value: number): NeutralInstr {
  const stored = atPredictedSlots(d, access, (slot) => [
    ...storeValue(d, access.at.owner, slot, value, "replace"),
    n(1),
    // if, the block of a record, the write
    { op: "br", depth: 2 },
  ]);
  return {
    op: "block",
    blockType: { kind: "val", type: { kind: "i32" } },
    body: [{ op: "block", blockType: empty, body: [...shapeOf(d, access, 0), ...stored] }, ...access.original],
  };
}
