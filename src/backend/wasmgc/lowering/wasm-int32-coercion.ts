// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { INTEGER_BIAS } from "../../../shared/contracts/integer-bias.js";
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedCode } from "../../../wasm/physical/packed-code.js";

/** Keep the input in f64. Only the biased word and exponent need integer storage. */
export interface WasmInt32CoercionScratch {
  readonly input: number;
  readonly exponent: number;
  readonly sign: number;
}

/**
 * Consume one f64 and leave the exact low-32-bit ECMAScript integer pattern.
 *
 * `ToInt32` and `ToUint32` differ only in how this i32 pattern is interpreted
 * afterwards. The low word of `number + INTEGER_BIAS`, converted back, equals the number exactly where the number is an
 * int32, and is then the answer: that needs no truncation, whose range an engine has to check (#9412).
 *
 * Any other number is truncated. Below 2**31 the truncated value fits an i32, which engines convert to
 * several times faster than to an i64, and below 2**63 an i64, whose low word is the
 * answer. From there on the bits of the IEEE-754 significand are shifted into place;
 * NaN and the infinities have the greatest exponent and give 0.
 */
export function emitWasmInt32Coercion(out: LoweredInstr[], scratch: WasmInt32CoercionScratch): void {
  if (replaceInt32Producer(out)) return;
  const { input, exponent, sign } = scratch;
  const biased = sign;
  const word: NeutralInstr[] = [{ op: "local.get", index: biased }, { op: "i32.wrap_i64" }];
  // Turning arbitrary bits back into a number must guard against tagged NaNs on Linear Memory.
  // Read bits only on a miss and keep the original number for comparison and truncation.
  const number: NeutralInstr = { op: "local.get", index: input };
  const bits: NeutralInstr[] = [number, { op: "i64.reinterpret_f64" }];
  // ((significand << (exponent - 52)) ^ sign) - sign, with a sign of 0 or -1
  const shifted: NeutralInstr[] = [
    ...bits,
    { op: "i64.const", value: 0xfffffffffffffn },
    { op: "i64.and" },
    { op: "i64.const", value: 0x10000000000000n },
    { op: "i64.or" },
    { op: "local.get", index: exponent },
    { op: "i64.const", value: 1023n + 52n },
    { op: "i64.sub" },
    { op: "i64.shl" },
    ...bits,
    { op: "i64.const", value: 63n },
    { op: "i64.shr_s" },
    { op: "local.tee", index: sign },
    { op: "i64.xor" },
    { op: "local.get", index: sign },
    { op: "i64.sub" },
    { op: "i32.wrap_i64" },
  ];
  const either = (then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then,
    else: otherwise,
  });
  /** The i32 of `below` for a number below 2**power, and that of `others` for any other one. */
  const choice = (power: bigint, below: NeutralInstr[], others: NeutralInstr[]): NeutralInstr[] => [
    { op: "local.get", index: exponent },
    { op: "i64.const", value: 1023n + power },
    { op: "i64.lt_u" },
    either(below, others),
  ];
  const truncated: NeutralInstr[] = [
    ...bits,
    { op: "i64.const", value: 52n },
    { op: "i64.shr_u" },
    { op: "i64.const", value: 0x7ffn },
    { op: "i64.and" },
    { op: "local.set", index: exponent },
    ...choice(
      31n,
      [number, { op: "i32.trunc_f64_s" }],
      choice(
        63n,
        [number, { op: "i64.trunc_f64_s" }, { op: "i32.wrap_i64" }],
        choice(84n, shifted, [{ op: "i32.const", value: 0 }]),
      ),
    ),
  ];
  out.push(
    { op: "local.tee", index: input },
    { op: "f64.const", value: INTEGER_BIAS },
    { op: "f64.add" },
    { op: "i64.reinterpret_f64" },
    { op: "local.set", index: biased },
    ...word,
    { op: "f64.convert_i32_s" },
    number,
    { op: "f64.eq" },
    either(word, truncated),
  );
}

/** The last row of the {@link emitWasmInt32Coercion} that starts at the row `start` of a list that ends before `end`. */
export function int32CoercionEnd(code: PackedCode, start: number, end: number): number | undefined {
  const last = start + 10;
  if (last >= end || !code.is(start, "local.tee") || !code.is(start + 1, "f64.const")) return;
  if (code.operand(start + 1, 0) !== INTEGER_BIAS || !code.is(start + 4, "local.set")) return;
  return code.is(start + 2, "f64.add") &&
    code.is(start + 3, "i64.reinterpret_f64") &&
    code.is(start + 5, "local.get", code.word(start + 4, 0)) &&
    code.is(start + 6, "i32.wrap_i64") &&
    code.is(start + 7, "f64.convert_i32_s") &&
    code.is(start + 8, "local.get", code.word(start, 0)) &&
    code.is(start + 9, "f64.eq") &&
    code.is(last, "if")
    ? last
    : undefined;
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
