// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) Which objects `%s` turns into a string by their own method. */
import { BUILT_IN_CLASSES, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, isInstance } from "./built-ins.js";

/** Whether the program says how `value` becomes a string: a method of its own or of a class that is no built-in. */
export function writesItself(value: object): boolean {
  if (isInstance(value, Error)) return true;
  for (const key of ["toString", Symbol.toPrimitive]) {
    let holder: object | null = value;
    while (holder !== null && !hasOwn(holder, key)) holder = getPrototypeOf(holder);
    if (holder === null) continue;
    const maker = getOwnPropertyDescriptor(holder, "constructor")?.value;
    if (holder === value || typeof maker !== "function" || !BUILT_IN_CLASSES.includes(maker.name)) return true;
  }
  return false;
}
