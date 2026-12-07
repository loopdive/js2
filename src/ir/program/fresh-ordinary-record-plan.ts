// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  FRESH_RECORD_VALUES,
  SHARED_RECORD_INITIALIZER,
  type FreshRecordInitializer,
  FRESH_RECORD_SLOT_BITS,
  NATIVE_OBJECT_INITIAL_CAPACITY,
  nativeStringLiteralHash,
} from "../../shared/contracts/ordinary-record-layout.js";
import { isArrayIndexKey, OBJECT_PROTOTYPE_KEYS } from "./builtin-prototype-keys.js";

/** Packed slots in assignment order, from the same probe order as OrdinaryInsert's empty table. */
export function freshOrdinaryRecordSlots(
  keys: readonly string[],
  initializer: FreshRecordInitializer = SHARED_RECORD_INITIALIZER,
): number | undefined {
  if (
    keys.length !== FRESH_RECORD_VALUES[initializer].length ||
    new Set(keys).size !== keys.length ||
    keys.some((key) => OBJECT_PROTOTYPE_KEYS.has(key) || isArrayIndexKey(key))
  )
    return undefined;
  const mask = NATIVE_OBJECT_INITIAL_CAPACITY - 1;
  let occupied = 0;
  let packed = 0;
  for (const [sequence, key] of keys.entries()) {
    let slot = nativeStringLiteralHash(key) & mask;
    while ((occupied & (1 << slot)) !== 0) slot = (slot + 1) & mask;
    occupied |= 1 << slot;
    packed |= slot << (sequence * FRESH_RECORD_SLOT_BITS);
  }
  return packed;
}
