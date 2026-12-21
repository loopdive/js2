// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8332) The characters of a Uint8Array's text forms (ES2026, §23.3), which its decoding and its encoding share
 * (`realm-uint8-array-decode.ts`, `realm-uint8-array-encode.ts`): base64's two alphabets and the hexadecimal digits,
 * each way, as one translation by runs of consecutive characters.
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { UINT8_ARRAY_TEXT_ALPHABETS, type Uint8ArrayTextAlphabet } from "../../contracts/realm-buffer-family.js";
import { i32Const as i32, localGet as get, localSet as set } from "./emit-idioms.js";
import type { TypedArrayKeyOperands } from "./realm-typed-array-keys.js";

/** What these bodies read: the buffer carrier, its bytes and the realm's strings. */
export type Uint8ArrayTextOperands = Pick<TypedArrayKeyOperands, "bufferTypeIdx" | "bytesTypeIdx" | "strings">;

const I32: ValType = { kind: "i32" };
export const i32Local = (name: string): LocalDef => ({ name, type: I32 });
export const code = (char: string): number => char.charCodeAt(0);
export const alphabet = (name: Uint8ArrayTextAlphabet): number => UINT8_ARRAY_TEXT_ALPHABETS.indexOf(name);
export const PAD = code("=");
/** The parameters every body shares after its first: the alphabet's selector. */
export const ALPHABET = 1;

export const i32If = (then: Instr[], otherwise: Instr[]): Instr => ({
  op: "if",
  blockType: { kind: "val", type: I32 },
  then,
  else: otherwise,
});
export const increment = (local: number, by = 1): Instr[] => [get(local), i32(by), { op: "i32.add" }, set(local)];
export const equals = (local: number, value: number): Instr[] => [get(local), i32(value), { op: "i32.eq" }];
export const shifted = (local: number, shift: number, mask: number): Instr[] => [
  get(local),
  i32(shift),
  { op: "i32.shr_u" },
  i32(mask),
  { op: "i32.and" },
];

/** A run of `count` consecutive values from `first`, each answered as itself plus `delta`. */
type Run = readonly [first: string | number, count: number, delta: number];
/** The i32 in `local` translated by the first of `runs` that holds it, else `otherwise` (an i32). */
export const translated = (local: number, runs: readonly Run[], otherwise: Instr[]): Instr[] =>
  runs.reduceRight<Instr[]>((rest, [first, count, delta]) => {
    const from = typeof first === "string" ? code(first) : first;
    return [
      get(local),
      i32(from),
      { op: "i32.sub" },
      i32(count),
      { op: "i32.lt_u" },
      i32If([get(local), i32(delta), { op: "i32.add" }], rest),
    ];
  }, otherwise);

/** The two characters base64 and base64url differ in, by the alphabet's selector. */
const variant = (base64: string, base64url: string): Instr[] => [
  i32(code(base64url)),
  i32(code(base64)),
  get(ALPHABET),
  { op: "select" },
];
const LETTERS_AND_DIGITS = 62;
/** A base64 character's six bits (the standard alphabet's index, §23.3.4 steps 10.f-g), -1 for any other. */
export const sextetOf = (char: number): Instr[] =>
  translated(
    char,
    [
      ["A", 26, -code("A")],
      ["a", 26, 26 - code("a")],
      ["0", 10, 52 - code("0")],
    ],
    [
      get(char),
      ...variant("+", "-"),
      { op: "i32.eq" },
      i32If(
        [i32(LETTERS_AND_DIGITS)],
        [get(char), ...variant("/", "_"), { op: "i32.eq" }, i32If([i32(LETTERS_AND_DIGITS + 1)], [i32(-1)])],
      ),
    ],
  );
/** The character of six bits in the alphabet. */
export const sextetChar = (sextet: number): Instr[] =>
  translated(
    sextet,
    [
      [0, 26, code("A")],
      [26, 26, code("a") - 26],
      [52, 10, code("0") - 52],
    ],
    [...equals(sextet, LETTERS_AND_DIGITS), i32If(variant("+", "-"), variant("/", "_"))],
  );
/** A hexadecimal digit's four bits, -1 for any other character. */
export const nibbleOf = (char: number): Instr[] =>
  translated(
    char,
    [
      ["0", 10, -code("0")],
      ["a", 6, 10 - code("a")],
      ["A", 6, 10 - code("A")],
    ],
    [i32(-1)],
  );
/** The lower-case hexadecimal digit of four bits. */
export const nibbleChar = (nibble: number): Instr[] =>
  translated(nibble, [[0, 10, code("0")]], [get(nibble), i32(code("a") - 10), { op: "i32.add" }]);
