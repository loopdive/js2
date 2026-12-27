// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A program for this machine: globals are LLVM's, a memory lies in the address space, and an entry of a table holds a
// function's address and the id of its signature.

import type { NativeModule, Signature } from "./decode-module.js";
import { LLVM_TYPES } from "./llvm-constants.js";
import { given, handedFor } from "./handed-arguments.js";
import type { Cell, Lines, Machine } from "./machine.js";
import { resultType } from "./signature-text.js";

const pagesOf = (memory: number): string => `getelementptr inbounds (i8, ptr @memory${memory}, i64 8)`;

function pointer(cell: Cell): string {
  if (cell === "thrown tag") return "@thrown";
  if ("global" in cell) return `@g${cell.global}`;
  if ("handed" in cell) throw new Error("a native program hands every argument to the function itself");
  return `getelementptr inbounds (i8, ptr @thrown, i64 ${8 + 8 * cell.payload})`;
}

/** The address of a table's entry. */
export function tableEntry(lines: Lines, { tables }: NativeModule, table: number, index: string): string {
  lines.trapIf(lines.define(`icmp uge i32 ${index}, ${tables[table]!.min}`), "table access out of bounds");
  const wide = lines.define(`zext i32 ${index} to i64`);
  return lines.define(`getelementptr inbounds %function_ref, ptr @table${table}, i64 ${wide}`);
}

function checked(lines: Lines, own: string, code: string, signature: number): string {
  const reason = "call of a null function or of one with another signature";
  lines.trapIf(lines.define(`icmp ne i32 ${own}, ${signature}`), reason);
  return code;
}

/** The function in a reference, after a test of its signature. */
export function checkedCallee(lines: Lines, reference: string, signature: number): string {
  const own = lines.define(`extractvalue %function_ref ${reference}, 1`);
  return checked(lines, own, lines.define(`extractvalue %function_ref ${reference}, 0`), signature);
}

/** `system` is the one that clang names. */
export const nativeMachine =
  (system: string) =>
  (
    module: NativeModule,
    signatureId: (type: number) => number,
    changes: (signature: Signature) => boolean,
  ): Machine => {
    const handed = handedFor(system, changes);
    return {
      attributes: "nounwind",
      refused: new Map(),
      numbers: new Map(),
      vectors: new Map(),
      tailConvention: "tailcc",
      handed,
      tailCall: (lines, { called, convention, callee, operands }) => {
        const own = given(called, operands, handed);
        own.lines.forEach(lines.emit);
        return `musttail call ${convention} ${resultType(called)} ${callee}(${own.text})`;
      },
      read: (cell, type) => `load ${LLVM_TYPES[type]}, ptr ${pointer(cell)}`,
      write: (cell, type, value) => `store ${LLVM_TYPES[type]} ${value}, ptr ${pointer(cell)}`,
      pages: (memory) => `load i32, ptr ${pagesOf(memory)}`,
      grow: (memory, pages) => `call i32 @js2_memory_grow(ptr @memory${memory}, i32 ${pages})`,
      // `inbounds` holds for every address: a memory reserves whatever 32 bits and an offset can reach.
      address: (lines, memory, offset, address) => {
        const base = lines.memory(memory);
        if (!address.startsWith("%")) {
          const at = BigInt.asUintN(32, BigInt(address)) + BigInt(offset);
          return lines.define(`getelementptr inbounds i8, ptr ${base}, i64 ${at}`);
        }
        const wide = lines.define(`zext i32 ${address} to i64`);
        const at = lines.define(`getelementptr inbounds i8, ptr ${base}, i64 ${wide}`);
        return offset ? lines.define(`getelementptr inbounds i8, ptr ${at}, i64 ${offset}`) : at;
      },
      range: (lines, memory, at, length) => {
        const first = lines.define(`zext i32 ${at} to i64`);
        const wide = lines.define(`zext i32 ${length} to i64`);
        const end = lines.define(`add i64 ${first}, ${wide}`);
        const pages = lines.define(`zext i32 ${lines.define(`load i32, ptr ${pagesOf(memory)}`)} to i64`);
        const size = lines.define(`shl i64 ${pages}, 16`);
        lines.trapIf(lines.define(`icmp ugt i64 ${end}, ${size}`), "memory access out of bounds");
        return lines.define(`getelementptr inbounds i8, ptr ${lines.memory(memory)}, i64 ${first}`);
      },
      callee: (lines, table, index, type) => {
        const entry = tableEntry(lines, module, table, index);
        const own = lines.define(`load i32, ptr ${lines.define(`getelementptr inbounds i8, ptr ${entry}, i64 8`)}`);
        return checked(lines, own, lines.define(`load ptr, ptr ${entry}`), signatureId(type));
      },
    };
  };
