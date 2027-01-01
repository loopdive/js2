// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What an object of a run has under a key, found without running code of the program. A check that looks at
// the values of a run must not run an accessor of theirs, or a trap of a proxy, a second time.
import { types } from "node:util";

/** Where a lookup of a key ends, and what the object has there. */
export interface Looked {
  readonly holder: object;
  readonly isOwn: boolean;
  readonly has: PropertyDescriptor;
}

/** The lookup gets to a proxy before it finds the key: what a proxy has, only its traps say. */
export const TRAPPED: unique symbol = Symbol("trapped");
/** In place of what a read gives, where code gives it: an accessor, or a trap. */
export const CODE: unique symbol = Symbol("what only code gives");

export const isProxy: (value: unknown) => boolean = types.isProxy;

/** Undefined where no object that the lookup goes through has the key. */
export function lookedUp(first: object, key: PropertyKey): Looked | typeof TRAPPED | undefined {
  for (let holder: object | null = first; holder; holder = Object.getPrototypeOf(holder)) {
    if (isProxy(holder)) return TRAPPED;
    const has = Object.getOwnPropertyDescriptor(holder, key);
    if (has) return { holder, isOwn: holder === first, has };
  }
  return undefined;
}

/** What a read of the key gives, or `CODE`. */
export function plainRead(first: object, key: PropertyKey): unknown {
  const found = lookedUp(first, key);
  if (found === TRAPPED) return CODE;
  return !found || "value" in found.has ? found?.has.value : CODE;
}
