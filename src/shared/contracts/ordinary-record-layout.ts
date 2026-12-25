// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export const NATIVE_OBJECT_INITIAL_CAPACITY = 8;
export const SHARED_RECORD_INITIALIZER = "js.object.try-initialize-fresh";
export const DISTINCT_RECORD_INITIALIZER = "js.object.try-initialize-fresh-three";
export type FreshRecordInitializer = typeof SHARED_RECORD_INITIALIZER | typeof DISTINCT_RECORD_INITIALIZER;

// Both calls take a receiver, six key/value operands, and the packed slots.
// Keys begin at parameter one. Each entry below selects its corresponding value.
export const FRESH_RECORD_OPERANDS = 6;
export const FRESH_RECORD_VALUES = {
  [SHARED_RECORD_INITIALIZER]: [6, 6, 6, 6, 6],
  [DISTINCT_RECORD_INITIALIZER]: [4, 5, 6],
} as const;

/** The hash of a property name: FNV-1a over its code units, stored with the sign bit, which tells it from none. */
export const NAME_HASH = Object.freeze({
  offset: 0x811c9dc5 | 0,
  prime: 0x01000193,
  computed: 0x80000000 | 0,
} as const);

/** UTF-16 FNV-1a in the stored hashed-string representation. */
export function nativeStringLiteralHash(value: string): number {
  let hash: number = NAME_HASH.offset;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), NAME_HASH.prime);
  }
  return hash | NAME_HASH.computed;
}

export const FRESH_RECORD_SLOT_BITS = 3;
