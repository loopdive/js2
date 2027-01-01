// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9024) Which object lies in a block of a program's memory, for the compiler to read. The block header names its type.

import type { ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER, JS_STRING_LENGTH_MASK } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { align, type FieldLayout, HEADER_TYPE, type Layouts } from "./record-layout.js";

export interface HeapObject {
  readonly address: number;
  readonly type: number;
  /** The first address behind its fields or elements. */
  readonly end: number;
}
/** A field or an element of an object. */
export interface Slot {
  /** The position of the field. An element has none. */
  readonly field?: number;
  readonly type: ValType;
  readonly at: number;
  readonly storage: FieldLayout["storage"];
}
/** The address of the object whose block begins at `start`. */
export const objectIn = (start: number): number => start + BLOCK_HEADER.size;
/** Where the block behind the object begins. */
export const blockBehind = ({ end }: HeapObject): number => align(end, 8);

export class HeapBlocks {
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #typeOfNumber: ReadonlyMap<number, number>;

  constructor(types: DeclaredTypes, layouts: Layouts) {
    this.#types = types;
    this.#layouts = layouts;
    this.#typeOfNumber = types.byNumber();
  }

  type(memory: DataView, address: number): number {
    const type = this.#typeOfNumber.get(memory.getInt32(address + HEADER_TYPE.offset, true));
    if (type === undefined) throw new Error(`linear backend: no object at address ${address}`);
    return type;
  }

  object(memory: DataView, address: number): HeapObject {
    const type = this.type(memory, address);
    if (this.#types.definition(type).kind === "struct")
      return { address, type, end: address + this.#layouts.record(type).size };
    const { elements, elementSize, length } = this.#layouts.sequence(type);
    const count = memory.getInt32(address + length.offset, true) & JS_STRING_LENGTH_MASK;
    return { address, type, end: address + elements.offset + count * elementSize };
  }

  /** The fields or elements whose type is one that `isOne` wants. */
  slots({ address, type, end }: HeapObject, isOne: (type: ValType) => boolean): Slot[] {
    const definition = this.#types.definition(type);
    if (definition.kind === "struct") {
      const { fields } = this.#layouts.record(type);
      return definition.fields.flatMap(({ type }, field) =>
        isOne(type) ? [{ field, type, at: address + fields[field]!.offset, storage: fields[field]!.storage }] : [],
      );
    }
    if (definition.kind !== "array" || !isOne(definition.element)) return [];
    const { elements, elementSize } = this.#layouts.sequence(type);
    const slots: Slot[] = [];
    for (let at = address + elements.offset; at < end; at += elementSize)
      slots.push({ type: definition.element, at, storage: elements.storage });
    return slots;
  }
}
