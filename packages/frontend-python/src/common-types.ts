// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isInstance } from "./classes.js";
import { isLongTuple } from "./long-tuples.js";
import type { PythonModule } from "./module.js";
import { match, widest } from "./open-types.js";
import { isOptional, withoutNothing } from "./optionals.js";
import { INTEGER, OBJECT, type ValueType } from "./types.js";
import { canHold, isAny } from "./unions.js";

/** The type that holds each value of `types`, and None if `hasNone`; undefined if nothing says which one. */
export function commonType(module: PythonModule, types: readonly ValueType[], hasNone: boolean): ValueType | undefined {
  if (!types.length) return undefined;
  // No union has an arm for it, and each of the values can be an object.
  if (types.includes(OBJECT)) return OBJECT;
  if (types.some(isAny)) return module.any;
  const [first, ...more] = types;
  for (const other of more) match(module.objects?.knowledge, first!, other);
  const long = types.find((type) => isLongTuple(type) && types.every((each) => canHold(type, each)));
  if (long) return hasNone ? module.optionalOf(long) : long;
  const same = more.reduce<ValueType | undefined>((one, other) => one && widest(module, one, other), first);
  if (same && !hasNone) return same;
  // An instance cannot be an object yet, so an integer beside one has the bound of `int`.
  if (types.includes(INTEGER) && !module.isRewritten && !types.some(isInstance)) return OBJECT;
  const type = module.unionOf(types.map((each) => (each === INTEGER ? "int" : withoutNothing(each))));
  const canBeNone = hasNone || types.some(isOptional);
  return canBeNone && !isInstance(type) ? module.optionalOf(type) : type;
}
