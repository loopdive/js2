// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What types consist of. */
import { isDict } from "./dictionaries.js";
import { isIterator } from "./iterators.js";
import { isOptional } from "./optionals.js";
import { isSet } from "./sets.js";
import { isTuple } from "./tuples.js";
import { isCounted, isList, type ValueType } from "./types.js";
import { isAny, isUnion } from "./unions.js";

/** The types of the elements. Those of an `Any` never have code of the program. */
export function partsOf(type: ValueType): readonly ValueType[] {
  if (isAny(type)) return [];
  if (isList(type) || isOptional(type) || isSet(type)) return [type.element];
  if (isIterator(type)) return type.element ? [type.element] : [];
  if (isTuple(type)) return type.elements;
  if (isUnion(type)) return type.arms;
  return isDict(type) ? [type.keyType, type.value] : [];
}

/** Whether a value of `type` is an object of CPython or has one inside, which only another object can hold. */
export const holdsObjects = (type: ValueType): boolean => isCounted(type) || partsOf(type).some(holdsObjects);
