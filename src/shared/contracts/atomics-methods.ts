// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8540) §25.4: the functions of the Atomics object, each with its `length` and the abstract operations it performs.
 * The catalog's row ({@link ATOMICS_OBJECT}) and the IR's algorithms read this one table.
 */
export const ATOMICS_METHODS = {
  add: { length: 3, requires: ["AtomicReadModifyWrite"] },
  and: { length: 3, requires: ["AtomicReadModifyWrite"] },
  compareExchange: { length: 4, requires: ["ValidateIntegerTypedArray", "ValidateAtomicAccess"] },
  exchange: { length: 3, requires: ["AtomicReadModifyWrite"] },
  isLockFree: { length: 1, requires: ["ToIntegerOrInfinity"] },
  load: { length: 2, requires: ["ValidateIntegerTypedArray", "ValidateAtomicAccess"] },
  notify: { length: 3, requires: ["ValidateIntegerTypedArray", "ValidateAtomicAccess", "ToIntegerOrInfinity"] },
  or: { length: 3, requires: ["AtomicReadModifyWrite"] },
  store: { length: 3, requires: ["ValidateIntegerTypedArray", "ValidateAtomicAccess", "ToIntegerOrInfinity"] },
  sub: { length: 3, requires: ["AtomicReadModifyWrite"] },
  wait: { length: 4, requires: ["DoWait"] },
  xor: { length: 3, requires: ["AtomicReadModifyWrite"] },
} as const;
export type AtomicsMethod = keyof typeof ATOMICS_METHODS;
/** The Atomics object's catalog row (`native-realm-catalog.ts`, `plainObjectRows`): its functions and @@toStringTag. */
export const ATOMICS_OBJECT = Object.freeze({
  name: "Atomics",
  methods: Object.entries(ATOMICS_METHODS).map(
    ([name, { length, requires }]): readonly [string, number, readonly string[]] => [name, length, requires],
  ),
  tagged: true,
  // `waitAsync` (ES2024) and `pause` (a proposal) are keys the realm does not model: a read of one is the abort.
  initialStringKeys: [...Object.keys(ATOMICS_METHODS), "waitAsync", "pause"],
} as const);
