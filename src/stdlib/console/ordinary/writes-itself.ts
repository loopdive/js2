// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) `../writes-itself.ts` for the ordinary pipeline, where a method of the object's class stays unseen. */
import { hasOwn, isInstance } from "./built-ins.js";

export function writesItself(value: object): boolean {
  return isInstance(value, Error) || hasOwn(value, "toString");
}
