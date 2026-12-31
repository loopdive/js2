// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9239) The property names of JSON texts. Most texts repeat a few names, so the strings made last are kept, two for each
 * place that a hash gives, and a name found again costs no new string and no second hash.
 *
 * (#9623) The program's own literals are in a table of their own. An object's key is then the very string by which the
 * program reads it, so the read compares two references instead of two texts. Because every parse finds the same string,
 * objects with the same names also share a shape (`wide-record-shapes.ts`).
 */
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import type { LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  blockLoop,
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  nullableRef,
  recordGet,
} from "./emit-idioms.js";
import { NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_LEN, type NativeStringLayout } from "./string-layouts.js";

/** A power of two. */
export const KEPT_NAMES = 512;
/** So many of the program's literals are found. The table is at most half full, and an engine limits its initial value. */
const MAX_LITERALS = 4096;

/** Names, and in the same places of another array their hashes: most places are passed without a look at the string. */
export interface JsonNames {
  readonly type: TypeHandle;
  readonly global: number;
  readonly hashes: number;
}

/** No name has the hash zero (`NAME_HASH.computed`). */
export const JSON_NAME_HASHES: TypeDef = {
  kind: "array",
  name: "$JsonNameHashes",
  element: { kind: "i32" },
  mutable: true,
};

/**
 * Hashed strings all, but the type of a literal's global says only that it is a flat one. A program that begins with its
 * start already done has the kept names empty again (`role`), and must not lose its own: that takes two different types.
 */
export const createJsonNamesTypes = (nativeStrTypeIdx: TypeHandle): Record<"kept" | "spelled", TypeDef> => {
  const names = { kind: "array", element: nullableRef(nativeStrTypeIdx) } as const;
  return {
    kept: { ...names, name: "$JsonNames", role: "cache", mutable: true },
    spelled: { ...names, name: "$JsonProgramNames", mutable: false },
  };
};

/** The names that were found last, or their hashes, before there is one. */
export const noKeptNames = (type: TypeHandle): NeutralInstr[] => [n(KEPT_NAMES), { op: "sequence.new_default", type }];

/** The program's texts by their hashes, and these; `literals` has each text with its global. */
export function programNames(
  strings: Pick<NativeStringLayout, "nativeStrTypeIdx">,
  types: { readonly names: TypeHandle; readonly hashes: TypeHandle },
  literals: readonly (readonly [text: string, global: number])[],
): { names: NeutralInstr[]; hashes: NeutralInstr[] } {
  const listed = literals.slice(0, MAX_LITERALS);
  let size = 2;
  while (size < 2 * listed.length) size *= 2;
  const places = new Map<number, { readonly hash: number; readonly global: number }>();
  for (const [text, global] of listed) {
    const hash = nativeStringLiteralHash(text);
    let place = hash & (size - 1);
    while (places.has(place)) place = (place + 1) & (size - 1);
    places.set(place, { hash, global });
  }
  const table = (type: TypeHandle, at: (place: number) => NeutralInstr): NeutralInstr[] => [
    ...Array.from({ length: size }, (_, place) => at(place)),
    { op: "sequence.new_fixed", type, length: size },
  ];
  return {
    names: table(types.names, (place) => {
      const global = places.get(place)?.global;
      return global === undefined
        ? { op: "object.null", type: strings.nativeStrTypeIdx }
        : { op: "global.get", index: global };
    }),
    hashes: table(types.hashes, (place) => n(places.get(place)?.hash ?? 0)),
  };
}

export type NameStrings = Pick<NativeStringLayout, "hashedStrTypeIdx" | "nativeStrDataTypeIdx">;

/** `(known, data, start, length) -> i32`: whether `known`, perhaps null, is the name of this length that starts there. */
export function buildJsonNameTest({ hashedStrTypeIdx: hashed, nativeStrDataTypeIdx: units }: NameStrings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const [known, data, start, length] = [0, 1, 2, 3];
  const { at, locals } = localSlotTable(4, {
    text: { name: "text", type: nullableRef(units) },
    index: i32Local("index"),
  });
  const knownField = (field: number): NeutralInstr[] => [get(known), recordGet(hashed, field)];
  const leave: NeutralInstr[] = [n(0), { op: "return" }];
  return {
    locals,
    body: [
      get(known),
      { op: "object.is_null" },
      ifEmpty<NeutralInstr>(leave),
      ...knownField(NATIVE_STR_FIELD_LEN),
      get(length),
      { op: "i32.ne" },
      ifEmpty<NeutralInstr>(leave),
      ...knownField(NATIVE_STR_FIELD_DATA),
      set(at.text),
      blockLoop<NeutralInstr>([
        get(at.index),
        get(length),
        { op: "i32.ge_u" },
        { op: "br_if", depth: 1 },
        get(at.text),
        get(at.index),
        { op: "sequence.get_unsigned", type: units },
        get(data),
        get(start),
        get(at.index),
        { op: "i32.add" },
        { op: "sequence.get_unsigned", type: units },
        { op: "i32.ne" },
        ifEmpty<NeutralInstr>(leave),
        ...increment(at.index),
        { op: "br", depth: 0 },
      ]),
      n(1),
    ],
  };
}
