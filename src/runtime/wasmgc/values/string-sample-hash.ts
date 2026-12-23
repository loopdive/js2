// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8482) The hash of a string key of a keyed collection, in a bounded number of steps, since a look-up must cost no
 * more than the scan it replaces: that compared a key by its reference or its length mostly, and a `slice` has no slot
 * a hash could be kept in. Up to 64 code units are all read. Of a longer string the 32 at either end are, and from there
 * inwards ever fewer. Keys that differ only in between have one hash; a collection that meets many of those reads its
 * keys whole from then on (`collection-index-bodies.ts`).
 *
 * Longer than {@link LONGEST_READ} only the length counts: to read a rope is to flatten it, and a text that grows by a
 * piece at a time and is looked up at each step would be copied whole each time.
 */
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import {
  i32Const,
  i32Local,
  ifEmpty,
  increment,
  localGet,
  localSet,
  localTee,
  whileLoopInstrs,
} from "./emit-idioms.js";
import { NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_LEN, NATIVE_STR_FIELD_OFF } from "./string-layouts.js";

export interface StringSampleOperands {
  readonly anyStrTypeIdx: number;
  readonly nativeStrTypeIdx: number;
  readonly nativeStrDataTypeIdx: number;
  readonly flatten: FuncHandle;
}

/** The i64 on the stack times 2^64 divided by the golden ratio: every bit counts in all the higher ones. */
const scaleWide: Instr[] = [{ op: "i64.const", value: -0x61c8864680b583ebn }, { op: "i64.mul" }];
/** The i64 on the stack as an i32 that depends on all its bits. */
export const foldWide: Instr[] = [
  ...scaleWide,
  { op: "i64.const", value: 32n },
  { op: "i64.shr_u" },
  { op: "i32.wrap_i64" },
];

const LONGEST_READ = 4096;
/** 2 to this power is the number of code units read without a gap at either end. */
const DENSE_BITS = 5;

export const sampleStringLocals = (d: StringSampleOperands): LocalDef[] => [
  { name: "string", type: { kind: "ref_null", typeIdx: d.anyStrTypeIdx } },
  { name: "flat", type: { kind: "ref_null", typeIdx: d.nativeStrTypeIdx } },
  { name: "data", type: { kind: "ref_null", typeIdx: d.nativeStrDataTypeIdx } },
  i32Local("first"),
  i32Local("last"),
  i32Local("distance"),
  { name: "sample", type: { kind: "i64" } },
];

/**
 * The hash of the string on the stack as an i64 for {@link foldWide}, read without gaps where the local `whole` is not
 * 0; the other locals are from `base` on.
 */
export function sampleString(d: StringSampleOperands, whole: number, base: number): Instr[] {
  const at = (offset: number): number => base + offset;
  const [STRING, FLAT, DATA, FIRST, LAST, DISTANCE, SAMPLE] = [
    at(0),
    at(1),
    at(2),
    at(3),
    at(4),
    at(5),
    at(6),
  ] as const;
  const flatField = (fieldIdx: number): Instr[] => [
    localGet(FLAT),
    { op: "struct.get", typeIdx: d.nativeStrTypeIdx, fieldIdx },
  ];
  const length: Instr[] = [
    localGet(STRING),
    { op: "struct.get", typeIdx: d.anyStrTypeIdx, fieldIdx: NATIVE_STR_FIELD_LEN },
  ];
  const fromLeft: Instr[] = [localGet(FIRST), localGet(DISTANCE), { op: "i32.add" }];
  const fromRight: Instr[] = [localGet(LAST), localGet(DISTANCE), { op: "i32.sub" }];
  const unit = (position: Instr[]): Instr[] => [
    localGet(DATA),
    ...position,
    { op: "array.get_u", typeIdx: d.nativeStrDataTypeIdx },
  ];
  const read: Instr[] = [
    localGet(STRING),
    { op: "ref.as_non_null" },
    { op: "call", funcIdx: d.flatten },
    localSet(FLAT),
    ...flatField(NATIVE_STR_FIELD_DATA),
    localSet(DATA),
    ...flatField(NATIVE_STR_FIELD_OFF),
    localTee(FIRST),
    ...length,
    { op: "i32.add" },
    i32Const(1),
    { op: "i32.sub" },
    localSet(LAST),
    ...whileLoopInstrs<Instr>([
      ...fromLeft,
      ...fromRight,
      { op: "i32.gt_s" },
      { op: "br_if", depth: 1 },
      // Both code units into the low half, which the product spreads over the high one.
      localGet(SAMPLE),
      ...unit(fromLeft),
      ...unit(fromRight),
      i32Const(16),
      { op: "i32.shl" },
      { op: "i32.or" },
      { op: "i64.extend_i32_u" },
      { op: "i64.xor" },
      ...scaleWide,
      localSet(SAMPLE),
      ...increment(DISTANCE),
      localGet(whole),
      { op: "i32.eqz" },
      ifEmpty([
        localGet(DISTANCE),
        localGet(DISTANCE),
        i32Const(DENSE_BITS),
        { op: "i32.shr_u" },
        { op: "i32.add" },
        localSet(DISTANCE),
      ]),
    ]),
  ];
  return [
    localTee(STRING),
    { op: "struct.get", typeIdx: d.anyStrTypeIdx, fieldIdx: NATIVE_STR_FIELD_LEN },
    { op: "i64.extend_i32_u" },
    localSet(SAMPLE),
    ...length,
    i32Const(LONGEST_READ),
    { op: "i32.le_s" },
    ifEmpty(read),
    localGet(SAMPLE),
  ];
}
