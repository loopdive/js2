// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496) A place of the code that reads or sets a literal key remembers where it found the key. A program has thousands
// of places and runs few of them, so a place is made when it is first reached.
import {
  globalGet,
  globalSet,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { newPlace, PLACE, SHAPE, type WideLayout } from "./wide-record-layout.js";

const miss = { op: "br_if", depth: 0 } as const;
const eqz = { op: "i32.eqz" } as const;
const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;

/** The local with the place, the global with the array of all of them, and the one with how often one remembered an object. */
export interface Places {
  readonly place: number;
  readonly all: number;
  readonly remembered: number;
}

export type MemoryGlobals = Pick<Places, "all" | "remembered">;

/** The global with the array. */
export const WIDE_PLACES = "widePlaces";

/**
 * A place that remembers a prototype or another object keeps it alive, and all it leads to. So all places start again
 * after so many memories and one more for each: the ones that still run find their objects at the next access.
 */
const MEMORIES = 4096;
export const countMemory = (d: WideLayout, { all, remembered }: MemoryGlobals): NeutralInstr[] => [
  globalGet(remembered),
  n(1),
  { op: "i32.add" },
  globalSet(remembered),
  globalGet(remembered),
  n(MEMORIES),
  { op: "i32.sub" },
  globalGet(all),
  { op: "sequence.length" },
  { op: "i32.gt_s" },
  ifEmpty<NeutralInstr>([
    n(0),
    globalSet(remembered),
    globalGet(all),
    n(0),
    { op: "object.null", type: d.place },
    globalGet(all),
    { op: "sequence.length" },
    { op: "sequence.fill", type: d.places },
  ]),
];

/** The place with the number in the local `site` goes to the local. */
export const loadPlace = (d: WideLayout, { place, all }: Places, site: number): NeutralInstr[] => [
  globalGet(all),
  get(site),
  { op: "sequence.get", type: d.places },
  tee(place),
  isNull,
  ifEmpty<NeutralInstr>([
    globalGet(all),
    get(site),
    ...newPlace(d),
    tee(place),
    { op: "sequence.set", type: d.places },
  ]),
];

export const fromPlace = (
  d: WideLayout,
  { place }: Pick<Places, "place">,
  field: keyof typeof PLACE,
): NeutralInstr[] => [get(place), recordGet(d.place, PLACE[field])];
export const toPlace = (
  d: WideLayout,
  { place }: Pick<Places, "place">,
  field: keyof typeof PLACE,
  value: readonly NeutralInstr[],
): NeutralInstr[] => [get(place), ...value, recordSet(d.place, PLACE[field])];

/** Leaves the block unless the slot in the local `slot` belongs to the key in the local `key`. */
export const guardSlot = (
  d: WideLayout,
  at: { readonly keys: number; readonly slot: number; readonly key: number },
): NeutralInstr[] => [
  get(at.slot),
  get(at.keys),
  { op: "sequence.length" },
  { op: "i32.ge_u" },
  miss,
  get(at.keys),
  get(at.slot),
  { op: "sequence.get", type: d.keys },
  get(at.key),
  same,
  eqz,
  miss,
];

/** The slot in the local `slot` becomes the last one. */
export const rememberSlot = (d: WideLayout, at: Pick<Places, "place">, slot: number): NeutralInstr[] => [
  ...toPlace(d, at, "before", fromPlace(d, at, "last")),
  ...toPlace(d, at, "last", [get(slot)]),
];

/** The locals with the prototype of a record and the one above it. */
interface Chain {
  readonly owner: number;
  readonly shape: number;
  readonly proto: number;
  readonly top: number;
}

/** Leaves the block unless the record in `owner` has the prototype of its shape, and at most one above it. */
export const guardChain = (d: WideLayout, at: Chain): NeutralInstr[] => [
  get(at.owner),
  recordGet(d.object, O.proto),
  tee(at.proto),
  isNull,
  miss,
  get(at.proto),
  get(at.shape),
  recordGet(d.shape, SHAPE.proto),
  same,
  eqz,
  miss,
  get(at.proto),
  recordGet(d.object, O.proto),
  tee(at.top),
  isNull,
  ifEmpty<NeutralInstr>([], [get(at.top), recordGet(d.object, O.proto), isNull, eqz, { op: "br_if", depth: 1 }]),
];

const keysOf = (d: WideLayout, object: number): NeutralInstr[] => [get(object), recordGet(d.object, O.nextSeq)];
/** The number of keys the upper prototype ever got, 0 without one. */
const keysOfTop = (d: WideLayout, { top }: Pick<Chain, "top">): NeutralInstr[] => [
  get(top),
  isNull,
  {
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then: [{ op: "i32.const", value: 0 }],
    else: keysOf(d, top),
  },
];

/** Leaves the block unless the prototypes are those {@link rememberChain} saw, and neither got a key since. */
export const guardRememberedChain = (d: WideLayout, places: Pick<Places, "place">, at: Chain): NeutralInstr[] => [
  ...guardChain(d, at),
  get(at.top),
  ...fromPlace(d, places, "top"),
  same,
  eqz,
  miss,
  ...keysOf(d, at.proto),
  ...fromPlace(d, places, "protoSeq"),
  { op: "i32.ne" },
  miss,
  ...keysOfTop(d, at),
  ...fromPlace(d, places, "topSeq"),
  { op: "i32.ne" },
  miss,
];
export const rememberChain = (d: WideLayout, places: Places, at: Chain): NeutralInstr[] => [
  ...countMemory(d, places),
  ...toPlace(d, places, "top", [get(at.top)]),
  ...toPlace(d, places, "protoSeq", keysOf(d, at.proto)),
  ...toPlace(d, places, "topSeq", keysOfTop(d, at)),
];

/** Leaves the block unless the local `object` holds a wide record, which goes to `owner`, and its shape to `shape`. */
export const guardShaped = (
  d: WideLayout,
  object: number,
  at: Pick<Chain, "owner" | "shape"> & { readonly keys: number },
): NeutralInstr[] => [
  get(object),
  objectIs(d.record),
  eqz,
  miss,
  get(object),
  objectAs(d.record),
  tee(at.owner),
  recordGet(d.record, d.shapeField),
  tee(at.shape),
  isNull,
  miss,
  get(at.shape),
  recordGet(d.shape, SHAPE.keys),
  set(at.keys),
];
