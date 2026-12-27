// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LoweredInstr } from "../model/neutral-instructions.js";

type OpName = LoweredInstr["op"];
const numbers = new Map<OpName, number>();
const names: OpName[] = [];

/** The number of an operation in the columns of code. Those that a pass names while it is loaded get the first numbers. */
export function opNumber(op: OpName): number {
  let number = numbers.get(op);
  if (number === undefined) numbers.set(op, (number = names.push(op) - 1));
  return number;
}

export const opName = (number: number): OpName => names[number]!;
