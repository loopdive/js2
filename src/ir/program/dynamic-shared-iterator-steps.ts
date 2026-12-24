// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9023) The functions the iterations of a program share: one step of an iterator, which answers its result object, and
 * its close for each completion. A step tests `next` for the method of every iterator the program holds and writes each
 * one's algorithm, and a built-in that iterates has one loop per kind of iterator it may find. Their bodies are in
 * `dynamic-iterator-protocol.ts`.
 */
import { sharedFunctionFamily } from "./shared-function-family.js";

export type SharedIteratorStep = "next" | "close_normal" | "close_throw";

export const SHARED_ITERATOR_STEP = sharedFunctionFamily<SharedIteratorStep>("iterator", {
  next: ["iterator", "next"],
  close_normal: ["iterator"],
  close_throw: ["iterator"],
});
