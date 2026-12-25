// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What stands behind an opcode, for code that is read over: instructions that are never reached, and the search for
// calls. The translation in `function-to-c.ts` reads the immediates it uses itself.

import { OP } from "../emit/opcodes.js";
import { EXPLICIT_MEMORY, type Immediate, immediatesOf } from "../link/instructions.js";
import type { CodeReader } from "./code-reader.js";
import { heapType, type Signature, valueType } from "./decode-module.js";

const VOID_BLOCK = 0x40;
const NOTHING: Signature = { params: [], results: [] };

export function blockType(code: CodeReader, types: readonly Signature[]): Signature {
  const byte = code.peek();
  if (byte === VOID_BLOCK) {
    code.byte();
    return NOTHING;
  }
  // A type index is a signed number that is not negative; every value type is a negative one.
  if (byte < VOID_BLOCK || byte >= 0x80) return types[Number(code.signed())]!;
  return { params: [], results: [valueType(code)] };
}

export function skipImmediates(code: CodeReader, op: number): void {
  const extended = op === OP.misc_prefix || op === OP.simd_prefix ? code.u32() : undefined;
  for (const immediate of immediatesOf(op, extended)) skip(code, immediate);
}

function skip(code: CodeReader, immediate: Immediate): void {
  if (typeof immediate === "number") {
    code.pos += immediate;
    return;
  }
  switch (immediate) {
    case "address":
      if (code.u32() & EXPLICIT_MEMORY) code.u32();
      code.u32();
      return;
    case "block type":
      blockType(code, []);
      return;
    case "heap type":
      heapType(code);
      return;
    case "value types":
      code.repeat(() => valueType(code));
      return;
    case "labels":
      code.repeat(() => code.u32());
      code.u32();
      return;
    case "catches":
      code.repeat(() => catchClause(code));
      return;
    default:
      // An index or another number.
      code.leb();
  }
}

/** One clause of a `try_table`; without a tag it catches everything. */
export function catchClause(code: CodeReader): { tag?: number; withReference: boolean; depth: number } {
  const kind = code.byte();
  const tag = kind < 2 ? code.u32() : undefined;
  return { ...(tag !== undefined && { tag }), withReference: (kind & 1) === 1, depth: code.u32() };
}
