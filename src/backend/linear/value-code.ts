// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Encoding and decoding of `JSValue`s, as `JS_MKPTR` and `JS_VALUE_GET_PTR` do it.

import type { Instr } from "../../wasm/model/instructions.js";
import { JS_NULL, jsValue } from "../../shared/contracts/quickjs-layout.js";
import { get, i32, i64, op, tee } from "./emit.js";

/** `[address] -> [jsvalue]`; a nullable address goes through an i32 scratch local. */
export function boxAddress(tag: number, nullable?: { readonly scratch: number }): Instr[] {
  const tagged = [op("i64.extend_i32_u"), i64(jsValue(tag, 0)), op("i64.or")];
  if (!nullable) return tagged;
  return [tee(nullable.scratch), ...tagged, i64(JS_NULL), get(nullable.scratch), op("select")];
}
/** `[jsvalue] -> [address]`: the low word. */
export const unboxAddress = (): Instr[] => [op("i32.wrap_i64")];

/** `JS_TAG_INT` is zero, so a small integer is its own payload. */
export const boxInteger = (): Instr[] => [op("i64.extend_i32_u")];
export const unboxInteger = (): Instr[] => [op("i32.wrap_i64")];

/** `[jsvalue] -> [i32]`. */
export const isInteger = (): Instr[] => [i64(1n << 32n), op("i64.lt_u")];
export const isNull = (): Instr[] => [i64(JS_NULL), op("i64.eq")];

/** `[jsvalue] -> [i32]`: the tag lies in `[first, last]`. */
export function hasTag(first: number, last = first): Instr[] {
  const tag = [i64(32n), op("i64.shr_u"), op("i32.wrap_i64")];
  if (first === last) return [...tag, i32(first), op("i32.eq")];
  return [...tag, i32(first), op("i32.sub"), i32(last - first), op("i32.le_u")];
}
