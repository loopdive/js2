// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NONE, type PackedFunction } from "./packed-function.js";

/** (#9908) Links instructions to a buffer, one behind the other. */
export class BufferWriter {
  /** Where the buffer starts; `NONE` as long as it is empty. */
  first = NONE;
  #last = NONE;

  constructor(private readonly packed: PackedFunction) {}

  /** Puts `instr` at the end. What followed it before does not come along. */
  add(instr: number): void {
    this.packed.next[instr] = NONE;
    this.#link(instr);
    this.#last = instr;
  }

  /** Puts the whole buffer that starts with `first` at the end. */
  append(first: number): void {
    if (first === NONE) return;
    this.#link(first);
    this.#last = this.packed.lastOf(first);
  }

  #link(instr: number): void {
    if (this.#last === NONE) this.first = instr;
    else this.packed.next[this.#last] = instr;
  }
}
