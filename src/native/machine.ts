// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What LLVM's text for a function depends on besides the function: a program for this machine keeps memories, globals
// and tables as data of its own (`native-machine.ts`), one that stays WebAssembly has them already
// (`webassembly/wasm-machine.ts`).

import type { Signature, ValueType } from "./decode-module.js";
import type { Handed } from "./handed-arguments.js";
import type { Trap } from "./llvm-library.js";
import type { Operation } from "./numeric-operations.js";

/**
 * Something outside the memories that a function reads and writes: a global, a part of the exception on its way, or an
 * argument that a call hands over.
 */
export type Cell =
  /** By its name in the text, with the `@` in front. */
  { readonly global: string } | "thrown tag" | { readonly payload: number } | { readonly handed: number };

/** The function that is being written. */
export interface Lines {
  emit(line: string): void;
  /** The name of the value that the instruction `text` gives. */
  define(text: string): string;
  trapIf(condition: string, reason: Trap): void;
  /** The address of a memory's first byte, for a machine whose memories have one. */
  memory(index: number): string;
}

/** A call whose results are the caller's. */
export interface TailCall {
  readonly caller: Signature;
  readonly called: Signature;
  readonly convention: string;
  readonly callee: string;
  readonly operands: readonly string[];
}

export interface Machine {
  /** Instructions that a function for this machine cannot have, and what they are for. Those behind 0xfc begin at 0xfc00. */
  readonly refused: ReadonlyMap<number, string>;
  /** Instructions for which this machine has something better than `NUMERIC_OPERATIONS`. */
  readonly numbers: ReadonlyMap<number, Operation>;
  /** And those better than `VECTOR_OPERATIONS`. */
  readonly vectors: ReadonlyMap<number, Operation>;
  /** The calling convention of functions between which tail calls change the signature. */
  readonly tailConvention: "tailcc" | "fastcc";
  /** Parameters that do not come as such, between functions of the module. */
  readonly handed: Handed;
  /** The instruction in front of the caller's `ret`. */
  readonly tailCall: (lines: Lines, call: TailCall) => string;
  /** The instruction that reads a cell. */
  readonly read: (cell: Cell, type: ValueType) => string;
  /** The line that writes a cell. */
  readonly write: (cell: Cell, type: ValueType, value: string) => string;
  /** The address `offset` bytes behind the number `address`. */
  readonly address: (lines: Lines, memory: number, offset: number, address: string) => string;
  /** Width of the unsigned byte count shared by range checks and LLVM memory intrinsics. */
  readonly byteCountType: "i32" | "i64";
  /** The address of `length` bytes that a bulk instruction uses. The count already has byteCountType. */
  readonly range: (lines: Lines, memory: number, at: string, length: string) => string;
  /** The instruction that gives the size of a memory in pages. */
  readonly pages: (memory: number) => string;
  readonly grow: (memory: number, pages: string) => string;
  /** The function to call for the entry `index` of a table, which must have the type `type`. */
  readonly callee: (lines: Lines, table: number, index: string, type: number) => string;
}
