// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8635) The steps of the iterator protocol a program's iterations share. Each tests its method against the one of
 * every kind of iterator the program holds, which is too long to write at every loop, spread and array pattern.
 *
 * - `open`: GetIterator (§7.4.4), whose answer is the vector « iterator, next », or the Number of the family whose
 *   indices are walked in place of an iterator (`FAMILY_CODES`, `dynamic-iterator-record.ts`).
 * - `step`: IteratorStep (§7.4.8), whose answer is the result object, or `undefined` where the iterator is done.
 * - `close`, `close_throw`: IteratorClose (§7.4.11) of a normal and of a throw completion.
 */
import { sharedFunctionFamily } from "./shared-function-family.js";

export const SHARED_ITERATION = sharedFunctionFamily("iterator", {
  open: ["iterable"],
  step: ["iterator", "next"],
  close: ["iterator"],
  close_throw: ["iterator"],
});

/** Names an iteration in the aborts and the slots of the shared functions and of a front-end loop. */
export const WHAT = "iteration";
