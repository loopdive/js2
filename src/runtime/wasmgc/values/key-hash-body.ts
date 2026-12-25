// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8482) The hash of a keyed collection's key: equal for two keys that are SameValue. A string has the
 * hash of `string-sample-hash.ts`, a symbol its id. An object has a number of its own, which it gets the first time
 * it is hashed and keeps in the optional field of `object-layouts.ts`; WasmGC offers no address.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const, i32Local, ifEmpty, localGet, localSet, localTee } from "./emit-idioms.js";
import { foldWide } from "./hash-mixing.js";
import { holderOfObject, type ObjectHolderOperands } from "./object-holder-bodies.js";
import { sampleString, sampleStringLocals, type StringSampleOperands } from "./string-sample-hash.js";

export interface KeyHashOperands extends ObjectHolderOperands, StringSampleOperands {
  readonly symbolTypeIdx: number;
  /** The type every BigInt carrier extends; its one field holds the low 64 bits. */
  readonly bigintTypeIdx: number;
  readonly isNumber: FuncHandle;
  readonly unboxNumber: FuncHandle;
  /** The index of the identity's field of an ordinary object. */
  readonly identityField: number;
  /** The global i32 that counts the objects hashed. */
  readonly identities: number;
}

const [KEY, WHOLE, VALUE, NUMBER, HOLDER, HASH, SAMPLE] = [0, 1, 2, 3, 4, 5, 6] as const;
const RETURN: NeutralInstr = { op: "return" };

/** `HASH ^= HASH >>> shift`. */
const foldRight = (shift: number): NeutralInstr[] => [
  localGet(HASH),
  localGet(HASH),
  i32Const(shift),
  { op: "i32.shr_u" },
  { op: "i32.xor" },
  localSet(HASH),
];
const scale = (factor: number): NeutralInstr[] => [localGet(HASH), i32Const(factor), { op: "i32.mul" }, localSet(HASH)];
/** Returns the i32 on the stack with every bit spread over the low ones, which pick the slot (MurmurHash3's finalizer). */
const returnMixed: NeutralInstr[] = [
  localSet(HASH),
  ...foldRight(16),
  ...scale(0x85ebca6b | 0),
  ...foldRight(13),
  ...scale(0xc2b2ae35 | 0),
  ...foldRight(16),
  localGet(HASH),
  RETURN,
];
/**
 * `(key, whole) -> hash`, `whole` saying whether a string is read without gaps. `undefined`, `null` and the booleans,
 * four keys, share the hash 0, and so does every NaN. An int32 has one hash as a small integer and as a boxed number.
 */
export function buildKeyHashDefinition(d: KeyHashOperands): { locals: LocalDef[]; body: NeutralInstr[] } {
  const isA = (typeIdx: number): NeutralInstr[] => [localGet(VALUE), { op: "object.is", type: typeIdx }];
  const identity: NeutralInstr[] = [
    localGet(HOLDER),
    { op: "record.get", type: d.objectTypeIdx, field: d.identityField },
    { op: "object.is_null" },
    ifEmpty([
      { op: "global.get", index: d.identities },
      i32Const(1),
      { op: "i32.add" },
      { op: "global.set", index: d.identities },
      localGet(HOLDER),
      { op: "global.get", index: d.identities },
      { op: "integer.box" },
      { op: "record.set", type: d.objectTypeIdx, field: d.identityField },
    ]),
    localGet(HOLDER),
    { op: "record.get", type: d.objectTypeIdx, field: d.identityField },
    { op: "object.as", type: SMALL_INTEGER },
    { op: "integer.unbox" },
    RETURN,
  ];
  return {
    locals: [
      { name: "value", type: { kind: "anyref" } },
      { name: "number", type: { kind: "f64" } },
      { name: "holder", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      i32Local("hash"),
      ...sampleStringLocals(d),
    ],
    body: [
      localGet(KEY),
      { op: "value.to_object" },
      localTee(VALUE),
      { op: "object.is", type: SMALL_INTEGER },
      ifEmpty([localGet(VALUE), { op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }, ...returnMixed]),
      ...holderOfObject(d, [localGet(KEY)], VALUE),
      localTee(HOLDER),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty(identity),
      ...isA(d.anyStrTypeIdx),
      ifEmpty([
        localGet(VALUE),
        { op: "object.as", type: d.anyStrTypeIdx },
        ...sampleString(d, WHOLE, SAMPLE),
        ...foldWide,
        ...returnMixed,
      ]),
      ...isA(d.symbolTypeIdx),
      ifEmpty([
        localGet(VALUE),
        { op: "object.as", type: d.symbolTypeIdx },
        { op: "record.get", type: d.symbolTypeIdx, field: 0 },
        ...returnMixed,
      ]),
      localGet(KEY),
      { op: "call", funcIdx: d.isNumber },
      ifEmpty([
        localGet(KEY),
        { op: "call", funcIdx: d.unboxNumber },
        localTee(NUMBER),
        localGet(NUMBER),
        { op: "f64.ne" },
        ifEmpty([i32Const(0), RETURN]),
        localGet(NUMBER),
        { op: "i32.trunc_sat_f64_s" },
        localTee(HASH),
        { op: "f64.convert_i32_s" },
        localGet(NUMBER),
        { op: "f64.eq" },
        ifEmpty([localGet(HASH), ...returnMixed]),
        localGet(NUMBER),
        { op: "i64.reinterpret_f64" },
        ...foldWide,
        ...returnMixed,
      ]),
      ...isA(d.bigintTypeIdx),
      ifEmpty([
        localGet(VALUE),
        { op: "object.as", type: d.bigintTypeIdx },
        { op: "record.get", type: d.bigintTypeIdx, field: 0 },
        ...foldWide,
        ...returnMixed,
      ]),
      i32Const(0),
    ],
  };
}
