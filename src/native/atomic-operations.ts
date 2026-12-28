// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10122) The atomic instructions (prefix 0xfe) that `AtomicOp` names. `shared-bytes-c.ts` waits and wakes.

import { OPCODES } from "../emit/opcode-tables.js";
import type { AtomicOp } from "../wasm/model/instructions.js";
import { intrinsic } from "./llvm-library.js";

type Whole = "i32" | "i64";
interface AtomicOperation {
  /** Of the result, where there is one. */
  readonly type?: Whole;
  /** How many of them it touches, at an address that is a multiple of their bytes. */
  readonly bits: number;
  /** The operands behind the address. */
  readonly operands: readonly Whole[];
  /** The result, or without one the line that does the work, at the address `at`. `define` names the value of a line. */
  readonly text: (at: string, values: readonly string[], define: (line: string) => string) => string;
}

/** `value` of the type `whole` as `bits` of them, and back. */
const narrow = (whole: Whole, bits: number, value: string, define: (line: string) => string): string =>
  `i${bits}` === whole ? value : define(`trunc ${whole} ${value} to i${bits}`);
const widen = (whole: Whole, bits: number, value: string, define: (line: string) => string): string =>
  `i${bits}` === whole ? value : define(`zext i${bits} ${value} to ${whole}`);

const load = (type: Whole, bits: number): AtomicOperation => ({
  type,
  bits,
  operands: [],
  text: (at, _, define) =>
    widen(type, bits, define(`load atomic i${bits}, ptr ${at} seq_cst, align ${bits / 8}`), define),
});
const store = (type: Whole, bits: number): AtomicOperation => ({
  bits,
  operands: [type],
  text: (at, [value], define) =>
    `store atomic i${bits} ${narrow(type, bits, value!, define)}, ptr ${at} seq_cst, align ${bits / 8}`,
});
const add: AtomicOperation = {
  type: "i32",
  bits: 32,
  operands: ["i32"],
  text: (at, [value], define) => define(`atomicrmw add ptr ${at}, i32 ${value} seq_cst`),
};
const exchange = (type: Whole, bits: number): AtomicOperation => ({
  type,
  bits,
  operands: [type, type],
  text: (at, [expected, replacement], define) => {
    const [from, to] = [expected!, replacement!].map((value) => narrow(type, bits, value, define));
    const both = define(`cmpxchg ptr ${at}, i${bits} ${from}, i${bits} ${to} seq_cst seq_cst`);
    return widen(type, bits, define(`extractvalue { i${bits}, i1 } ${both}, 0`), define);
  },
});

const OPERATIONS: Readonly<Record<AtomicOp, AtomicOperation>> = {
  "i32.atomic.load": load("i32", 32),
  "i64.atomic.load": load("i64", 64),
  "i32.atomic.load8_u": load("i32", 8),
  "i32.atomic.load16_u": load("i32", 16),
  "i32.atomic.store": store("i32", 32),
  "i64.atomic.store": store("i64", 64),
  "i32.atomic.store8": store("i32", 8),
  "i32.atomic.store16": store("i32", 16),
  "i32.atomic.rmw.add": add,
  "i32.atomic.rmw.cmpxchg": exchange("i32", 32),
  "i64.atomic.rmw.cmpxchg": exchange("i64", 64),
  "i32.atomic.rmw8.cmpxchg_u": exchange("i32", 8),
  "i32.atomic.rmw16.cmpxchg_u": exchange("i32", 16),
  "memory.atomic.notify": {
    type: "i32",
    bits: 32,
    operands: ["i32"],
    text: (at, [count], define) => define(intrinsic("js2_atomic_notify", "i32", `ptr ${at}`, `i32 ${count}`)),
  },
  "memory.atomic.wait32": {
    type: "i32",
    bits: 32,
    operands: ["i32", "i64"],
    text: (at, [expected, timeout], define) =>
      define(intrinsic("js2_atomic_wait", "i32", `ptr ${at}`, `i32 ${expected}`, `i64 ${timeout}`)),
  },
};

/** By the number behind the prefix. */
export const ATOMIC_OPERATIONS: ReadonlyMap<number, AtomicOperation> = new Map(
  Object.entries(OPERATIONS).map(([name, operation]) => {
    const [, number] = OPCODES.get(name) as readonly [prefix: number, number: number];
    return [number, operation];
  }),
);
