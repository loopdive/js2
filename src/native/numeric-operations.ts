// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The number instructions of WebAssembly as LLVM instructions. Where LLVM leaves a case undefined that WebAssembly
// defines (a division by zero, a number too large for an integer), a function of the library tests for it.

import type { NumericType } from "./decode-module.js";
import { define, intrinsic, RARELY, trap } from "./llvm-library.js";

export const LLVM_NUMBERS = { i32: "i32", i64: "i64", f32: "float", f64: "double", v128: "<16 x i8>" } as const;

export interface Operation {
  readonly operands: readonly NumericType[];
  readonly result: NumericType;
  /** One LLVM instruction. */
  readonly text: (...operands: string[]) => string;
  /** The instruction gives an `i1` that stands for the `i32` 0 or 1. */
  readonly test?: true;
}
export interface MemoryOperation {
  readonly type: NumericType;
  /** What lies in memory, where it is not the value itself, and how it becomes the value. */
  readonly stored?: string;
  readonly extend?: "sext" | "zext";
  readonly store?: true;
}

export const NUMERIC_OPERATIONS = new Map<number, Operation>();
type Text = Operation["text"];
const add = (opcode: number, operands: readonly NumericType[], result: NumericType, text: Text, test?: true): void => {
  NUMERIC_OPERATIONS.set(opcode, { operands, result, text, ...(test && { test }) });
};
const call =
  (result: string, name: string, ...types: string[]): Text =>
  (...operands) =>
    `call ${result} @${name}(${operands.map((operand, i) => `${types[i]} ${operand}`).join(", ")})`;

for (const [type, compare, count, arithmetic] of [
  ["i32", 0x45, 0x67, 0x6a],
  ["i64", 0x50, 0x79, 0x7c],
] as const) {
  const two = [type, type] as const;
  const bits = type === "i32" ? 32 : 64;
  const infix =
    (name: string): Text =>
    (a, b) =>
      `${name} ${type} ${a}, ${b}`;
  add(compare, [type], "i32", (a) => `icmp eq ${type} ${a}, 0`, true);
  ["eq", "ne", "slt", "ult", "sgt", "ugt", "sle", "ule", "sge", "uge"].forEach((condition, i) =>
    add(compare + 1 + i, two, "i32", infix(`icmp ${condition}`), true),
  );
  ["ctlz", "cttz"].forEach((name, i) =>
    add(count + i, [type], type, (a) => intrinsic(`llvm.${name}.${type}`, type, `${type} ${a}`, "i1 false")),
  );
  add(count + 2, [type], type, (a) => intrinsic(`llvm.ctpop.${type}`, type, `${type} ${a}`));
  ["add", "sub", "mul"].forEach((name, i) => add(arithmetic + i, two, type, infix(name)));
  ["div", "rem"].forEach((name, i) => {
    const divides = name === "div";
    const refuse = ["%zero = icmp eq " + `${type} %b, 0`, `br i1 %zero, label %stop, label %go, ${RARELY}`];
    const stop = ["stop:", ...trap("integer divide by zero"), "go:"];
    define(`${type}_${name}_u`, type, two, [...refuse, ...stop, `%r = u${name} ${type} %a, %b`, `ret ${type} %r`]);
    // The smallest number divided by -1: too large as a quotient, 0 as a remainder.
    const least = -(1n << BigInt(bits - 1));
    define(`${type}_${name}_s`, type, two, [
      ...refuse,
      ...stop,
      `%minus = icmp eq ${type} %b, -1`,
      ...(divides
        ? [
            `%least = icmp eq ${type} %a, ${least}`,
            "%over = and i1 %minus, %least",
            `br i1 %over, label %large, label %fits, ${RARELY}`,
            "large:",
            ...trap("integer overflow"),
          ]
        : [`br i1 %minus, label %none, label %fits, ${RARELY}`, "none:", `ret ${type} 0`]),
      "fits:",
      `%r = s${name} ${type} %a, %b`,
      `ret ${type} %r`,
    ]);
    ["s", "u"].forEach((sign, k) =>
      add(arithmetic + 3 + 2 * i + k, two, type, call(type, `${type}_${name}_${sign}`, type, type)),
    );
  });
  ["and", "or", "xor"].forEach((name, i) => add(arithmetic + 7 + i, two, type, infix(name)));
  ["shl", "ashr", "lshr"].forEach((name, i) => {
    define(`${type}_${name}`, type, two, [
      `%n = and ${type} %b, ${bits - 1}`,
      `%r = ${name} ${type} %a, %n`,
      `ret ${type} %r`,
    ]);
    add(arithmetic + 10 + i, two, type, (a, b) =>
      b!.startsWith("%")
        ? `call ${type} @${type}_${name}(${type} ${a}, ${type} ${b})`
        : `${name} ${type} ${a}, ${BigInt(b!) & BigInt(bits - 1)}`,
    );
  });
  ["fshl", "fshr"].forEach((name, i) =>
    add(arithmetic + 13 + i, two, type, (a, b) =>
      intrinsic(`llvm.${name}.${type}`, type, `${type} ${a}`, `${type} ${a}`, `${type} ${b}`),
    ),
  );
}

