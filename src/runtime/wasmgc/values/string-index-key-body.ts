// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { neutralToGc } from "../../../wasm/physical/neutral-to-gc.js";
import { wrapNativeWtf16String } from "./string-literal-bodies.js";
import type { GlobalHandle, Instr, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";

export const SMALL_INDEX_KEY_COUNT = 16;
export const CACHED_INDEX_KEY_LIMIT = 512;

interface IndexKeyCache {
  readonly arrayType: TypeHandle;
  readonly global: GlobalHandle;
  readonly lazy: {
    readonly arrayType: TypeHandle;
    readonly global: GlobalHandle;
    readonly hashedType: TypeHandle;
  };
}

/** ToString for unsigned integer property indices. */
export function buildStringIndexKeyDefinition(
  flatType: number,
  dataType: number,
  cache?: IndexKeyCache,
): {
  locals: LocalDef[];
  body: Instr[];
} {
  if (![flatType, dataType].every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff))
    throw Error("String index key: invalid physical types");
  const get = (index: number): Instr => ({ op: "local.get", index });
  const set = (index: number): Instr => ({ op: "local.set", index });
  const n = (value: number): Instr => ({ op: "i32.const", value });
  const newKey: Instr[] = [get(2), n(0), get(4)];
  const saved = 5;
  const readCache = (index: number): Instr => ({ op: "global.get", index });
  return {
    locals: [
      ...["remaining", "digits", "cursor"].map((name): LocalDef => ({ name, type: { kind: "i32" } })),
      { name: "data", type: { kind: "ref", typeIdx: dataType } },
      ...(cache ? [{ name: "cached key", type: { kind: "ref_null" as const, typeIdx: flatType } }] : []),
    ],
    body: [
      ...(cache
        ? [
            ...smallIndexKey(cache),
            ...whenCacheable([
              readCache(cache.lazy.global),
              get(0),
              { op: "array.get", typeIdx: cache.lazy.arrayType },
              { op: "local.tee", index: saved },
              { op: "ref.is_null" },
              { op: "i32.eqz" },
              {
                op: "if",
                blockType: { kind: "empty" },
                then: [get(saved), { op: "extern.convert_any" }, { op: "return" }],
              },
            ]),
          ]
        : []),
      get(0),
      set(1),
      n(0),
      set(2),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(2),
          n(1),
          { op: "i32.add" },
          set(2),
          get(1),
          n(10),
          { op: "i32.div_u" },
          { op: "local.tee", index: 1 },
          { op: "br_if", depth: 0 },
        ],
      },
      get(2),
      { op: "array.new_default", typeIdx: dataType },
      set(4),
      get(0),
      set(1),
      get(2),
      set(3),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(3),
          n(1),
          { op: "i32.sub" },
          set(3),
          get(4),
          get(3),
          get(1),
          n(10),
          { op: "i32.rem_u" },
          n(48),
          { op: "i32.add" },
          { op: "array.set", typeIdx: dataType },
          get(1),
          n(10),
          { op: "i32.div_u" },
          set(1),
          get(3),
          { op: "br_if", depth: 0 },
        ],
      },
      ...(cache
        ? whenCacheable([
            ...newKey,
            ...neutralToGc(
              wrapNativeWtf16String({ nativeStrTypeIdx: flatType, hashedStrTypeIdx: cache.lazy.hashedType }, 0),
            ),
            set(saved),
            readCache(cache.lazy.global),
            get(0),
            get(saved),
            { op: "array.set", typeIdx: cache.lazy.arrayType },
            get(saved),
            { op: "extern.convert_any" },
            { op: "return" },
          ])
        : []),
      ...newKey,
      { op: "struct.new", typeIdx: flatType },
      { op: "extern.convert_any" },
    ],
  };
}

/** The pool holds primitive String values and cannot change the property's key semantics. */
function smallIndexKey(cache: IndexKeyCache): Instr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "i32.const", value: SMALL_INDEX_KEY_COUNT },
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "global.get", index: cache.global },
        { op: "local.get", index: 0 },
        { op: "array.get", typeIdx: cache.arrayType },
        { op: "extern.convert_any" },
        { op: "return" },
      ],
    },
  ];
}

/** The original parameter remains the unsigned decimal index. Small keys have
 * already returned, so only 16 through 511 can reach the lazy array access. */
function whenCacheable(then: Instr[]): Instr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "i32.const", value: CACHED_INDEX_KEY_LIMIT },
    { op: "i32.lt_u" },
    { op: "if", blockType: { kind: "empty" }, then },
  ];
}
