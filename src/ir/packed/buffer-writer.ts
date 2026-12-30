// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forEachDirectUse, nestedBuffers, type IrInstr } from "../core/nodes.js";
import { NONE, type PackedFunction } from "./packed-function.js";

/** (#9908) Links instructions to a buffer, one behind the other. */
export class BufferWriter {
  /** Where the buffer starts; `NONE` as long as it is empty. */
  first: number;
  /** The last instruction so far, or `NONE`. */
  last: number;

  /** Goes on behind the instructions of the buffer that starts with `first`. */
  constructor(
    private readonly packed: PackedFunction,
    first = NONE,
  ) {
    this.first = first;
    this.last = packed.lastOf(first);
  }

  /** Puts `instr` at the end. What followed it before does not come along. */
  add(instr: number): void {
    this.packed.next[instr] = NONE;
    this.#link(instr);
    this.last = instr;
  }

  /** Puts a new instruction at the end, which is `object` with all inside of it. */
  push(object: IrInstr): void {
    this.add(readInstruction(this.packed, object));
  }

  /** Puts the whole buffer that starts with `first` at the end. */
  append(first: number): void {
    if (first === NONE) return;
    this.#link(first);
    this.last = this.packed.lastOf(first);
  }

  /** Whether `instr`, which some buffer holds, stands in this one. */
  holds(instr: number): boolean {
    return this.last !== NONE && this.packed.lastOf(instr) === this.last;
  }

  /** Takes `instr` out, which stands in this buffer. */
  takeOut(instr: number): void {
    const { next } = this.packed;
    let before = NONE;
    for (let each = this.first; each !== instr; each = next[each]!) before = each;
    if (before === NONE) this.first = next[instr]!;
    else next[before] = next[instr]!;
    if (this.last === instr) this.last = before;
    next[instr] = NONE;
  }

  #link(instr: number): void {
    if (this.last === NONE) this.first = instr;
    else this.packed.next[this.last] = instr;
  }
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
  for (let index = 0; index < nested.length; index++) {
    const first = readBuffer(packed, nested[index]!);
    packed.firsts[start + index] = first;
  }
  return instr;
}

/** Gives `instr` the operands of `object`. */
export function readOperands(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.uses[instr] = packed.operandCount;
  forEachDirectUse(object, (value) => packed.addOperand(value));
  packed.useCount[instr] = packed.operandCount - packed.uses[instr]!;
}
