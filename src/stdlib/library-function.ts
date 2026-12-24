// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../wasm/model/instructions.js";
import type { TextOperation } from "./text.js";

export const F64: ValType = { kind: "f64" };
export const I32: ValType = { kind: "i32" };
/**
 * An integer within int32 range: the source of a function sees a number, and its callers pass an i32. A function that
 * takes, answers or passes one promises the range for every operand of its bitwise operators, too: `| 0` drops a
 * fraction there and does not wrap, and `>>>` is refused (`src/ir/passes/library-words.ts`).
 */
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

/** What a library function calls: another one, or an operation on a text that the backend writes. */
export type LibraryCallee = LibraryFunction | TextOperation;
