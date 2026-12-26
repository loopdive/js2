// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../wasm/model/instructions.js";

export const F64: ValType = { kind: "f64" };
export const I32: ValType = { kind: "i32" };
/** An integer within int32 range: the source of a function sees a number, and its callers pass an i32. */
export const INT32 = { kind: "int32" } as const;
/** A finished text: a primitive string as the realm's rows carry it. */
export const TEXT: ValType = { kind: "externref" };
/** The code units of a text being written: a reference to the array of the module's strings, whose index only it knows. */
export const TEXT_BUFFER = { kind: "text-buffer" } as const;

export type LibraryType = ValType | typeof INT32 | typeof TEXT_BUFFER;

/** A library function takes numbers, booleans or selectors of a `switch` (`I32`), and the buffer of a text. */
export interface LibrarySignature {
  readonly name: string;
  readonly params: readonly LibraryType[];
  /** What it answers, `null` for nothing. */
  readonly result: LibraryType | null;
}

/** What the compiler reads: a function written in the dialect of the Math library (`math/index.ts`). */
export interface LibrarySource extends LibrarySignature {
  /** Declares the function `name`; one name has one source, which is compiled once per process. */
  readonly source: string;
  readonly callees: readonly LibrarySignature[];
}

/** A realm function with the functions it calls. */
export interface LibraryFunction extends LibrarySource {
  readonly callees: readonly LibraryCallee[];
}

/** A function a realm row serves: its operands and its answer are values of the module. */
export interface LibraryEntry extends LibraryFunction {
  readonly params: readonly ValType[];
  readonly result: ValType;
}

/** An operation on a text buffer, which takes the place of its call. An index outside the buffer traps. */
export interface TextOperation extends LibrarySignature {
  readonly operation: "new" | "get" | "set" | "copy" | "of";
}

/** A constant table of 16-bit units: a call answers the one at its operand. An index outside it traps. */
export interface TextTable extends LibrarySignature {
  readonly units: string;
}

/** What a library function calls: another one, a table, or an operation on a text that the backend writes. */
export type LibraryCallee = LibraryFunction | TextTable | TextOperation;
