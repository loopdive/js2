// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Wasm threads instructions (0xfe), including those produced by C compilers for narrow integers.

import { OPCODES } from "../emit/opcode-tables.js";
import type { AtomicOp } from "../wasm/model/instructions.js";
import { intrinsic } from "./llvm-library.js";
import type { Lines } from "./machine.js";

type Whole = "i32" | "i64";
interface AtomicOperation {
  readonly type?: Whole;
  readonly bits: number;
  /** Number of operands after the address. */
  readonly inputs: number;
  /** The result, or the statement itself for a store. */
  readonly text: (at: string, values: readonly string[], define: Lines["define"]) => string;
}

// Each group uses the same seven combinations of register and memory width, in binary opcode order.
const WIDTHS = [
  ["i32", 32],
  ["i64", 64],
  ["i32", 8],
  ["i32", 16],
  ["i64", 8],
  ["i64", 16],
  ["i64", 32],
] as const;
const KINDS = ["load", "store", "add", "sub", "and", "or", "xor", "xchg", "cmpxchg"] as const;

function integer(kind: (typeof KINDS)[number], type: Whole, bits: number): AtomicOperation {
  const part = `i${bits}`;
  const narrow = (value: string, define: Lines["define"]) =>
    part === type ? value : define(`trunc ${type} ${value} to ${part}`);
  const widen = (value: string, define: Lines["define"]) =>
    part === type ? value : define(`zext ${part} ${value} to ${type}`);
  return {
    ...(kind === "store" ? {} : { type }),
    bits,
    inputs: kind === "load" ? 0 : kind === "cmpxchg" ? 2 : 1,
    text(at, values, define) {
      if (kind === "load") return widen(define(`load atomic ${part}, ptr ${at} seq_cst, align ${bits / 8}`), define);
      const first = narrow(values[0]!, define);
      if (kind === "store") return `store atomic ${part} ${first}, ptr ${at} seq_cst, align ${bits / 8}`;
      if (kind === "cmpxchg") {
        const second = narrow(values[1]!, define);
        const both = define(`cmpxchg ptr ${at}, ${part} ${first}, ${part} ${second} seq_cst seq_cst`);
        return widen(define(`extractvalue { ${part}, i1 } ${both}, 0`), define);
      }
      // Even adding zero with an unused result must touch the address and trap if out of bounds.
      return widen(define(`atomicrmw volatile ${kind} ptr ${at}, ${part} ${first} seq_cst`), define);
    },
  };
}

const opcode = (name: AtomicOp): number => (OPCODES.get(name) as readonly [number, number])[1];
const operations = new Map<number, AtomicOperation>();
operations.set(opcode("memory.atomic.notify"), {
  type: "i32",
  bits: 32,
  inputs: 1,
  text: (at, [count], define) => define(intrinsic("js2_atomic_notify", "i32", `ptr ${at}`, `i32 ${count}`)),
});
operations.set(opcode("memory.atomic.wait32"), {
  type: "i32",
  bits: 32,
  inputs: 2,
  text: (at, [expected, timeout], define) =>
    define(intrinsic("js2_atomic_wait", "i32", `ptr ${at}`, `i32 ${expected}`, `i64 ${timeout}`)),
});
let next = opcode("i32.atomic.load");
for (const kind of KINDS) {
  for (const [type, bits] of WIDTHS) operations.set(next++, integer(kind, type, bits));
}
export const ATOMIC_OPERATIONS: ReadonlyMap<number, AtomicOperation> = operations;

export function atomicAccess(
  { define, trapIf }: Lines,
  { bits, text }: AtomicOperation,
  at: string,
  values: string[],
): string {
  if (bits > 8) {
    const low = define(`and i64 ${define(`ptrtoint ptr ${at} to i64`)}, ${bits / 8 - 1}`);
    trapIf(define(`icmp ne i64 ${low}, 0`), "atomic access to an address that is no multiple of its size");
  }
  return text(at, values, define);
}