for (const [type, llvm, bits, compare, unary, binary] of [
  ["f32", "float", "i32", 0x5b, 0x8b, 0x92],
  ["f64", "double", "i64", 0x61, 0x99, 0xa0],
] as const) {
  const two = [type, type] as const;
  const infix =
    (name: string): Text =>
    (a, b) =>
      `${name} ${llvm} ${a}, ${b}`;
  const own =
    (name: string): Text =>
    (...operands) =>
      intrinsic(`llvm.${name}.${type}`, llvm, ...operands.map((operand) => `${llvm} ${operand}`));
  ["oeq", "une", "olt", "ogt", "ole", "oge"].forEach((condition, i) =>
    add(compare + i, two, "i32", infix(`fcmp ${condition}`), true),
  );
  const alone: Text[] = [
    own("fabs"),
    (a) => `fneg ${llvm} ${a}`,
    ...["ceil", "floor", "trunc", "rint", "sqrt"].map(own),
  ];
  alone.forEach((text, i) => add(unary + i, [type], type, text));
  ["fadd", "fsub", "fmul", "fdiv"].forEach((name, i) => add(binary + i, two, type, infix(name)));
  // Not a number wins, and -0 is less than 0.
  ["min", "max"].forEach((name, i) => {
    define(
      `${type}_${name}`,
      llvm,
      [llvm, llvm],
      [
        `%unordered = fcmp uno ${llvm} %a, %b`,
        `br i1 %unordered, label %nan, label %numbers, ${RARELY}`,
        "nan:",
        `%sum = fadd ${llvm} %a, %b`,
        `ret ${llvm} %sum`,
        "numbers:",
        `%x = bitcast ${llvm} %a to ${bits}`,
        `%y = bitcast ${llvm} %b to ${bits}`,
        `%signs = ${name === "min" ? "or" : "and"} ${bits} %x, %y`,
        `%same = bitcast ${bits} %signs to ${llvm}`,
        `%equal = fcmp oeq ${llvm} %a, %b`,
        `%first = fcmp ${name === "min" ? "olt" : "ogt"} ${llvm} %a, %b`,
        `%other = select i1 %first, ${llvm} %a, ${llvm} %b`,
        `%r = select i1 %equal, ${llvm} %same, ${llvm} %other`,
        `ret ${llvm} %r`,
      ],
    );
    add(binary + 4 + i, two, type, call(llvm, `${type}_${name}`, llvm, llvm));
  });
  add(binary + 6, two, type, own("copysign"));
}

const convert =
  (instruction: string, from: string, to: string): Text =>
  (a) =>
    `${instruction} ${from} ${a} to ${to}`;
add(0xa7, ["i64"], "i32", convert("trunc", "i64", "i32"));
add(0xac, ["i32"], "i64", convert("sext", "i32", "i64"));
add(0xad, ["i32"], "i64", convert("zext", "i32", "i64"));
add(0xb6, ["f64"], "f32", convert("fptrunc", "double", "float"));
add(0xbb, ["f32"], "f64", convert("fpext", "float", "double"));

