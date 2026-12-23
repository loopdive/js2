// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The functions that build, fill and copy records and sequences, each added to the module at its first use.
// The allocator hands out zero memory, so a constructor writes only what is not zero.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { JS_NULL } from "../../shared/contracts/quickjs-layout.js";
import { addBumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, i64, loop, op, set, tee, trapIf } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import {
  type FieldLayout,
  HEADER_COUNT,
  HEADER_TYPE,
  type Layouts,
  load,
  type SequenceLayout,
  store,
} from "./record-layout.js";

/** The longest sequence: its size in bytes stays below 2 GiB, which `__alloc` needs, for every element size. */
const MAX_LENGTH = 0x0fffffff;

export class Heap {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #firstFree: number;
  readonly #helpers = new Map<string, number>();
  #allocate: number | undefined;

  constructor(sink: ModuleSink, types: DeclaredTypes, layouts: Layouts, firstFree: number) {
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#firstFree = firstFree;
  }

  #helper(name: string, params: ValType[], results: ValType[], locals: ValType[], body: () => Instr[]): number {
    let index = this.#helpers.get(name);
    if (index === undefined) {
      index = this.#sink.addFunction(name, { kind: "func", params, results }, locals, body());
      this.#helpers.set(name, index);
    }
    return index;
  }

  /** `[payload bytes] -> []`: a new block of `type` in `address`, its header written but for the length of a sequence. */
  #block(type: number, address: number): Instr[] {
    this.#allocate ??= addBumpAllocator(this.#sink, this.#firstFree);
    return [call(this.#allocate), set(address), ...header(address, HEADER_TYPE, [i32(this.#types.range(type).first)])];
  }

  /** `[fields…] -> [address]`. */
  record(type: number): number {
    const params = this.#types.record(type).fields.map((field) => this.#types.carrier(field.type));
    const address = params.length;
    return this.#helper(`__new_${type}`, params, [I32], [I32], () => {
      const { size, words, fields } = this.#layouts.record(type);
      return [
        i32(size),
        ...this.#block(type, address),
        ...header(address, HEADER_COUNT, [i32(1)]),
        ...words.flatMap(({ offset, value }) => [get(address), i32(value), ...store({ storage: "i32", offset })]),
        ...fields.flatMap((field, index) => [get(address), get(index), ...store(field)]),
        get(address),
      ];
    });
  }

  /** The carrier of a value the sequence stores. */
  #element(type: number): ValType {
    const { element } = this.#types.sequence(type);
    return element.kind === "i8" || element.kind === "i16" ? I32 : this.#types.carrier(element);
  }

  /** `[length] -> [address]`: every element is its type's default. */
  sequence(type: number): number {
    if (!this.#types.isValue(this.#types.sequence(type).element)) return this.zeroed(type);
    return this.#helper(`__new_nulls_${type}`, [I32], [I32], [], () => [i64(JS_NULL), get(0), call(this.filled(type))]);
  }

  /** `[value, length] -> [address]`. */
  filled(type: number): number {
    const [value, length, address] = [0, 1, 2];
    return this.#helper(`__new_filled_${type}`, [this.#element(type), I32], [I32], [I32], () => [
      get(length),
      call(this.zeroed(type)),
      tee(address),
      i32(0),
      get(value),
      get(length),
      call(this.fill(type)),
      get(address),
    ]);
  }

  /** `[length] -> [address]`: every element is zero, which a `JSValue` never is. */
  zeroed(type: number): number {
    const [length, address] = [0, 1];
    return this.#helper(`__new_${type}`, [I32], [I32], [I32], () => {
      const { elements, elementSize, length: lengthField } = this.#layouts.sequence(type);
      const inHeader = lengthField === HEADER_COUNT;
      return [
        get(length),
        i32(MAX_LENGTH),
        op("i32.gt_u"),
        trapIf(),
        get(length),
        i32(elementSize),
        op("i32.mul"),
        i32(elements.offset),
        op("i32.add"),
        ...this.#block(type, address),
        ...header(address, HEADER_COUNT, [inHeader ? get(length) : i32(1)]),
        ...(inHeader ? [] : [get(address), get(length), ...store(lengthField)]),
        get(address),
      ];
    });
  }

  /** `[sequence, start, value, count] -> []`. */
  fill(type: number): number {
    const layout = this.#layouts.sequence(type);
    const [sequence, start, value, count, at, end] = [0, 1, 2, 3, 4, 5];
    return this.#helper(`__fill_${type}`, [I32, I32, this.#element(type), I32], [], [I32, I32], () => [
      ...checkRange(sequence, start, count, layout),
      ...elementAddress(sequence, start, layout),
      tee(at),
      get(count),
      i32(layout.elementSize),
      op("i32.mul"),
      op("i32.add"),
      set(end),
      loop([
        get(at),
        get(end),
        op("i32.eq"),
        { op: "br_if", depth: 1 },
        get(at),
        get(value),
        ...store({ storage: layout.elements.storage, offset: 0 }),
        get(at),
        i32(layout.elementSize),
        op("i32.add"),
        set(at),
      ]),
    ]);
  }

  /** `[target, targetStart, source, sourceStart, count] -> []`; the ranges may overlap. */
  copy(to: number, from: number): number {
    const layouts = { to: this.#layouts.sequence(to), from: this.#layouts.sequence(from) };
    if (layouts.to.elements.storage !== layouts.from.elements.storage)
      throw new Error("linear backend: a copy from addresses to values is not supported");
    const [target, targetStart, source, sourceStart, count] = [0, 1, 2, 3, 4];
    return this.#helper(`__copy_${to}_${from}`, [I32, I32, I32, I32, I32], [], [], () => [
      ...checkRange(target, targetStart, count, layouts.to),
      ...checkRange(source, sourceStart, count, layouts.from),
      ...elementAddress(target, targetStart, layouts.to),
      ...elementAddress(source, sourceStart, layouts.from),
      get(count),
      i32(layouts.to.elementSize),
      op("i32.mul"),
      op("memory.copy"),
    ]);
  }
}

/** Write a word of the header of the block in `address`. */
function header(address: number, { offset, storage }: FieldLayout, value: Instr[]): Instr[] {
  return [get(address), i32(-offset), op("i32.sub"), ...value, ...store({ offset: 0, storage })];
}

/** Traps for null, and unless `[start, start + count)` lies in the sequence. */
function checkRange(sequence: number, start: number, count: number, layout: SequenceLayout): Instr[] {
  const wide = op("i64.extend_i32_u");
  return [
    get(sequence),
    op("i32.eqz"),
    trapIf(),
    get(start),
    wide,
    get(count),
    wide,
    op("i64.add"),
    get(sequence),
    ...load(layout.length),
    wide,
    op("i64.gt_u"),
    trapIf(),
  ];
}
function elementAddress(sequence: number, index: number, { elements, elementSize }: SequenceLayout): Instr[] {
  return [
    get(sequence),
    i32(elements.offset),
    op("i32.add"),
    get(index),
    i32(elementSize),
    op("i32.mul"),
    op("i32.add"),
  ];
}
