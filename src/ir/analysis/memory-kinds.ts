// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The kinds of memory an IR instruction reads and writes. Two locations of different kinds never overlap, so a write to
 * one leaves what was read from the other valid. Which object a location belongs to is not part of its kind: `a.x` and
 * `b.x` are one kind. Slots are no memory: only their own function reaches them, and they are known by index.
 */
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import { MEMORY_ACCESSES } from "../core/memory-access.js";
import type { IrInstrMemoryLoad } from "../core/nodes.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import type { IrGlobalRef } from "../core/value-references.js";

export type IrMemoryKind =
  | `global ${string}`
  /** A named field of an object, a class instance or a constructor's instance; a value may be seen as more than one. */
  | `field ${string}`
  | "cell"
  | "capture"
  | "vector length"
  | "vector elements"
  | `buffer ${string}`
  /** What a program addresses itself with accesses of one store instruction. */
  | `addressed ${string}`
  /** What the runtime's objects hold: properties, prototype, internal slots (`runtime-operations.ts`). */
  | "object state";

/** `"any"` is all memory, the kinds the IR has no name for included. */
export type IrMemory = ReadonlySet<IrMemoryKind> | "any";

export const NO_MEMORY: IrMemory = new Set();

export const globalMemory = ({ binding }: IrGlobalRef): IrMemoryKind => `global ${irGlobalBindingKey(binding)}`;
export const fieldMemory = (name: string): IrMemoryKind => `field ${name}`;
export const bufferMemory = ({ id, isValue }: IrNumberBuffer): IrMemoryKind =>
  isValue ? "vector elements" : `buffer ${id}`;

const ADDRESSED = new Set(Object.values(MEMORY_ACCESSES).map(({ store }): IrMemoryKind => `addressed ${store}`));

/** What an access of a program to its own memory touches; without one, all of that memory. */
export const addressedMemory = (access?: Pick<IrInstrMemoryLoad, "access" | "alias">): IrMemory =>
  access?.alias === "same" ? memoryOf(`addressed ${MEMORY_ACCESSES[access.access].store}`) : ADDRESSED;

export function memoryOf(...kinds: readonly IrMemoryKind[]): IrMemory {
  return new Set(kinds);
}

export function touchesMemory(memory: IrMemory): boolean {
  return memory === "any" || memory.size > 0;
}

export function memoryOverlaps(a: IrMemory, b: IrMemory): boolean {
  if (a === "any") return touchesMemory(b);
  if (b === "any") return a.size > 0;
  for (const kind of a) if (b.has(kind)) return true;
  return false;
}

export function joinMemory(a: IrMemory, b: IrMemory): IrMemory {
  if (a === "any" || b === "any") return "any";
  if (a.size === 0) return b;
  return b.size === 0 ? a : new Set([...a, ...b]);
}
