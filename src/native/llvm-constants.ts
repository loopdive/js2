// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Types and constants in LLVM's text form, the constants bit for bit.

import type { NumericType, ValueType } from "./decode-module.js";

export const LLVM_NUMBERS = { i32: "i32", i64: "i64", f32: "float", f64: "double", v128: "<16 x i8>" } as const;
export const LLVM_TYPES: Readonly<Record<ValueType, string>> = {
  ...LLVM_NUMBERS,
  funcref: "%function_ref",
  externref: "i64",
  exnref: "%exception",
};

export const zero = (type: ValueType): string =>
  type === "i32" || type === "i64" || type === "externref" ? "0" : "zeroinitializer";

/** A constant with exactly these bits. */
export function number(type: NumericType, bits: bigint): string {
  switch (type) {
    case "i32":
      return String(BigInt.asIntN(32, bits));
    case "i64":
      return String(BigInt.asIntN(64, bits));
    case "f64":
      return `0x${bits.toString(16).toUpperCase().padStart(16, "0")}`;
    case "f32":
      return float(bits);
    case "v128":
      return `<${Array.from({ length: 16 }, (_, i) => `i8 ${BigInt.asIntN(8, bits >> BigInt(8 * i))}`).join(", ")}>`;
  }
}

function float(bits: bigint): string {
  const exponent = (bits >> 23n) & 255n;
  if (exponent === 255n) {
    // Infinite or not a number: the bits of the fraction move along unchanged.
    const wide = ((bits >> 31n) << 63n) | (2047n << 52n) | ((bits & 0x7fffffn) << 29n);
    return number("f64", wide);
  }
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, Number(bits));
  return doubleBits(view.getFloat32(0));
}

/** LLVM writes the bits of a number as those of a double, also for a float. */
export function doubleBits(value: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return `0x${view.getBigUint64(0).toString(16).toUpperCase().padStart(16, "0")}`;
}
