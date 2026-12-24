// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LocalDef } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { flattenStringParam } from "./string-flatten-bodies.js";

/** Coordinates only; a backend owner must authenticate their actual providers. */
export interface StringExoticIndexBindings {
  readonly anyStrTypeIdx: number;
  readonly nativeStrTypeIdx: number;
  readonly nativeStrDataTypeIdx: number;
  readonly flattenIdx: number;
}
interface StringIndexValueBindings extends StringExoticIndexBindings {
  readonly indexIdx: number;
}
export interface StringVirtualDescriptorBindings extends StringIndexValueBindings {
  readonly objectTypeIdx: number;
  readonly stringObjectTypeIdx: number;
  /** (#8480) The index of the String carrier's first private slot, [[StringData]]. */
  readonly firstSlot: number;
  readonly propEntryTypeIdx: number;
}
export interface StringOwnDescriptorBindings {
  readonly propEntryTypeIdx: number;
  readonly ordinaryFindIdx: number;
  readonly virtualOwnIdx: number;
}
function capture<T extends object>(input: T, keys: readonly (keyof T)[]): T {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("String exotic: data bindings required");
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(descriptors).some((key) => !keys.includes(key as keyof T)))
    throw Error("String exotic: unknown binding");
  return Object.fromEntries(
    keys.map((key) => {
      const field = Object.hasOwn(descriptors, key) ? descriptors[key] : undefined;
      const value = field && Object.hasOwn(field, "value") ? field.value : undefined;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffffff)
        throw Error("String exotic: missing/non-data/invalid binding " + String(key));
      return [key, value];
    }),
  ) as T;
}
const stringKeys = ["anyStrTypeIdx", "nativeStrTypeIdx", "nativeStrDataTypeIdx", "flattenIdx"] as const;
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const integer = (value: number): PlainInstr => ({ op: "i32.const", value });
const noIndex = (): NeutralInstr[] => [{ op: "i64.const", value: -1n }, { op: "return" }];

/**
 * (canonical PropertyKey externref) -> unsigned array index as i64, or -1.
 * This is exact for all indices 0..2^32-2. It neither coerces keys nor uses the
 * legacy signed-i32/nine-digit approximation. Bounds on actual StringData are
 * checked separately. Symbols, leading zeroes and non-decimal forms are absent.
 */
export function buildStringExoticIndexDefinition(input: StringExoticIndexBindings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const d = capture(input, stringKeys);
  return {
    locals: [
      { name: "flat", type: { kind: "ref", typeIdx: d.nativeStrTypeIdx } },
      ...["length", "offset", "cursor", "digit"].map((name): LocalDef => ({ name, type: { kind: "i32" } })),
      { name: "index", type: { kind: "i64" } },
    ],
    body: [
      get(0),
      { op: "value.to_object" },
      { op: "object.is", type: d.anyStrTypeIdx },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: noIndex() },
      ...flattenStringParam(d.anyStrTypeIdx, d.flattenIdx),
      set(1),
      get(1),
      { op: "record.get", type: d.nativeStrTypeIdx, field: 0 },
      set(2),
      get(2),
      { op: "i32.eqz" },
      get(2),
      integer(10),
      { op: "i32.gt_u" },
      { op: "i32.or" },
      { op: "if", blockType: { kind: "empty" }, then: noIndex() },
      get(1),
      { op: "record.get", type: d.nativeStrTypeIdx, field: 1 },
      set(3),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(1),
          { op: "record.get", type: d.nativeStrTypeIdx, field: 2 },
          get(3),
          get(4),
          { op: "i32.add" },
          { op: "sequence.get_unsigned", type: d.nativeStrDataTypeIdx },
          integer(48),
          { op: "i32.sub" },
          { op: "local.tee", index: 5 },
          integer(9),
          { op: "i32.gt_u" },
          { op: "if", blockType: { kind: "empty" }, then: noIndex() },
          // Reject "00" and "01", but retain the single canonical key "0".
          get(4),
          { op: "i32.eqz" },
          get(5),
          { op: "i32.eqz" },
          { op: "i32.and" },
          get(2),
          integer(1),
          { op: "i32.gt_u" },
          { op: "i32.and" },
          { op: "if", blockType: { kind: "empty" }, then: noIndex() },
          get(6),
          { op: "i64.const", value: 10n },
          { op: "i64.mul" },
          get(5),
          { op: "i64.extend_i32_u" },
          { op: "i64.add" },
          set(6),
          get(4),
          integer(1),
          { op: "i32.add" },
          { op: "local.tee", index: 4 },
          get(2),
          { op: "i32.lt_u" },
          { op: "br_if", depth: 0 },
        ],
      },
      get(6),
      { op: "i64.const", value: 4294967294n },
      { op: "i64.gt_u" },
      { op: "if", blockType: { kind: "empty" }, then: noIndex() },
      get(6),
    ],
  };
}

