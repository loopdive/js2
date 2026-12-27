// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { directUses, nestedBuffers, type IrInstr } from "../core/nodes.js";
import { NONE, type PackedFunction } from "./packed-function.js";

/** (#9908) Links instructions to a buffer, one behind the other. */
export class BufferWriter {
  /** Where the buffer starts; `NONE` as long as it is empty. */
  first: number;
  #last: number;

  /** Goes on behind the instructions of the buffer that starts with `first`. */
  constructor(
    private readonly packed: PackedFunction,
    first = NONE,
  ) {
    this.first = first;
    this.#last = lastOf(packed, first);
  }

  /** Puts `instr` at the end. What followed it before does not come along. */
  add(instr: number): void {
    const { next } = this.packed;
    next[instr] = NONE;
    if (this.#last === NONE) this.first = instr;
    else next[this.#last] = instr;
    this.#last = instr;
  }

  /** Puts a new instruction at the end, which is `object` with all inside of it. */
  push(object: IrInstr): void {
    this.add(readInstruction(this.packed, object));
  }
}

/** The last instruction of the buffer that starts with `first`; `NONE` if it is empty. */
export function lastOf({ next }: PackedFunction, first: number): number {
  let last = first;
  for (let instr = first; instr !== NONE; instr = next[instr]!) last = instr;
  return last;
}

/** Links `buffer`. Answers the first instruction. */
export function readBuffer(packed: PackedFunction, buffer: readonly IrInstr[]): number {
  const out = new BufferWriter(packed);
  for (const object of buffer) out.push(object);
  return out.first;
}

/** A row for `object` and for each instruction inside of it. It stands in no buffer yet. */
export function readInstruction(packed: PackedFunction, object: IrInstr): number {
  const instr = packed.addInstruction(
    packed.parts.numberOf(object),
    object.result ?? NONE,
    object.alloc ?? NONE,
    object,
  );
  readOperands(packed, instr, object);
  const nested = nestedBuffers(object);
  if (nested.length === 0) return instr;
  const start = packed.addBuffers(nested.length);
  packed.bufferCount[instr] = nested.length;
  nested.forEach((buffer, index) => {
    const first = readBuffer(packed, buffer);
    packed.firsts[start + index] = first;
  });
  return instr;
}

/** Gives `instr` the operands of `object`. */
export function readOperands(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.uses[instr] = packed.operandCount;
  for (const value of directUses(object)) packed.addOperand(value);
  packed.useCount[instr] = packed.operandCount - packed.uses[instr]!;
}
