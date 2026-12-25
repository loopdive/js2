// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { INTEGER_BIAS } from "../../../shared/contracts/integer-bias.js";
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Three reusable i64 locals required by the exact Wasm 32-bit coercion. `exponent` holds the biased sum first. */
export interface WasmInt32CoercionScratch {
  readonly bits: number;
  readonly exponent: number;
  readonly sign: number;
}

/**
 * Consume one f64 and leave the exact low-32-bit ECMAScript integer pattern.
 *
 * `ToInt32` and `ToUint32` differ only in how this i32 pattern is interpreted
 * afterwards. Nearly every number that gets here is an int32 already, which an
 * addition finds out (`INTEGER_BIAS`). Below 2**63 the truncated value of any other
 * one fits an i64, whose low word is the answer. From there on, where that
 * conversion would saturate, the bits of the IEEE-754 significand are shifted into
 * place; NaN and the infinities have the greatest exponent and give 0.
 */
export function emitWasmInt32Coercion(out: LoweredInstr[], scratch: WasmInt32CoercionScratch): void {
  if (replaceInt32Producer(out)) return;
  const { bits, exponent, sign } = scratch;
  const truncated: NeutralInstr[] = [
    { op: "local.get", index: bits },
    { op: "f64.reinterpret_i64" },
    { op: "i64.trunc_sat_f64_s" },
    { op: "i32.wrap_i64" },
  ];
  // ((significand << (exponent - 52)) ^ sign) - sign, with a sign of 0 or -1
  const shifted: NeutralInstr[] = [
    { op: "local.get", index: bits },
    { op: "i64.const", value: 0xfffffffffffffn },
    { op: "i64.and" },
    { op: "i64.const", value: 0x10000000000000n },
    { op: "i64.or" },
    { op: "local.get", index: exponent },
    { op: "i64.const", value: 1023n + 52n },
    { op: "i64.sub" },
    { op: "i64.shl" },
    { op: "local.get", index: bits },
    { op: "i64.const", value: 63n },
    { op: "i64.shr_s" },
    { op: "local.tee", index: sign },
    { op: "i64.xor" },
    { op: "local.get", index: sign },
    { op: "i64.sub" },
    { op: "i32.wrap_i64" },
  ];
  const anyNumber: NeutralInstr[] = [
    { op: "local.get", index: bits },
    { op: "i64.const", value: 52n },
    { op: "i64.shr_u" },
    { op: "i64.const", value: 0x7ffn },
    { op: "i64.and" },
    { op: "local.tee", index: exponent },
    { op: "i64.const", value: 1023n + 63n },
    { op: "i64.lt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: truncated,
      else: [
        { op: "local.get", index: exponent },
        { op: "i64.const", value: 1023n + 84n },
        { op: "i64.lt_u" },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: shifted,
          else: [{ op: "i32.const", value: 0 }],
        },
      ],
    },
  ];
  const biased = exponent;
  out.push(
    { op: "i64.reinterpret_f64" },
    { op: "local.tee", index: bits },
    { op: "f64.reinterpret_i64" },
    { op: "f64.const", value: INTEGER_BIAS },
    { op: "f64.add" },
    { op: "i64.reinterpret_f64" },
    { op: "local.tee", index: biased },
    { op: "i32.wrap_i64" },
    { op: "f64.convert_i32_s" },
    { op: "local.get", index: bits },
    { op: "f64.reinterpret_i64" },
    { op: "f64.eq" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "local.get", index: biased }, { op: "i32.wrap_i64" }],
      else: anyNumber,
    },
  );
}

/** Where `out` has just widened an i32 or pushed a constant, leaves the i32 instead: whether it did. */
function replaceInt32Producer(out: LoweredInstr[]): boolean {
  const last = out.at(-1);
  if (last?.op === "f64.const") out[out.length - 1] = { op: "i32.const", value: last.value | 0 };
  else if (last?.op === "f64.convert_i32_s" || last?.op === "f64.convert_i32_u") out.pop();
  else return false;
  return true;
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
