// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LoweredInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";

/** Reusable i64 locals supplied by integer coercion callers. */
export interface WasmInt32CoercionScratch {
  readonly bits: number;
  readonly exponent: number;
  readonly significand: number;
  readonly magnitude: number;
}

/**
 * Consume one f64 and leave the exact low-32-bit ECMAScript integer pattern.
 * ToInt32 and ToUint32 differ only in how this pattern is interpreted.
 * Truncation to i64 is exact inside the signed range. Outside it, each
 * representable integer is the significand shifted left by at least 11.
 */
export function emitWasmInt32Coercion(out: LoweredInstr[], scratch: WasmInt32CoercionScratch): void {
  const blockType = { kind: "val", type: { kind: "i32" } } as const;
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  out.push(
    { op: "i64.reinterpret_f64" },
    { op: "local.tee", index: scratch.bits },
    { op: "f64.reinterpret_i64" },
    { op: "f64.abs" },
    { op: "f64.const", value: 2 ** 63 },
    { op: "f64.lt" },
    {
      op: "if",
      blockType,
      then: [get(scratch.bits), { op: "f64.reinterpret_i64" }, { op: "i64.trunc_sat_f64_s" }, { op: "i32.wrap_i64" }],
      else: [
        get(scratch.bits),
        { op: "i64.const", value: 52n },
        { op: "i64.shr_u" },
        { op: "i64.const", value: 0x7ffn },
        { op: "i64.and" },
        { op: "i64.const", value: 1023n },
        { op: "i64.sub" },
        { op: "local.tee", index: scratch.exponent },
        { op: "i64.const", value: 84n },
        { op: "i64.ge_u" },
        {
          op: "if",
          blockType,
          // Infinity, NaN and integers with at least 32 trailing zero bits.
          then: [{ op: "i32.const", value: 0 }],
          else: [
            // Sign, exponent and the implicit leading bit cannot contribute to the low word here.
            get(scratch.bits),
            get(scratch.exponent),
            { op: "i64.const", value: 52n },
            { op: "i64.sub" },
            { op: "i64.shl" },
            { op: "local.set", index: scratch.magnitude },
            get(scratch.bits),
            { op: "i64.const", value: 0n },
            { op: "i64.lt_s" },
            {
              op: "if",
              blockType,
              then: [{ op: "i32.const", value: 0 }, get(scratch.magnitude), { op: "i32.wrap_i64" }, { op: "i32.sub" }],
              else: [get(scratch.magnitude), { op: "i32.wrap_i64" }],
            },
          ],
        },
      ],
    },
  );
}

/** Consume one f64 and leave the exact Number result of `Math.clz32`. */
export function emitWasmMathClz32(out: LoweredInstr[], scratch: WasmInt32CoercionScratch): void {
  emitWasmInt32Coercion(out, scratch);
  out.push({ op: "i32.clz" }, { op: "f64.convert_i32_s" });
}

/** Consume two f64s and leave the exact Number result of `Math.imul`. */
export function emitWasmMathImul(out: LoweredInstr[], scratch: WasmInt32CoercionScratch, rhsLocal: number): void {
  emitWasmInt32Coercion(out, scratch);
  out.push({ op: "local.set", index: rhsLocal });
  emitWasmInt32Coercion(out, scratch);
  out.push({ op: "local.get", index: rhsLocal }, { op: "i32.mul" }, { op: "f64.convert_i32_s" });
}
