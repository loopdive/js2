// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9024) The objects a running program can still reach, copied out of its memory. Static data stays where it is, since
// code holds its addresses. Behind it the other objects lie without gaps, in the order in which they are found.

import type { ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER, JS_STRING_LENGTH_MASK, jsValue } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { withRoom } from "./memory-image.js";
import { align, HEADER_COUNT, HEADER_TYPE, type Layouts } from "./record-layout.js";
import { holdsAddress } from "./value-code.js";

/** Where a block holds a reference, and whether that is a whole `JSValue`. */
interface Reference {
  readonly offset: number;
  readonly isValue: boolean;
}

export class LiveHeap {
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #source: DataView;
  readonly #staticStart: number;
  readonly #staticEnd: number;
  /** The new address of every copied object. */
  readonly #moved = new Map<number, number>();
  readonly #typeOfNumber: ReadonlyMap<number, number>;
  readonly #references = new Map<number, readonly Reference[]>();
  #copy: DataView<ArrayBuffer>;
  #end: number;

  /** Static data lies from `staticStart` to `staticEnd`. */
  constructor(types: DeclaredTypes, layouts: Layouts, memory: ArrayBuffer, staticStart: number, staticEnd: number) {
    this.#types = types;
    this.#layouts = layouts;
    this.#source = new DataView(memory);
    this.#staticStart = staticStart;
    this.#staticEnd = staticEnd;
    this.#typeOfNumber = types.byNumber();
    this.#copy = new DataView(memory.slice(0, staticEnd));
    this.#end = staticEnd;
  }

  /** What a reference of `type` is in the copy. Its object is copied, but not yet what that refers to. */
  value(type: ValType, value: number | bigint): number | bigint {
    if (!this.#types.isReference(type)) return value;
    return typeof value === "bigint" ? this.#jsValue(value) : this.#address(value);
  }

  /**
   * The memory with everything that can be reached from static data and from the values so far, or nothing when that is
   * more than `room` bytes behind the static data.
   */
  image(room: number): Uint8Array | undefined {
    for (let at = this.#staticStart; at < this.#end; ) {
      if (this.#end - this.#staticEnd > room) return undefined;
      const address = at + BLOCK_HEADER.size;
      const type = this.#type(this.#copy, address);
      const size = this.#size(this.#copy, address, type);
      if (this.#types.definition(type).kind === "struct") {
        // The program has no list of old objects yet that this one could be in (`old-objects.ts`).
        this.#copy.setInt32(address + HEADER_COUNT.offset, 1, true);
        for (const { offset, isValue } of this.#fields(type)) this.#reference(address + offset, type, isValue);
      } else this.#elements(address, size, type);
      at = align(address + size, 8);
    }
    return new Uint8Array(this.#copy.buffer, 0, this.#end);
  }

  #elements(address: number, size: number, type: number): void {
    const { element } = this.#types.sequence(type);
    if (!this.#types.isReference(element)) return;
    const { elements, elementSize } = this.#layouts.sequence(type);
    const isValue = this.#types.isValue(element);
    for (let at = address + elements.offset; at < address + size; at += elementSize) this.#reference(at, type, isValue);
  }

  /** An object of `type` holds a reference at `at`. A cache begins without it. */
  #reference(at: number, type: number, isValue: boolean): void {
    if (this.#types.role(type) !== "cache") this.#follow(at, isValue);
    else if (isValue) this.#copy.setBigInt64(at, this.#types.encoding.nil, true);
    else this.#copy.setInt32(at, 0, true);
  }

  /** Copy what the reference at `at` leads to. That may replace the copy by a larger one. */
  #follow(at: number, isValue: boolean): void {
    if (isValue) {
      const value = this.#jsValue(this.#copy.getBigInt64(at, true));
      this.#copy.setBigInt64(at, value, true);
    } else {
      const target = this.#address(this.#copy.getInt32(at, true));
      this.#copy.setInt32(at, target, true);
    }
  }

  #jsValue(value: bigint): bigint {
    if (!holdsAddress(this.#types.encoding, value)) return value;
    return jsValue(Number(value >> 32n), this.#address(Number(BigInt.asUintN(32, value))));
  }

  #address(address: number): number {
    if (address < this.#staticEnd) return address;
    const known = this.#moved.get(address);
    if (known !== undefined) return known;
    const start = address - BLOCK_HEADER.size;
    const bytes = BLOCK_HEADER.size + this.#size(this.#source, address, this.#type(this.#source, address));
    const target = this.#end;
    this.#end = align(target + bytes, 8);
    this.#copy = withRoom(this.#copy, this.#end);
    new Uint8Array(this.#copy.buffer).set(new Uint8Array(this.#source.buffer, start, bytes), target);
    this.#moved.set(address, target + BLOCK_HEADER.size);
    return target + BLOCK_HEADER.size;
  }

  #type(memory: DataView, address: number): number {
    const type = this.#typeOfNumber.get(memory.getInt32(address + HEADER_TYPE.offset, true));
    if (type === undefined) throw new Error(`linear backend: no object at address ${address}`);
    return type;
  }
  #size(memory: DataView, address: number, type: number): number {
    if (this.#types.definition(type).kind === "struct") return this.#layouts.record(type).size;
    const { elements, elementSize, length } = this.#layouts.sequence(type);
    return elements.offset + (memory.getInt32(address + length.offset, true) & JS_STRING_LENGTH_MASK) * elementSize;
  }
  #fields(type: number): readonly Reference[] {
    let references = this.#references.get(type);
    if (!references) {
      references = this.#layouts
        .references(type)
        .map(({ type: field, at }) => ({ offset: at.offset, isValue: this.#types.isValue(field) }));
      this.#references.set(type, references);
    }
    return references;
  }
}
