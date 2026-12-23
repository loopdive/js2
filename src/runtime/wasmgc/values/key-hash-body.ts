// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8482) The hash of a keyed collection's key: equal for two keys that are SameValue. A string and a symbol have the
 * hash of the same property key, which a string caches. An object has a number of its own, which it gets the first time
 * it is hashed and keeps in the optional field of `object-layouts.ts`; WasmGC offers no address.
 */
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { holderOfObject, type ObjectHolderOperands } from "./object-holder-bodies.js";
import { I31_HEAP_TYPE } from "./prototype-receiver-bodies.js";

export interface KeyHashOperands extends ObjectHolderOperands {
  readonly anyStringTypeIdx: number;
  readonly symbolTypeIdx: number;
  /** The type every BigInt carrier extends; its one field holds the low 64 bits. */
  readonly bigintTypeIdx: number;
  readonly isNumber: FuncHandle;
  readonly unboxNumber: FuncHandle;
  /** The hash of a property key, a string or a symbol. */
  readonly propertyKeyHash: FuncHandle;
  /** The index of the identity's field of an ordinary object. */
  readonly identityField: number;
  /** The global i32 that counts the objects hashed. */
  readonly identities: number;
}

const [KEY, VALUE, NUMBER, HOLDER, HASH] = [0, 1, 2, 3, 4] as const;
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const where = (then: Instr[]): Instr => ({ op: "if", blockType: { kind: "empty" }, then });
const RETURN: Instr = { op: "return" };

/** `HASH ^= HASH >>> shift`. */
const foldRight = (shift: number): Instr[] => [
  get(HASH),
  get(HASH),
  i32(shift),
  { op: "i32.shr_u" },
  { op: "i32.xor" },
  set(HASH),
];
const scale = (factor: number): Instr[] => [get(HASH), i32(factor), { op: "i32.mul" }, set(HASH)];
/** Returns the i32 on the stack with every bit spread over the low ones, which pick the slot (MurmurHash3's finalizer). */
const returnMixed: Instr[] = [
  set(HASH),
  ...foldRight(16),
  ...scale(0x85ebca6b | 0),
  ...foldRight(13),
  ...scale(0xc2b2ae35 | 0),
  ...foldRight(16),
  get(HASH),
  RETURN,
];
/** The i64 on the stack as an i32 that depends on all its bits: 2^64 divided by the golden ratio, the high half. */
const foldWide: Instr[] = [
  { op: "i64.const", value: -0x61c8864680b583ebn },
  { op: "i64.mul" },
  { op: "i64.const", value: 32n },
  { op: "i64.shr_u" },
  { op: "i32.wrap_i64" },
];

/** `(key) -> hash`. `undefined`, `null` and the booleans, four keys, share the hash 0, and so does every NaN. */
export function buildKeyHashDefinition(d: KeyHashOperands): { locals: LocalDef[]; body: Instr[] } {
  const isA = (typeIdx: number): Instr[] => [get(VALUE), { op: "ref.test", typeIdx }];
  const identity: Instr[] = [
    get(HOLDER),
    { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: d.identityField },
    { op: "ref.is_null" },
    where([
      { op: "global.get", index: d.identities },
      i32(1),
      { op: "i32.add" },
      { op: "global.set", index: d.identities },
      get(HOLDER),
      { op: "global.get", index: d.identities },
      { op: "ref.i31" },
      { op: "struct.set", typeIdx: d.objectTypeIdx, fieldIdx: d.identityField },
    ]),
    get(HOLDER),
    { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: d.identityField },
    { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
    { op: "i31.get_s" },
    RETURN,
  ];
  return {
    locals: [
      { name: "value", type: { kind: "anyref" } },
      { name: "number", type: { kind: "f64" } },
      { name: "holder", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "hash", type: { kind: "i32" } },
    ],
    body: [
      ...holderOfObject(d, [get(KEY)], VALUE),
      { op: "local.tee", index: HOLDER },
      { op: "ref.is_null" },
      { op: "i32.eqz" },
      where(identity),
      ...isA(d.anyStringTypeIdx),
      ...isA(d.symbolTypeIdx),
      { op: "i32.or" },
      where([get(KEY), { op: "call", funcIdx: d.propertyKeyHash }, ...returnMixed]),
      get(KEY),
      { op: "call", funcIdx: d.isNumber },
      where([
        get(KEY),
        { op: "call", funcIdx: d.unboxNumber },
        { op: "local.tee", index: NUMBER },
        get(NUMBER),
        { op: "f64.ne" },
        where([i32(0), RETURN]),
        get(NUMBER),
        { op: "i64.reinterpret_f64" },
        ...foldWide,
        ...returnMixed,
      ]),
      ...isA(d.bigintTypeIdx),
      where([
        get(VALUE),
        { op: "ref.cast", typeIdx: d.bigintTypeIdx },
        { op: "struct.get", typeIdx: d.bigintTypeIdx, fieldIdx: 0 },
        ...foldWide,
        ...returnMixed,
      ]),
      i32(0),
    ],
  };
}
