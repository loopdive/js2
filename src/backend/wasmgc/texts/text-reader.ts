// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) A stored text is an object that says where the text is, and holds the string once something has read it.

import { call, get, I32, i32, op, set, tee, when } from "../../../wasm/model/instruction-builders.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { ArrayTypeDef, StructTypeDef } from "../../../wasm/model/module-records.js";
import { loop } from "../startup/code.js";
import type { TextPlace } from "./text-store.js";

const OFFSET = 0;
const LENGTH = 1;
const UNITS = 2;
const HASH = 3;
const STRING = 4;

/** The struct of a stored text whose string has the type `string`. */
export const storedTextType = (string: number): StructTypeDef => ({
  kind: "struct",
  name: "StoredText",
  fields: [
    { name: "offset", type: I32, mutable: false },
    { name: "length", type: I32, mutable: false },
    { name: "units", type: I32, mutable: false },
    { name: "hash", type: I32, mutable: false },
    { name: "string", type: { kind: "ref_null", typeIdx: string }, mutable: true },
  ],
});

export const TEXT_BYTES: ArrayTypeDef = { kind: "array", name: "TextBytes", element: { kind: "i8" }, mutable: false };

/** How a string is made of its characters: `end` is what follows its length, its offset, them and its hash in a literal. */
export interface StringForm {
  readonly string: number;
  readonly characters: number;
  readonly end: readonly Instr[];
}

/** The constant expression of the text at `place` that nothing has read. */
export const unreadText = (
  stored: number,
  string: number,
  { offset, length, units }: TextPlace,
  hash: number,
): Instr[] => [
  i32(offset),
  i32(length),
  i32(units),
  i32(hash),
  { op: "ref.null", typeIdx: string },
  { op: "struct.new", typeIdx: stored },
];

/** `(stored text) -> string`: `decode` is the function of {@link decodeText}. */
export function readText(stored: number, { end }: StringForm, decode: number): Instr[] {
  const field = (fieldIdx: number): Instr[] => [get(0), { op: "struct.get", typeIdx: stored, fieldIdx }];
  const make: Instr[] = [
    get(0),
    ...field(UNITS),
    i32(0),
    ...[OFFSET, LENGTH, UNITS].flatMap(field),
    call(decode),
    ...field(HASH),
    ...end,
    { op: "struct.set", typeIdx: stored, fieldIdx: STRING },
  ];
  return [...field(STRING), op("ref.is_null"), when(make), ...field(STRING), op("ref.as_non_null")];
}

/**
 * `(offset, length, units) -> characters` of a text that is not empty. A byte that continues a character moves the
 * character up by six bits, and the first byte of one gives the bits that are left when an element drops the rest.
 */
export function decodeText(
  bytes: number,
  characters: number,
  dataIdx: number,
): { readonly locals: ValType[]; readonly body: Instr[] } {
  const [offset, length, units, source, result, from, to, byte] = [0, 1, 2, 3, 4, 5, 6, 7];
  // prettier-ignore
  const continued: Instr[] = [
    get(result), get(to), i32(1), op("i32.sub"),
    get(result), get(to), i32(1), op("i32.sub"), { op: "array.get_u", typeIdx: characters },
    i32(6), op("i32.shl"), get(byte), i32(0x3f), op("i32.and"), op("i32.or"),
    { op: "array.set", typeIdx: characters },
  ];
  // prettier-ignore
  const first: Instr[] = [
    get(result), get(to),
    get(byte), i32(0x1f), op("i32.and"), get(byte), get(byte), i32(0x80), op("i32.and"), op("select"),
    { op: "array.set", typeIdx: characters },
    get(to), i32(1), op("i32.add"), set(to),
  ];
  // prettier-ignore
  const body: Instr[] = [
    get(offset), get(length), { op: "array.new_data", typeIdx: bytes, dataIdx }, set(source),
    get(units), { op: "array.new_default", typeIdx: characters }, set(result),
    loop([
      get(source), get(from), { op: "array.get_u", typeIdx: bytes }, tee(byte),
      i32(0xc0), op("i32.and"), i32(0x80), op("i32.eq"),
      when(continued, first),
      get(from), i32(1), op("i32.add"), tee(from), get(length), op("i32.lt_u"),
    ]),
    get(result), op("ref.as_non_null"),
  ];
  const array = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  return { locals: [array(bytes), array(characters), I32, I32, I32], body };
}
