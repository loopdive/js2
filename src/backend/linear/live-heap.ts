// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9024) The objects a running program can still reach, copied out of its memory. Static data stays where it is, since
// code holds its addresses. Behind it the other objects lie without gaps, in the order in which they are found.

import { FIRST_ADDRESS } from "../../shared/contracts/linear-memory-layout.js";
import type { ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER, jsValue } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { blockBehind, HeapBlocks, objectIn } from "./heap-blocks.js";
import { withRoom } from "./memory-image.js";
import { align, type Layouts } from "./record-layout.js";
import { holdsAddress } from "./value-code.js";

export class LiveHeap {
  readonly #types: DeclaredTypes;
  readonly #blocks: HeapBlocks;
  readonly #source: DataView;
  readonly #staticEnd: number;
  /** The new address of every copied object. */
  readonly #moved = new Map<number, number>();
  #copy: DataView<ArrayBuffer>;
  #end: number;

  constructor(types: DeclaredTypes, layouts: Layouts, memory: ArrayBuffer, staticEnd: number) {
    this.#types = types;
    this.#blocks = new HeapBlocks(types, layouts);
    this.#source = new DataView(memory);
    this.#staticEnd = staticEnd;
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
    for (let at = FIRST_ADDRESS; at < this.#end; ) {
      if (this.#end - this.#staticEnd > room) return undefined;
      const object = this.#blocks.object(this.#copy, objectIn(at));
      for (const { type, at } of this.#blocks.slots(object, (type) => this.#types.isReference(type)))
        this.#reference(at, object.type, this.#types.isValue(type));
      at = blockBehind(object);
    }
    return new Uint8Array(this.#copy.buffer, 0, this.#end);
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
    const bytes = this.#blocks.object(this.#source, address).end - start;
    const target = this.#end;
    this.#end = align(target + bytes, 8);
    this.#copy = withRoom(this.#copy, this.#end);
    new Uint8Array(this.#copy.buffer).set(new Uint8Array(this.#source.buffer, start, bytes), target);
    this.#moved.set(address, target + BLOCK_HEADER.size);
    return target + BLOCK_HEADER.size;
  }
}
