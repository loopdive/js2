// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Sets of the kinds of memory that an IR instruction reads and writes. */
import type { IrMemoryKind } from "../core/call-effects.js";
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import { MEMORY_ACCESSES } from "../core/memory-access.js";
import type { IrInstrMemoryLoad } from "../core/nodes.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import type { IrGlobalRef } from "../core/value-references.js";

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
  for (const kind of b) if (!a.has(kind)) return new Set([...a, ...b]);
  return a;
}
