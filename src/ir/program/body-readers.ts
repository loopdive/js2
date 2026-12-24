// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8748) One walk over the instructions of a set of functions for any number of questions about them.

import { forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction, IrInstr } from "../core/nodes.js";

/** One question about a set of functions: reads each of their instructions once, then answers. */
export interface BodyReader<T> {
  read(instruction: IrInstr): void;
  result(): T;
}

type Answers<R> = { [K in keyof R]: R[K] extends BodyReader<infer T> ? T : never };

/** Asks all `readers` in one walk over `functions`. The answers keep the readers' names and order. */
export function readBodies<R extends Record<string, BodyReader<unknown>>>(
  functions: readonly IrFunction[],
  readers: R,
): Answers<R> {
  const all = Object.values(readers);
  for (const fn of functions)
    forEachBodyInstruction(fn, (instruction) => {
      for (const reader of all) reader.read(instruction);
    });
  return Object.fromEntries(Object.entries(readers).map(([name, reader]) => [name, reader.result()])) as Answers<R>;
}
