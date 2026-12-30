// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9024) The objects a running program can still reach, copied out of its memory. Static objects stay where they are,
// since code holds their addresses. Behind them the others lie without gaps, in the order in which they are found.
//
// (#10228) Most static objects describe built-ins, and few programs reach many of them. The places of the others become
// zeros, which a module need not hold. The collector reads static data block by block, so each gap is one block.

import type { StartupExtension, StartupProjection } from "../../wasm/physical/startup-records.js";
import type { ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER, JS_STRING_LENGTH_MASK, jsValue } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { withRoom } from "./memory-image.js";
import { align, HEADER_TYPE, type Layouts } from "./record-layout.js";
import type { StaticImage } from "./static-image.js";
import { holdsAddress } from "./value-code.js";

type StaticBounds = Pick<StaticImage, "start" | "end" | "textEnd">;

/** Where a block holds a reference, and whether that is a whole `JSValue`. */
interface Reference {
  readonly offset: number;
  readonly isValue: boolean;
}

const addressIn = (value: bigint): number => Number(BigInt.asUintN(32, value));

export class LiveHeap {
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #source: DataView;
  readonly #static: StaticBounds;
  /** The new address of every copied object. */
  readonly #moved = new Map<number, number>();
  /** The static objects that nothing found so far refers to. */
  readonly #unused: Set<number> = new Set();
  /** The objects in the copy whose references are still to follow. */
  readonly #found: number[] = [];
  readonly #typeOfNumber: ReadonlyMap<number, number>;
  /** The type of the blocks in place of unused objects. A program without such a type keeps them. */
  readonly #filler: number | undefined;
  readonly #references = new Map<number, readonly Reference[]>();
  #copy: DataView<ArrayBuffer>;
  #end: number;

