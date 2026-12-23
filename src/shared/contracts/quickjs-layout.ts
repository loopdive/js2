// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The wasm32 memory layouts of quickjs-ng v0.16.1 (954dc53628e36891f93c359aa60895c2ae3dac6b), the engine ADR-0020 pins.
// The linear backend lays its own values and strings out at these offsets, so that a pointer to one of them can be read
// with the engine's own field offsets. `quickjs.h` and `quickjs.c` of that commit are the source
// of every number here; `scripts/quickjs-artifact/extract-abi.mjs` reads the value encoding out of a built artifact.

/** `JS_TAG_*`: the high word of a NaN-boxed `JSValue`. Negative tags carry a pointer in the low word. */
export const JS_TAG = Object.freeze({
  STRING: -7,
  STRING_ROPE: -6,
  /** `JS_TAG_MODULE` is engine-internal: no JavaScript value carries it. */
  MODULE: -3,
  NULL: 2,
} as const);

/** `JS_MKVAL(tag, payload)` and `JS_MKPTR(tag, pointer)`. */
export const jsValue = (tag: number, payload: number): bigint =>
  BigInt.asIntN(64, (BigInt(tag) << 32n) | BigInt(payload >>> 0));

export const JS_NULL = jsValue(JS_TAG.NULL, 0);

/** `JSMallocBlockHeader`, the eight bytes before every allocation. */
export const BLOCK_HEADER = Object.freeze({ size: 8, blockIndex: 0, refCount: 4 } as const);

/** `JSString`, whose characters or `JSStringSlice` follow it. */
export const JS_STRING = Object.freeze({ length: 0, kind: 4, size: 16 } as const);
/** `start` counts bytes, not characters. */
export const JS_STRING_SLICE = Object.freeze({ parent: 16, start: 20, size: 24 } as const);
/** `len:31, is_wide_char:1`: every string this compiler emits has 16-bit characters. */
export const JS_STRING_WIDE = 0x80000000 | 0;
export const JS_STRING_LENGTH_MASK = 0x7fffffff;
/** `hash:28, kind:2, atom_type:2` of a string that is a slice of its parent. */
export const JS_STRING_KIND_SLICE = 1 << 28;
export const JS_STRING_ROPE = Object.freeze({ isWide: 4, left: 8, right: 16, size: 24 } as const);
