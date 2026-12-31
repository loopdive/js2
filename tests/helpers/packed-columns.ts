// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect } from "vitest";
import type { IrFunction } from "../../src/ir/nodes.js";
import { readFunction } from "../../src/ir/packed/read-function.js";
import { readingOf } from "../../src/ir/packed/reading.js";

/** What the columns of a function say, whoever filled them. */
const columnsOf = (packed: ReturnType<typeof readingOf>) =>
  [...packed.inOrder()].map((instr) => {
    const operands: number[] = [];
    packed.forEachOperand(instr, (value) => operands.push(value));
    return [packed.part[instr], packed.result[instr], packed.alloc[instr], packed.bufferCount[instr], operands];
  });

/** The columns that a pass left for `fn` are those that reading `fn` gives. */
export function expectSameAsRead(fn: IrFunction): void {
  const kept = readingOf(fn);
  const read = readFunction(fn, kept.parts);
  expect(columnsOf(kept)).toEqual(columnsOf(read));
  expect(kept.valueRange).toBeGreaterThanOrEqual(read.valueRange);
}
