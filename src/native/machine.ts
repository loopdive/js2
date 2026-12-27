// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What LLVM's text for a function depends on besides the function: a program for this machine keeps memories, globals
// and tables as data of its own (`native-machine.ts`), one that stays WebAssembly has them already
// (`webassembly/wasm-machine.ts`).

import type { ValueType } from "./decode-module.js";
import type { Trap } from "./llvm-library.js";
import type { Operation } from "./numeric-operations.js";

/** Something outside the memories that a function reads and writes: a global, or a part of the exception on its way. */
export type Cell = { readonly global: number } | "thrown tag" | { readonly payload: number };

/** The function that is being written. */
export interface Lines {
  emit(line: string): void;
  /** The name of the value that the instruction `text` gives. */
  define(text: string): string;
  trapIf(condition: string, reason: Trap): void;
  /** The address of a memory's first byte, for a machine whose memories have one. */
  memory(index: number): string;
}

export interface Machine {
  /** Behind the parameters of every function. */
  readonly attributes: string;
  /** Whether a function can be a value, besides an entry of a table. */
  readonly hasReferences: boolean;
  /** Instructions for which this machine has something better than `NUMERIC_OPERATIONS`. */
  readonly numbers: ReadonlyMap<number, Operation>;
  /** And those better than `VECTOR_OPERATIONS`. */
  readonly vectors: ReadonlyMap<number, Operation>;
  /** The calling convention of functions between which tail calls change the signature. */
  readonly tailConvention: "tailcc" | "fastcc";
  readonly tailCall: (sameSignature: boolean) => string;
  /** The instruction that reads a cell. */
  readonly read: (cell: Cell, type: ValueType) => string;
  /** The line that writes a cell. */
  readonly write: (cell: Cell, type: ValueType, value: string) => string;
  /** The address `offset` bytes behind the number `address`. */
  readonly address: (lines: Lines, memory: number, offset: number, address: string) => string;
  /** The address of `length` bytes that a bulk instruction uses, all of which have to lie in the memory. */
  readonly range: (lines: Lines, memory: number, at: string, length: string) => string;
  /** The instruction that gives the size of a memory in pages. */
  readonly pages: (memory: number) => string;
  readonly grow: (memory: number, pages: string) => string;
  /** The function to call for the entry `index` of a table, which must have the type `type`. */
  readonly callee: (lines: Lines, table: number, index: string, type: number) => string;
}
