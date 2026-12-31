// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Rust program as `scripts/rust-toolchain/driver/` writes it: rustc's MIR, monomorphic, with every field as an offset. */

/** How a number lies in memory. `u8` and `i8` are an i32 outside of it that is always extended by its sign or zeros. */
export type NumberKind = "u8" | "i8" | "u16" | "i16" | "i32" | "i64" | "f32" | "f64";

/** The bytes of an address, a length, and each row of the table of a `dyn` value. */
export const WORD = 4;
/** Where that table has the size and the alignment of the value. The function that drops it stands in front of them. */
export const TABLE = { size: WORD, alignment: 2 * WORD } as const;

export type Piece = readonly [offset: number, kind: NumberKind];

export interface RustType {
  readonly name: string;
  readonly size: number;
  readonly align: number;
  /** The numbers the value is made of. Absent: a value of this type is always in memory. */
  readonly pieces?: readonly Piece[];
  /** For a value of no fixed size: what lies behind `offset` is a list of elements, or a `dyn` value. */
  readonly tail?: { readonly offset: number; readonly element?: number };
  /** For an integer. */
  readonly signed?: true;
}

export type TypeIndex = number;
export type LocalIndex = number;
export type BlockIndex = number;

export type Address = { readonly data: number; readonly offset: number } | { readonly function: number };

/**
 * A number: add to the address so far. `*`: the address is the pointer that lies there, and its second piece the
 * metadata.
 */
export type Step =
  | number
  | "*"
  | { readonly index: LocalIndex; readonly stride: number }
  | { readonly fromEnd: number; readonly stride: number }
  | { readonly shorter: number }
  | { readonly dynField: number };

export interface Place {
  readonly local: LocalIndex;
  readonly path: readonly Step[];
  readonly type: TypeIndex;
}

export type Operand =
  | { readonly copy: Place; readonly moved?: true }
  /** Integers and the bits of floats as decimal text, one for each piece, or the address of the whole value. */
  | { readonly constant: readonly (string | Address)[] | { readonly stored: Address }; readonly type: TypeIndex }
  /** What lies at `offset` in another operand. */
  | { readonly part: Operand; readonly offset: number; readonly type: TypeIndex }
  /** The word at `offset` behind an address. */
  | { readonly load: Operand; readonly offset: number }
  | { readonly addressOf: Place; readonly type: TypeIndex }
  | "callerLocation";

export interface Niche {
  readonly start: string;
  readonly first: number;
  readonly last: number;
  readonly otherwise: number;
}

export type Rvalue =
  | { readonly use: Operand }
  | { readonly repeat: Operand; readonly count: number }
  | { readonly addressOf: Place }
  | { readonly cast: Operand; readonly from: TypeIndex }
  | { readonly transmute: Operand }
  | { readonly binary: string; readonly left: Operand; readonly right: Operand; readonly stride?: number }
  | { readonly unary: "Not" | "Neg" | "PtrMetadata"; readonly operand: Operand }
  | { readonly tag: Place; readonly niche?: Niche }
  /** `partial`: the rest of the value stays. */
  | { readonly parts: readonly (readonly [offset: number, value: Operand])[]; readonly partial?: true };

export type CallTarget =
  | { readonly call: number }
  | { readonly callPointer: Operand }
  | { readonly callVirtual: number };
export type Call = CallTarget & { readonly arguments: readonly Operand[]; readonly to?: Place };
export interface Intrinsic {
  readonly intrinsic: string;
  readonly types: readonly TypeIndex[];
  readonly arguments: readonly Operand[];
  readonly to?: Place;
  /** The function that does the same in Rust. */
  readonly body?: number;
}
export interface Assertion {
  readonly assert: Operand;
  readonly expected: boolean;
  readonly panic: { readonly function: number; readonly arguments: readonly Operand[] };
}

export type Statement =
  | { readonly to: Place; readonly value: Rvalue }
  | Call
  | Intrinsic
  | Assertion
  | { readonly dropDyn: Rvalue & { readonly addressOf: Place } }
  | { readonly unsupported: string };

export type End =
  | "return"
  | "unreachable"
  | { readonly goto: BlockIndex }
  | {
      readonly switch: Operand;
      readonly cases: readonly (readonly [value: string, target: BlockIndex])[];
      readonly otherwise: BlockIndex;
    };

export interface Block {
  readonly code: readonly Statement[];
  readonly end: End;
}

export interface Body {
  readonly locals: readonly TypeIndex[];
  /** The locals 1 to this one are the parameters; local 0 is the result. */
  readonly parameters: number;
  /** Null: no way leads there. */
  readonly blocks: readonly (Block | null)[];
  /** The parameter that is a tuple, whose fields the caller passes one by one. */
  readonly spread?: { readonly local: LocalIndex; readonly fields: readonly (readonly [number, TypeIndex])[] };
  /** The type of one more parameter, with the place of the call. */
  readonly callerLocation?: TypeIndex;
}

export interface RustFunction {
  readonly symbol: string;
  readonly name: string;
  readonly body?: Body;
  /** Its code is not Rust, or not at hand. */
  readonly extern?: { readonly name: string; readonly module?: string | null };
  readonly signature?: { readonly parameters: readonly TypeIndex[]; readonly result: TypeIndex };
}

export type Data =
  | {
      readonly align: number;
      /** In hexadecimal. */
      readonly bytes: string;
      readonly addresses: readonly (readonly [at: number, target: Address])[];
    }
  | { readonly extern: string };

export interface RustProgram {
  readonly version: 1;
  /** The standard library's start and the `main` it gets. Null: a library. */
  readonly start: { readonly function: number; readonly main: number } | null;
  readonly exports: readonly { readonly name: string; readonly function: number }[];
  readonly types: readonly RustType[];
  readonly functions: readonly RustFunction[];
  readonly data: readonly Data[];
}

export const isIntrinsic = (statement: Statement): statement is Intrinsic => "intrinsic" in statement;
export const isCall = (statement: Statement): statement is Call =>
  "call" in statement || "callPointer" in statement || "callVirtual" in statement;

/** The place `by` bytes behind the start of another one. */
export function placeBehind({ local, path }: Place, by: number, type: TypeIndex): Place {
  const last = path.at(-1);
  if (by === 0) return { local, path, type };
  if (typeof last === "number") return { local, path: [...path.slice(0, -1), last + by], type };
  return { local, path: [...path, by], type };
}

/** The place that an operand reads, if it reads one. */
export function placeOf(operand: Operand): Place | undefined {
  if (typeof operand === "string") return undefined;
  if ("copy" in operand) return operand.copy;
  if (!("part" in operand)) return undefined;
  const whole = placeOf(operand.part);
  return whole && placeBehind(whole, operand.offset, operand.type);
}
