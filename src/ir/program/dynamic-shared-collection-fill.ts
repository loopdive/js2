// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8979) The functions the constructions of one keyed collection share: each adds an iterable's entries to the new
 * object. Reading an iterable runs the iterator protocol over every kind and iterator the program holds, which is too
 * long to write at every `new Map(x)`. The program holds one function per collection it fills, whose body
 * `dynamic-collections.ts` writes.
 */
import type { KeyedCollectionName } from "../../shared/contracts/keyed-collections.js";
import { sharedFunctionFamily } from "./shared-function-family.js";

const FILL = ["collection", "iterable"];

export const SHARED_COLLECTION_FILL = sharedFunctionFamily<KeyedCollectionName>("fill", {
  Map: FILL,
  Set: FILL,
  WeakMap: FILL,
  WeakSet: FILL,
});
