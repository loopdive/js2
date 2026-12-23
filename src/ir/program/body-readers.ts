// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8748) One walk over the instructions of a set of functions for any number of questions about them.

import { forEachInstrDeep, type IrFunction, type IrInstr } from "../core/nodes.js";

/** One question about a set of functions: reads each of their instructions once, then answers. */
export interface BodyReader<T> {
  read(instruction: IrInstr): void;
  result(): T;
}

/** Hands every instruction of `functions`, nested ones and those of semantic async states included, to each reader. */
export function readBodies(functions: readonly IrFunction[], readers: readonly BodyReader<unknown>[]): void {
  const read = (instruction: IrInstr): void => {
    for (const reader of readers) reader.read(instruction);
  };
  for (const fn of functions) {
    for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, read);
    for (const state of fn.asyncPlan?.states ?? []) for (const root of state.body) forEachInstrDeep(root, read);
  }
}
