// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The number instructions of WebAssembly as C expressions. C calculates integers here as unsigned numbers only: their
// overflow is defined, that of signed ones is not. Names of functions refer to `runtime.c`.

import type { NumericType } from "./decode-module.js";

export interface Operation {
  readonly operands: readonly NumericType[];
  readonly result: NumericType;
  readonly c: (...operands: string[]) => string;
  /** It can trap, so it has to happen where it stands. */
  readonly traps?: true;
}
export interface MemoryOperation {
  readonly type: NumericType;
  /** The C type in memory. */
  readonly stored: string;
  readonly store?: true;
}

type Shape = (a: string, b: string) => string;
const infix =
  (operator: string): Shape =>
  (a, b) =>
    `(${a} ${operator} ${b})`;
const call =
  (name: string) =>
  (...operands: string[]) =>
    `${name}(${operands.join(", ")})`;
const signedInfix =
  (type: string, operator: string): Shape =>
  (a, b) =>
    `((${type})${a} ${operator} (${type})${b})`;

export const NUMERIC_OPERATIONS = new Map<number, Operation>();
function define(
  opcode: number,
  operands: readonly NumericType[],
  result: NumericType,
  c: Operation["c"],
  traps?: true,
) {
  NUMERIC_OPERATIONS.set(opcode, { operands, result, c, ...(traps && { traps }) });
}

for (const [type, signed, compare, count, arithmetic] of [
  ["i32", "s32", 0x45, 0x67, 0x6a],
  ["i64", "s64", 0x50, 0x79, 0x7c],
] as const) {
  const two = [type, type] as const;
  const bits = type === "i32" ? 31 : 63;
  define(compare, [type], "i32", (a) => `(u32)(${a} == 0)`);
  const comparisons = ["==", "!=", "<s", "<", ">s", ">", "<=s", "<=", ">=s", ">="];
  comparisons.forEach((operator, i) => {
    const c = operator.endsWith("s") ? signedInfix(signed, operator.slice(0, -1)) : infix(operator);
    define(compare + 1 + i, two, "i32", (a, b) => `(u32)${c(a!, b!)}`);
  });
  ["clz", "ctz", "popcnt"].forEach((name, i) => define(count + i, [type], type, call(`${type}_${name}`)));
  ["+", "-", "*"].forEach((operator, i) => define(arithmetic + i, two, type, infix(operator) as Operation["c"]));
  ["div_s", "div_u", "rem_s", "rem_u"].forEach((name, i) =>
    define(arithmetic + 3 + i, two, type, call(`${type}_${name}`), true),
  );
  ["&", "|", "^"].forEach((operator, i) => define(arithmetic + 7 + i, two, type, infix(operator) as Operation["c"]));
  define(arithmetic + 10, two, type, (a, b) => `(${a} << (${b} & ${bits}))`);
  define(
    arithmetic + 11,
    two,
    type,
    (a, b) => `(${type === "i32" ? "u32" : "u64"})((${signed})${a} >> (${b} & ${bits}))`,
  );
  define(arithmetic + 12, two, type, (a, b) => `(${a} >> (${b} & ${bits}))`);
  ["rotl", "rotr"].forEach((name, i) => define(arithmetic + 13 + i, two, type, call(`${type}_${name}`)));
}

for (const [type, compare, unary, binary, suffix] of [
  ["f32", 0x5b, 0x8b, 0x92, "f"],
  ["f64", 0x61, 0x99, 0xa0, ""],
] as const) {
  const two = [type, type] as const;
  ["==", "!=", "<", ">", "<=", ">="].forEach((operator, i) =>
    define(compare + i, two, "i32", (a, b) => `(u32)(${a} ${operator} ${b})`),
  );
  const builtin = (name: string) => call(`__builtin_${name}${suffix}`);
  [builtin("fabs"), (a: string) => `(-${a})`, builtin("ceil"), builtin("floor"), builtin("trunc")].forEach((c, i) =>
    define(unary + i, [type], type, c as Operation["c"]),
  );
  define(unary + 5, [type], type, builtin("rint"));
  define(unary + 6, [type], type, builtin("sqrt"));
  ["+", "-", "*", "/"].forEach((operator, i) => define(binary + i, two, type, infix(operator) as Operation["c"]));
  ["min", "max"].forEach((name, i) => define(binary + 4 + i, two, type, call(`${type}_${name}`)));
  define(binary + 6, two, type, builtin("copysign"));
}

define(0xa7, ["i64"], "i32", (a) => `(u32)${a}`);
define(0xac, ["i32"], "i64", (a) => `(u64)(s64)(s32)${a}`);
define(0xad, ["i32"], "i64", (a) => `(u64)(u32)${a}`);
define(0xb6, ["f64"], "f32", (a) => `(f32)${a}`);
define(0xbb, ["f32"], "f64", (a) => `(f64)${a}`);
for (const [to, trunc, convert, reinterpret] of [
  ["i32", 0xa8, 0xb2, 0xbc],
  ["i64", 0xae, 0xb4, 0xbd],
] as const) {
  const letter = to === "i32" ? "32" : "64";
  (["f32", "f64"] as const).forEach((from, f) =>
    ["s", "u"].forEach((sign, s) => {
      define(trunc + 2 * f + s, [from], to, call(`${to}_trunc_${from}_${sign}`), true);
      define(convert + 5 * f + s, [to], from, (a) => `(${from})(${sign}${letter})${a}`);
      // The saturating ones follow the prefix 0xfc.
      const saturating = (to === "i32" ? 0 : 4) + 2 * f + s;
      define(0xfc00 + saturating, [from], to, call(`${to}_trunc_sat_${from}_${sign}`));
    }),
  );
  const float = to === "i32" ? "f32" : "f64";
  define(reinterpret, [float], to, call(`${to}_reinterpret_${float}`));
  define(reinterpret + 2, [to], float, call(`${float}_reinterpret_${to}`));
}
[8, 16].forEach((width, i) => {
  define(0xc0 + i, ["i32"], "i32", (a) => `(u32)(s32)(s${width})${a}`);
  define(0xc2 + i, ["i64"], "i64", (a) => `(u64)(s64)(s${width})${a}`);
});
define(0xc4, ["i64"], "i64", (a) => `(u64)(s64)(s32)${a}`);

export const MEMORY_OPERATIONS: Readonly<Record<number, MemoryOperation>> = Object.fromEntries(
  (
    [
      ["i32", "u32"],
      ["i64", "u64"],
      ["f32", "f32"],
      ["f64", "f64"],
      ["i32", "s8"],
      ["i32", "u8"],
      ["i32", "s16"],
      ["i32", "u16"],
      ["i64", "s8"],
      ["i64", "u8"],
      ["i64", "s16"],
      ["i64", "u16"],
      ["i64", "s32"],
      ["i64", "u32"],
      ["i32", "u32", true],
      ["i64", "u64", true],
      ["f32", "f32", true],
      ["f64", "f64", true],
      ["i32", "u8", true],
      ["i32", "u16", true],
      ["i64", "u8", true],
      ["i64", "u16", true],
      ["i64", "u32", true],
    ] as const
  ).map(([type, stored, store], i) => [0x28 + i, { type, stored, ...(store && { store }) }]),
);