/** The numbers between these two, both outside, have an integer part that fits. */
const BOUNDS: Readonly<Record<string, readonly [least: number, most: number]>> = {
  // A float next to -2^31 is further away than 1, so the smallest integer itself is the bound there.
  i32_f32_s: [-(2 ** 31) - 256, 2 ** 31],
  i32_f32_u: [-1, 2 ** 32],
  i32_f64_s: [-(2 ** 31) - 1, 2 ** 31],
  i32_f64_u: [-1, 2 ** 32],
  i64_f32_s: [-(2 ** 63) - 2 ** 40, 2 ** 63],
  i64_f32_u: [-1, 2 ** 64],
  i64_f64_s: [-(2 ** 63) - 2 ** 11, 2 ** 63],
  i64_f64_u: [-1, 2 ** 64],
};
for (const [to, trunc, from, reinterpret] of [
  ["i32", 0xa8, 0xb2, 0xbc],
  ["i64", 0xae, 0xb4, 0xbd],
] as const) {
  (["f32", "f64"] as const).forEach((float, f) =>
    (["s", "u"] as const).forEach((sign, s) => {
      const llvm = LLVM_NUMBERS[float];
      const [least, most] = BOUNDS[`${to}_${float}_${sign}`]!;
      const inside = [
        `%above = fcmp ogt ${llvm} %a, ${doubleBits(least)}`,
        `%below = fcmp olt ${llvm} %a, ${doubleBits(most)}`,
        "%inside = and i1 %above, %below",
        "%outside = xor i1 %inside, true",
        `br i1 %outside, label %stop, label %go, ${RARELY}`,
        "stop:",
        `%unordered = fcmp uno ${llvm} %a, %a`,
      ];
      const convertInside = ["go:", `%r = fpto${sign}i ${llvm} %a to ${to}`, `ret ${to} %r`];
      const name = define(
        `${to}_trunc_${float}_${sign}`,
        to,
        [llvm],
        [
          ...inside,
          "br i1 %unordered, label %nan, label %large",
          "nan:",
          ...trap("invalid conversion to integer"),
          "large:",
          ...trap("integer overflow"),
          ...convertInside,
        ],
      );
      // LLVM's own saturating conversion takes longer on x86 for the numbers that fit, which are nearly all.
      const bits = to === "i32" ? 32n : 64n;
      const [smallest, largest] = sign === "s" ? [-(1n << (bits - 1n)), (1n << (bits - 1n)) - 1n] : [0n, -1n];
      const saturating = define(
        `${to}_trunc_sat_${float}_${sign}`,
        to,
        [llvm],
        [
          ...inside,
          `%negative = fcmp olt ${llvm} %a, 0.0`,
          `%nearest = select i1 %negative, ${to} ${smallest}, ${to} ${largest}`,
          `%outer = select i1 %unordered, ${to} 0, ${to} %nearest`,
          `ret ${to} %outer`,
          ...convertInside,
        ],
      );
      add(trunc + 2 * f + s, [float], to, call(to, name, llvm));
      add(from + 5 * f + s, [to], float, convert(`${sign}itofp`, to, llvm));
      // The saturating ones follow the prefix 0xfc.
      add(0xfc00 + (to === "i32" ? 0 : 4) + 2 * f + s, [float], to, call(to, saturating, llvm));
    }),
  );
  const float = to === "i32" ? "f32" : "f64";
  add(reinterpret, [float], to, convert("bitcast", LLVM_NUMBERS[float], to));
  add(reinterpret + 2, [to], float, convert("bitcast", to, LLVM_NUMBERS[float]));
}
for (const [opcode, type, width] of [
  [0xc0, "i32", 8],
  [0xc1, "i32", 16],
  [0xc2, "i64", 8],
  [0xc3, "i64", 16],
  [0xc4, "i64", 32],
] as const) {
  const name = define(
    `${type}_extend${width}`,
    type,
    [type],
    [`%low = trunc ${type} %a to i${width}`, `%r = sext i${width} %low to ${type}`, `ret ${type} %r`],
  );
  add(opcode, [type], type, call(type, name, type));
}

/** LLVM writes the bits of a number as those of a double, also for a float. */
export function doubleBits(value: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return `0x${view.getBigUint64(0).toString(16).toUpperCase().padStart(16, "0")}`;
}

const FULL: readonly NumericType[] = ["i32", "i64", "f32", "f64"];
const part = (type: NumericType, stored: string, extend: "sext" | "zext"): MemoryOperation => ({
  type,
  stored,
  extend,
});
export const MEMORY_OPERATIONS: Readonly<Record<number, MemoryOperation>> = Object.fromEntries(
  [
    ...FULL.map((type): MemoryOperation => ({ type })),
    ...(["i8", "i16"] as const).flatMap((stored) => [part("i32", stored, "sext"), part("i32", stored, "zext")]),
    ...(["i8", "i16", "i32"] as const).flatMap((stored) => [part("i64", stored, "sext"), part("i64", stored, "zext")]),
    ...FULL.map((type): MemoryOperation => ({ type, store: true })),
    ...(["i8", "i16"] as const).map((stored): MemoryOperation => ({ type: "i32", stored, store: true })),
    ...(["i8", "i16", "i32"] as const).map((stored): MemoryOperation => ({ type: "i64", stored, store: true })),
  ].map((operation, i) => [0x28 + i, operation]),
);
