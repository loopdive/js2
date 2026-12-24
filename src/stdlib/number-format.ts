// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Self-hosted number-format builtins (#3305 — parse/format family, following
 * the #3141 Math pilot and the #3256 string Tier-1).
 *
 * Ordinary TS source in the IR-claimable subset, compiled through the
 * compiler's own pipeline (`src/codegen/stdlib-selfhost.ts`) and registered
 * where the hand-emitted `Instr[]` bodies used to be pushed
 * (`emitNativeNumberFormat`, native/standalone modes only — JS-host mode
 * keeps the `number_*` env imports).
 *
 * DIALECT NOTES (beyond the #3141/#3256 headers):
 *   - Digit extraction is pure f64 arithmetic (`Math.floor` lowers to the
 *     `f64.floor` intrinsic — the #1371 whitelist — no funcMap dependency).
 *   - Output is built into a scratch i16 buffer through the `__nfd_*`
 *     micro-kernel callees (f64-ABI wrappers over the `$__str_data` array —
 *     see number-format-selfhost.ts). `__nfd_fin` copies its first units into
 *     a tight `$NativeString` exactly like the retained `__num_fmt_finalize`.
 *   - String LITERALS ("NaN"/"Infinity"/"0") lower via the driver's
 *     emitStringConst (#3256); the legacy `(f64, f64) -> externref` ABI is
 *     preserved by a 4-instr thunk that `extern.convert_any`s the result.
 *   - Non-finite guards use the pilot conventions: `x !== x` for NaN and
 *     magnitude compares against ±MAX_VALUE for ±Infinity.
 *
 * The def is built per-compilation (NO memoKey): the `__nfd_*` callee sigs
 * carry the ctx-bound `$__str_data` typeIdx (the #3161 typed-def rule).
 */

import type { SelfHostedFuncDef } from "../frontend/builtins/contracts.js";
import { irVal, type IrType } from "../ir/core/types.js";

const F64: IrType = irVal({ kind: "f64" });
const STR: IrType = { kind: "string" };

type Sig = { params: readonly IrType[]; returnType: IrType | null };

/**
 * `Number.prototype.toString(radix)` for a radix other than 10 (§6.1.6.1.20, whose digits are up to the engine), with
 * the digits V8 prints (`DoubleToRadixCString`; `tests/issue-7653-radix-digits.test.ts` compares them):
 *   - Fraction: digits until the rest is below half the distance to the next double (`delta`), the last one rounded to
 *     even; a carry may reach the whole part.
 *   - Whole part: `0` for each digit past the first 53 bits. One more digit may be left above 2^53 - 1, whose remainder
 *     is taken in two halves so that no product rounds.
 *
 * A whole number up to 2^53 - 1 has a short path of its own, because `String(integer)` takes it.
 *
 * `buf` holds digit values until the last loop turns them into code units: the whole part from `sign`, the fraction
 * from 60, moved down behind the point. A number with a fraction is below 2^53, so its whole part ends before 60. From
 * 1e-30 up, its fraction has at most 100 zeros and 53 digits: 256 units. 1,300 fit any other: 1,024 whole digits, or
 * 1,074 zeros and 53 digits.
 */
const TOSTRING_RADIX_SOURCE = `
export function __sh_num_toString_radix(value: number, radix: number): string {
  if (value !== value) { return "NaN"; }
  if (value > 1.7976931348623157e308) { return "Infinity"; }
  if (value < -1.7976931348623157e308) { return "-Infinity"; }
  if (value === 0) { return "0"; }
  let sign: number = 0;
  let abs: number = value;
  if (value < 0) {
    sign = 1;
    abs = 0 - value;
  }
  let r: number = Math.floor(radix);
  let whole: number = Math.floor(abs);
  let frac: number = abs - whole;
  if (frac === 0 && whole <= 9007199254740991) {
    let count: number = sign;
    let rest: number = whole;
    while (rest > 0) {
      rest = Math.floor(rest / r);
      count = count + 1;
    }
    let text = __nfd_new(count);
    let at: number = count - 1;
    while (at >= sign) {
      let left: number = Math.floor(whole / r);
      let unit: number = whole - left * r;
      let code: number = 48 + unit;
      if (unit >= 10) { code = 87 + unit; }
      __nfd_set(text, at, code);
      whole = left;
      at = at - 1;
    }
    if (sign > 0) { __nfd_set(text, 0, 45); }
    return __nfd_fin(text, count);
  }
  let size: number = 256;
  if (whole > 9007199254740991 || abs < 1e-30) { size = 1300; }
  let buf = __nfd_new(size);
  let places: number = 0;
  if (frac > 0) {
    let top: number = 1;
    while (top * 2 <= abs) { top = top * 2; }
    while (top > abs) { top = top / 2; }
    let delta: number = top * 1.1102230246251565e-16;
    if (delta === 0) { delta = 5e-324; }
    while (frac >= delta) {
      frac = frac * r;
      delta = delta * r;
      let place: number = Math.floor(frac);
      frac = frac - place;
      let up: boolean = frac > 0.5;
      if (frac === 0.5) { up = place - Math.floor(place / 2) * 2 === 1; }
      if (up && frac + delta > 1) {
        frac = 0;
        place = place + 1;
        while (place === r && places > 0) {
          places = places - 1;
          place = __nfd_get(buf, 60 + places) + 1;
        }
      }
      if (place === r) {
        whole = whole + 1;
      } else {
        __nfd_set(buf, 60 + places, place);
        places = places + 1;
      }
    }
  }
  let zeros: number = 0;
  while (whole / r >= 9007199254740992) {
    whole = whole / r;
    zeros = zeros + 1;
  }
  let len: number = sign;
  let last: number = -1;
  if (whole > 9007199254740991) {
    let q: number = Math.floor(whole / r);
    let high: number = Math.floor(q / 67108864) * 67108864;
    last = whole - high * r - (q - high) * r;
    if (last < 0) { last = last + r; }
    if (last >= r) { last = last - r; }
    whole = (whole - last) / r;
  }
  let t: number = whole;
  while (t >= r) {
    t = Math.floor(t / r);
    len = len + 1;
  }
  let p: number = len;
  while (p >= sign) {
    let q: number = Math.floor(whole / r);
    __nfd_set(buf, p, whole - q * r);
    whole = q;
    p = p - 1;
  }
  len = len + 1;
  if (last >= 0) {
    __nfd_set(buf, len, last);
    len = len + 1;
  }
  let end: number = len + zeros;
  if (places > 0) {
    end = end + 1;
    let k: number = 0;
    while (k < places) {
      __nfd_set(buf, end, __nfd_get(buf, 60 + k));
      end = end + 1;
      k = k + 1;
    }
  }
  p = sign;
  while (p < end) {
    let digit: number = __nfd_get(buf, p);
    if (digit < 10) { __nfd_set(buf, p, 48 + digit); } else { __nfd_set(buf, p, 87 + digit); }
    p = p + 1;
  }
  if (places > 0) { __nfd_set(buf, len, 46); }
  if (sign > 0) { __nfd_set(buf, 0, 45); }
  return __nfd_fin(buf, end);
}
`;

/**
 * Build the toString(radix) def against the live ctx's buffer array type
 * (`bufRef` = `(ref null $__str_data)` — ctx-bound, hence no memoKey).
 */
export function numToStringRadixDef(bufRef: IrType): SelfHostedFuncDef {
  const calleeTypes = new Map<string, Sig>([
    ["__nfd_new", { params: [F64], returnType: bufRef }],
    ["__nfd_get", { params: [bufRef, F64], returnType: F64 }],
    ["__nfd_set", { params: [bufRef, F64, F64], returnType: null }],
    ["__nfd_fin", { params: [bufRef, F64], returnType: STR }],
  ]);
  return {
    name: "__sh_num_toString_radix",
    source: TOSTRING_RADIX_SOURCE,
    paramTypes: [F64, F64],
    returnType: STR,
    calleeTypes,
  };
}