  constructor(
    types: DeclaredTypes,
    layouts: Layouts,
    memory: ArrayBuffer,
    image: StaticBounds,
    private readonly extensions?: ReadonlyMap<number, StartupExtension>,
  ) {
    this.#types = types;
    this.#layouts = layouts;
    this.#source = new DataView(memory);
    this.#static = image;
    this.#typeOfNumber = types.byNumber();
    this.#copy = new DataView(memory.slice(0, image.end));
    this.#end = image.end;
    this.#filler = [...this.#typeOfNumber.values()].find((type) => this.#isNumbers(type));
    if (this.#filler === undefined) this.#found.push(...this.#staticObjects());
    else this.#unused = new Set(this.#staticObjects());
  }

  *#staticObjects(): Generator<number> {
    for (let at = this.#static.start; at < this.#static.end; ) {
      const address = at + BLOCK_HEADER.size;
      yield address;
      at = align(address + this.#size(this.#copy, address, this.#type(this.#copy, address)), 8);
    }
  }

  /** A number in a JSValue may have the same low bits as a live object address. */
  referenceAddress(value: number | bigint): number | undefined {
    if (typeof value === "number") return value || undefined;
    return holdsAddress(this.#types.encoding, value) ? addressIn(value) || undefined : undefined;
  }

  /** Code holds `value`, which can be the address of a static object or a `JSValue` with one. */
  integer(value: number | bigint): void {
    if (typeof value === "number") this.#use(value);
    else if (holdsAddress(this.#types.encoding, value)) this.#use(addressIn(value));
  }

  /** What a reference of `type` is in the copy. Its object is copied, but not yet what that refers to. */
  value(type: ValType, value: number | bigint): number | bigint {
    if (!this.#types.isReference(type)) return value;
    return typeof value === "bigint" ? this.#jsValue(value) : this.#address(value);
  }

  /**
   * The memory with everything that can be reached from the values so far, or nothing when that is more than `room` bytes
   * behind the static data.
   */
  image(room: number): Uint8Array | undefined {
    for (let next = 0; next < this.#found.length; next++) {
      if (this.#end - this.#static.end > room) return undefined;
      const address = this.#found[next]!;
      const type = this.#type(this.#copy, address);
      if (this.#types.definition(type).kind === "struct") {
        const { link } = this.#layouts.record(type);
        if (link) this.#use(this.#copy.getInt32(address + link.offset, true));
        for (const { offset, isValue } of this.#fields(type)) this.#reference(address + offset, type, isValue);
      } else this.#elements(address, this.#size(this.#copy, address, type), type);
    }
    this.#clearUnused();
    return new Uint8Array(this.#copy.buffer, 0, this.#end);
  }

  /** Evaluate only after tracing has completed. Include static owners in alias checks,
   * but never resize them: the code may contain their addresses. */
  project(projection: StartupProjection, key: (index: number) => number | undefined) {
    const source = this.#source;
    const type = (address: number) => this.#type(source, address);
    const fieldAt = (address: number, field: number) => this.#layouts.record(type(address)).fields[field]!;
    const layouts = this.#layouts;
    const statics = this.#found.filter((a) => a < this.#static.end);
    const moved = this.#moved;
    const changes = projection({
      *objects() {
        yield* statics;
        yield* moved.keys();
      },
      type,
      key,
      reference: (address, field) => {
        const { offset, storage } = fieldAt(address, field);
        if (storage === "i32") return source.getInt32(address + offset, true) || undefined;
        if (storage !== "i64") return;
        const value = source.getBigInt64(address + offset, true);
        return this.referenceAddress(value);
      },
      integer(address, field) {
        const { offset, storage } = fieldAt(address, field);
        return storage === "i32" ? source.getInt32(address + offset, true) : undefined;
      },
      *elements(address) {
        const { elements, length, elementSize } = layouts.sequence(type(address));
        if (elements.storage !== "i32") throw new Error("Expected an array of descriptor references");
        const count = source.getInt32(address + length.offset, true);
        for (let i = 0; i < count; i++) {
          const cell = source.getInt32(address + elements.offset + i * elementSize, true);
          if (cell) yield cell;
        }
      },
    });
    return new Map([...changes].filter(([address]) => moved.has(address)));
  }

  /** The static object at `address` is in use, if there is one. */
  #use(address: number): void {
    if (this.#unused.delete(address)) this.#found.push(address);
  }

  /** The static objects that are not in use become zeros. Those that lie together become one block, a sequence of numbers. */
  #clearUnused(): void {
    if (this.#filler === undefined) return;
    const { elementSize, length } = this.#layouts.sequence(this.#filler);
    const number = this.#types.range(this.#filler).first;
    let gap: number | undefined;
    const close = (end: number): void => {
      if (gap === undefined) return;
      new Uint8Array(this.#copy.buffer).fill(0, gap, end);
      this.#copy.setInt32(gap + HEADER_TYPE.offset, number, true);
      this.#copy.setInt32(gap + length.offset, (end - gap) / elementSize, true);
      gap = undefined;
    };
    for (const address of this.#staticObjects()) {
      const block = address - BLOCK_HEADER.size;
      const unused = this.#unused.has(address);
      // Copy collection resumes at textEnd. A filler must never span that address.
      if (!unused || block === this.#static.textEnd) close(block);
      if (unused) gap ??= address;
    }
    close(this.#static.end);
  }
  /** Whether an object of `type` is a length and numbers behind it, so that it can be as small as any other. */
  #isNumbers(type: number): boolean {
    if (this.#types.definition(type).kind === "struct") return false;
    return (
      !this.#types.isReference(this.#types.sequence(type).element) && !this.#layouts.sequence(type).elements.offset
    );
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
    const address = addressIn(value);
    const row = this.extensions?.get(address);
    const tag = row ? this.#types.tags(row.type).first : Number(value >> 32n);
    return jsValue(tag, this.#address(address));
  }

  #address(address: number): number {
    if (address < this.#static.end) {
      this.#use(address);
      return address;
    }
    const known = this.#moved.get(address);
    if (known !== undefined) return known;
    const start = address - BLOCK_HEADER.size;
    const bytes = BLOCK_HEADER.size + this.#size(this.#source, address, this.#type(this.#source, address));
    const target = this.#end;
    const extension = this.extensions?.get(address);
    const layout = extension && this.#layouts.record(extension.type);
    this.#end = align(target + (layout ? BLOCK_HEADER.size + layout.size : bytes), 8);
    this.#copy = withRoom(this.#copy, this.#end);
    new Uint8Array(this.#copy.buffer).set(new Uint8Array(this.#source.buffer, start, bytes), target);
    const moved = target + BLOCK_HEADER.size;
    if (extension && layout) {
      // The ordinary field walk below relocates these references too. The
      // optional retirement flag begins at zero in the fresh output buffer.
      this.#copy.setInt32(moved + HEADER_TYPE.offset, this.#types.range(extension.type).first, true);
      extension.cells.forEach((cell, index) => {
        const field = layout.fields[extension.offset + index]!;
        if (field.storage !== "i32") throw new Error("Expected a descriptor address");
        this.#copy.setInt32(moved + field.offset, cell ?? 0, true);
      });
    }
    this.#moved.set(address, moved);
    this.#found.push(moved);
    return moved;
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
