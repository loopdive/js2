// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10006) The properties of a plain object that holds only enumerable data properties, in the order they were created
 * in: what a copy onto an object with properties (`plain-own-copy.ts`) and `Object.assign` (`plain-own-assign.ts`)
 * share. Defined in this order on another object, indices, names and Symbols each have the order the specified steps
 * give them. Steps that may stop halfway need the specified order itself, which only names have.
 */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  f64Const,
  i32Const as n,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  whileLoopInstrs,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  eachEntry,
  entryField,
  entryValue,
  type EntryScanLocals,
  objectField,
  type PlainObjectOperands,
  refuseUnlessData,
  SCAN_DEPTH,
  scanSlots,
} from "./plain-own-entries.js";

/** The locals both bodies have: the source with a scan over its entries, the target, and the entries gathered. */
export const ownDataSlots = (d: PlainObjectOperands) => ({
  ...scanSlots(d),
  target: { name: "target", type: nullableRef(d.objectTypeIdx) },
  gathered: { name: "gathered", type: nullableRef(d.mapTypeIdx) },
});
export const TARGET = 1;
type OwnDataLocals = EntryScanLocals & Readonly<Record<"owner" | "gathered", number>>;

/**
 * Puts a `value` per entry of `owner` into `gathered`, of so many places, at `place`. Leaves the block `depth` around
 * it for an entry that is no enumerable data property, or that `refuse` leaves it for.
 */
export function gatherOwnData(
  d: PlainObjectOperands,
  at: OwnDataLocals,
  { length, place, value }: Readonly<Record<"length" | "place" | "value", NeutralInstr[]>>,
  depth: number,
  refuse: (depth: number) => NeutralInstr[] = () => [],
): NeutralInstr[] {
  return [
    ...length,
    { op: "sequence.new_default", type: d.mapTypeIdx },
    set(at.gathered),
    ...eachEntry(d, at, at.owner, [
      ...refuseUnlessData(d, at, SCAN_DEPTH + depth),
      ...refuse(SCAN_DEPTH + depth),
      get(at.gathered),
      ...place,
      ...value,
      { op: "sequence.set", type: d.mapTypeIdx },
    ]),
  ];
}

/**
 * The entries of `owner` in `gathered`, each at the number it was created by; a deleted property leaves a gap. Leaves
 * the block `depth` around it where these are too many, or as {@link gatherOwnData}.
 */
export const gatherInOrder = (
  d: PlainObjectOperands,
  at: OwnDataLocals,
  depth: number,
  refuse?: (depth: number) => NeutralInstr[],
): NeutralInstr[] => [
  ...objectField(d, at.owner, OBJECT_FIELD.nextSeq),
  tee(at.capacity),
  ...objectField(d, at.owner, OBJECT_FIELD.props),
  { op: "sequence.length" },
  n(1),
  { op: "i32.shl" },
  { op: "i32.gt_u" },
  { op: "br_if", depth },
  ...gatherOwnData(
    d,
    at,
    { length: [get(at.capacity)], place: entryField(d, at, PROP_ENTRY_FIELD.seq), value: [get(at.entry)] },
    depth,
    refuse,
  ),
];

/** `body`, {@link IN_ORDER_DEPTH} blocks deep, for each gathered entry, which is in `entry` then. */
export function eachInOrder(d: PlainObjectOperands, at: OwnDataLocals, body: NeutralInstr[]): NeutralInstr[] {
  return [
    n(0),
    set(at.cursor),
    ...whileLoopInstrs<NeutralInstr>([
      get(at.cursor),
      get(at.gathered),
      { op: "sequence.length" },
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      get(at.gathered),
      get(at.cursor),
      { op: "sequence.get", type: d.mapTypeIdx },
      tee(at.entry),
      { op: "object.is_null" },
      ifEmpty<NeutralInstr>([], body),
      ...increment(at.cursor),
    ]),
  ];
}
/** The block of the loop, the loop, and the test for a gap. */
export const IN_ORDER_DEPTH = 3;

/** CreateDataProperty of the entry in `entry` on the target, the second parameter of both bodies. */
export const defineOnTarget = (d: PlainObjectOperands, at: OwnDataLocals): NeutralInstr[] => [
  get(TARGET),
  ...entryValue(d, at, PROP_ENTRY_FIELD.key),
  ...entryValue(d, at, PROP_ENTRY_FIELD.value),
  f64Const(FULL_DATA_DESCRIPTOR),
  { op: "call", funcIdx: d.defineData },
];
