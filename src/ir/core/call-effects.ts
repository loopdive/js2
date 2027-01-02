// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9857) What the code behind a call does, as a call instruction carries it. Plain data without sets: it is part of the
 * instruction, whose fields are the key of value numbering and of a stored function.
 */

/** An array keeps its numbers and its references in memory of different types, in every backend. */
export type IrElementMemory = "vector numbers" | "vector references";

/**
 * The kinds of memory an IR instruction reads and writes. Two locations of different kinds never overlap, so a write to
 * one leaves what was read from the other valid. Which object a location belongs to is not part of its kind: `a.x` and
 * `b.x` are one kind. Slots are no memory: only their own function reaches them, and they are known by index.
 */
export type IrMemoryKind =
  | `global ${string}`
  /** A named field of an object, a class instance or a constructor's instance; a value may be seen as more than one. */
  | `field ${string}`
  | "cell"
  | "capture"
  | "vector length"
  | IrElementMemory
  | `buffer ${string}`
  /** What a program addresses itself with accesses of one store instruction. */
  | `addressed ${string}`
  /** What the runtime's objects hold: properties, prototype, internal slots (`runtime-operations.ts`). */
  | "object state"
  /** What a call leaves for the entry of the function it starts: receiver, argument count, `new.target`. */
  | "call frame";

export interface IrCallEffects {
  /** In order. */
  readonly reads: readonly IrMemoryKind[];
  readonly writes: readonly IrMemoryKind[];
  /** May throw, end the program or run forever. */
  readonly throws: boolean;
  /** Creates an object, which may be the result. */
  readonly creates: boolean;
  /** May run a function of the program that the call does not name. */
  readonly runsClosures: boolean;
}
