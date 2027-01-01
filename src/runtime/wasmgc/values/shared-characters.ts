// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10779) The texts of one ASCII character. A tokenizer cuts out the same few again and again, so each is made once, on
 * first use, with a character of its own instead of a view of the source text. Being the same string, two of them are
 * equal without a look at their characters, and as the key of a property they have their hash.
 */
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import { globalGet, i32Const, i32Local, ifEmpty, localGet, localSet, nullableRef } from "./emit-idioms.js";
import type { NativeStringLayout } from "./string-layouts.js";
import { wrapNativeWtf16String } from "./string-literal-bodies.js";

/** Units below this one are shared. */
export const SHARED_CHARACTERS = 128;

type CharacterStrings = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "hashedStrTypeIdx">;

/** A program that begins with its start already done has the table empty again (`role`). */
export const createSharedCharactersType = ({ nativeStrTypeIdx }: CharacterStrings): TypeDef => ({
  kind: "array",
  name: "$SharedCharacters",
  role: "cache",
  element: nullableRef(nativeStrTypeIdx),
  mutable: true,
});

/**
 * `(units, at) -> string`: the text of the one unit there, shared or, outside of ASCII, made. A function of its own, so
 * that the cut of a longer text stays small enough for an engine to build it into the code around.
 */
export function buildCharacterTextDefinition(
  strings: CharacterStrings,
  table: { readonly type: TypeHandle; readonly global: number },
): NeutralFunction {
  const [units, at, unit, found] = [0, 1, 2, 3];
  const place: NeutralInstr[] = [globalGet(table.global), localGet(unit)];
  const ifShared = (then: NeutralInstr[]): NeutralInstr[] => [
    localGet(unit),
    i32Const(SHARED_CHARACTERS),
    { op: "i32.lt_u" },
    ifEmpty<NeutralInstr>(then),
  ];
  return {
    locals: [i32Local("unit"), { name: "found", type: nullableRef(strings.nativeStrTypeIdx) }],
    body: [
      localGet(units),
      localGet(at),
      { op: "sequence.get_unsigned", type: strings.nativeStrDataTypeIdx },
      localSet(unit),
      ...ifShared([...place, { op: "sequence.get", type: table.type }, localSet(found)]),
      localGet(found),
      { op: "object.is_null" },
      ifEmpty<NeutralInstr>([
        i32Const(1),
        i32Const(0),
        localGet(unit),
        { op: "sequence.new_fixed", type: strings.nativeStrDataTypeIdx, length: 1 },
        ...wrapNativeWtf16String(strings, 0),
        localSet(found),
        ...ifShared([...place, localGet(found), { op: "sequence.set", type: table.type }]),
      ]),
      localGet(found),
      { op: "value.from_object" },
    ],
  };
}