function stringIndexLocals(d: StringIndexValueBindings): LocalDef[] {
  return [
    { name: "payload", type: { kind: "ref", typeIdx: d.anyStrTypeIdx } },
    { name: "index", type: { kind: "i64" } },
    { name: "flat", type: { kind: "ref", typeIdx: d.nativeStrTypeIdx } },
  ];
}

/** Both readers put StringData in local 2 and receive the canonical key in parameter 1. */
function prepareIndexView(d: StringIndexValueBindings, absent: () => NeutralInstr[]): NeutralInstr[] {
  return [
    get(1),
    { op: "call", funcIdx: d.indexIdx },
    { op: "local.tee", index: 3 },
    get(2),
    { op: "record.get", type: d.anyStrTypeIdx, field: 0 },
    { op: "i64.extend_i32_u" },
    { op: "i64.ge_u" }, // The missing-key sentinel of -1 is also out of bounds.
    { op: "if", blockType: { kind: "empty" }, then: absent() },
    get(2),
    { op: "call", funcIdx: d.flattenIdx },
    set(4),
  ];
}

function indexView(d: StringIndexValueBindings): NeutralInstr[] {
  return [
    integer(1),
    get(4),
    { op: "record.get", type: d.nativeStrTypeIdx, field: 1 },
    get(3),
    { op: "i32.wrap_i64" },
    { op: "i32.add" },
    get(4),
    { op: "record.get", type: d.nativeStrTypeIdx, field: 2 },
    { op: "record.new", type: d.nativeStrTypeIdx },
  ];
}

/** A primitive's own indexed code unit, or undefined when prototype lookup must continue. */
export function buildStringPrimitiveIndexDefinition(
  input: StringIndexValueBindings,
  undefinedValue: NeutralInstr[],
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const d = capture(input, [...stringKeys, "indexIdx"]);
  return {
    locals: stringIndexLocals(d),
    body: [
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: d.anyStrTypeIdx },
      set(2),
      ...prepareIndexView(d, () => [...undefinedValue, { op: "return" }]),
      ...indexView(d),
      { op: "value.from_object" },
    ],
  };
}

/**
 * (ordinary Object, canonical PropertyKey) -> nullable virtual PropEntry.
 * Only the genuine String subtype has [[StringData]]. A present entry contains
 * exactly one UTF16 code unit, including an isolated surrogate; its stored
 * flags are enumerable only. No property table is modified by this lookup.
 */
export function buildStringVirtualOwnDescriptorDefinition(input: StringVirtualDescriptorBindings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const d = capture(input, [
    ...stringKeys,
    "objectTypeIdx",
    "stringObjectTypeIdx",
    "firstSlot",
    "propEntryTypeIdx",
    "indexIdx",
  ]);
  const absent = (): NeutralInstr[] => [{ op: "object.null", type: d.propEntryTypeIdx }, { op: "return" }];
  return {
    locals: stringIndexLocals(d),
    body: [
      get(0),
      { op: "object.is", type: d.stringObjectTypeIdx },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: absent() },
      get(0),
      { op: "object.as", type: d.stringObjectTypeIdx },
      { op: "record.get", type: d.stringObjectTypeIdx, field: d.firstSlot },
      set(2),
      ...prepareIndexView(d, absent),
      get(1),
      { op: "value.to_object" }, // descriptor key
      { op: "object.as", type: COMPARABLE_OBJECT },
      ...indexView(d),
      integer(2),
      integer(0), // flags: enumerable; virtual entries have no creation sequence
      { op: "object.null" },
      { op: "object.null" },
      { op: "record.new", type: d.propEntryTypeIdx },
    ],
  };
}

/** Shared own-descriptor lookup, suitable at every cursor of prototype traversal. */
export function buildStringExoticOwnDescriptorDefinition(input: StringOwnDescriptorBindings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const d = capture(input, ["propEntryTypeIdx", "ordinaryFindIdx", "virtualOwnIdx"]);
  return {
    locals: [{ name: "ordinary", type: { kind: "ref_null", typeIdx: d.propEntryTypeIdx } }],
    body: [
      get(0),
      get(1),
      { op: "call", funcIdx: d.ordinaryFindIdx },
      { op: "local.tee", index: 2 },
      { op: "object.is_null" },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: [get(2), { op: "return" }] },
      get(0),
      get(1),
      { op: "call", funcIdx: d.virtualOwnIdx },
    ],
  };
}
