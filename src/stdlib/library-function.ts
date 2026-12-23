// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../wasm/model/instructions.js";

export const F64: ValType = { kind: "f64" };
export const I32: ValType = { kind: "i32" };

/** A library function takes numbers and booleans or selectors of a `switch` (`I32`), and answers a number. */
export interface LibrarySignature {
  readonly name: string;
  readonly params: readonly ValType[];
}

/** What the compiler reads: a function written in the dialect of the Math library (`math/index.ts`). */
export interface LibrarySource extends LibrarySignature {
  /** Declares the function `name`; one name has one source, which is compiled once per process. */
  readonly source: string;
  readonly callees: readonly LibrarySignature[];
}

/** A realm function with the functions it calls. */
export interface LibraryFunction extends LibrarySource {
  readonly callees: readonly LibraryFunction[];
}
