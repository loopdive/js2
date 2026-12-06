// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export const NATIVE_OBJECT_INITIAL_CAPACITY = 8;
export const FRESH_ORDINARY_RECORD_WIDTH = 5;

/** UTF-16 FNV-1a in the stored hashed-string representation. */
export function nativeStringLiteralHash(value: string): number {
  let hash = 0x811c9dc5 | 0;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  }
  return (hash & 0x7fffffff) | 0x80000000 | 0;
}

export const FRESH_RECORD_SLOT_BITS = 3;
