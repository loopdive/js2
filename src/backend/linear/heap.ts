// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The functions that build, fill and copy records and sequences, each added to the module at its first use.
// The allocator hands out zero memory, so a constructor writes only what is not zero.
//
// (#9205) A record that nothing reaches any more when its function ends goes on a list of its type, where the next one of
// that kind takes its block from. The list goes through the count of the header, which nothing reads in a record.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { JS_NULL } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import type { FreeRecords } from "./free-records.js";
import { call, get, I32, i32, i64, loop, op, set, tee, trapIf, when } from "./emit.js";
import type { MemoryRegions } from "./memory-regions.js";
import type { ModuleSink } from "./module-sink.js";
import {
  checkRange,
  elementAddress,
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
  readonly #regions: MemoryRegions;
  readonly #allocator: BumpAllocator;
  readonly #free: FreeRecords;

  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    layouts: Layouts,
    regions: MemoryRegions,
    allocator: BumpAllocator,
    free: FreeRecords,
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#regions = regions;
    this.#allocator = allocator;
    this.#free = free;
  }

  /** `[payload bytes] -> []`: a new block of `type` in `address`, its header written but for the length of a sequence. */
  #block(type: number, address: number): Instr[] {
    return [
      call(this.#allocator.allocate),
      set(address),
      ...header(address, HEADER_TYPE, [i32(this.#types.range(type).first)]),
    ];
  }

  /** `[fields…] -> [address]`. */
  record(type: number): number {
    return this.#record(`__new_${type}`, type, (address) => [
      i32(this.#layouts.record(type).size),
      ...this.#block(type, address),
    ]);
  }
  /** The same in the block of a record that is no longer in use, where there is one. */
  temporaryRecord(type: number): number {
    const free = this.#free.of(type);
    return this.#record(`__new_temporary_${type}`, type, (address) => [
      free.read,
      tee(address),
      when(
        [...headerWord(address, HEADER_COUNT), ...load({ ...HEADER_COUNT, offset: 0 }), free.write],
        [i32(this.#layouts.record(type).size), ...this.#block(type, address)],
      ),
    ]);
  }
  /** `block` puts the address of a block of `type` in the local. */
  #record(name: string, type: number, block: (address: number) => Instr[]): number {
    const params = this.#types.record(type).fields.map((field) => this.#types.carrier(field.type));
    const address = params.length;
    return this.#sink.helper(name, params, [I32], [I32], () => {
      const { words, fields } = this.#layouts.record(type);
      return [
        ...block(address),
        ...header(address, HEADER_COUNT, [i32(1)]),
        ...words.flatMap(({ offset, value }) => [get(address), i32(value), ...store({ storage: "i32", offset })]),
        ...fields.flatMap((field, index) => [get(address), get(index), ...store(field)]),
        get(address),
      ];
    });
  }
  /** `[] -> []`: the record in the local `address`, or none where that is 0, is no longer in use. */
  giveBack(type: number, address: number): Instr[] {
    const free = this.#free.of(type);
    const body = (): Instr[] => [...header(0, HEADER_COUNT, [free.read]), get(0), free.write];
    return [get(address), when([get(address), call(this.#sink.helper(`__free_${type}`, [I32], [], [], body))])];
  }

  /** The carrier of a value the sequence stores. */
  #element(type: number): ValType {
    const { element } = this.#types.sequence(type);
    return element.kind === "i8" || element.kind === "i16" ? I32 : this.#types.carrier(element);
  }

  /** `[length] -> [address]`: every element is its type's default. */
  sequence(type: number): number {
    if (!this.#types.isValue(this.#types.defaultElement(type))) return this.zeroed(type);
    return this.#sink.helper(`__new_nulls_${type}`, [I32], [I32], [], () => [
      i64(JS_NULL),
      get(0),
      call(this.filled(type)),
    ]);
  }

  /** `[value, length] -> [address]`. */
  filled(type: number): number {
    const [value, length, address] = [0, 1, 2];
    return this.#sink.helper(`__new_filled_${type}`, [this.#element(type), I32], [I32], [I32], () => [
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
    return this.#sink.helper(`__new_${type}`, [I32], [I32], [I32], () => {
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
    return this.#sink.helper(`__fill_${type}`, [I32, I32, this.#element(type), I32], [], [I32, I32], () => [
      ...checkNonNullRange(sequence, start, count, layout),
      ...this.#regions.written(sequence, value, this.#types.sequence(type).element),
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
    return this.#sink.helper(`__copy_${to}_${from}`, [I32, I32, I32, I32, I32], [], [], () => [
      ...checkNonNullRange(target, targetStart, count, layouts.to),
      ...checkNonNullRange(source, sourceStart, count, layouts.from),
      // What an older source refers to is older, too, or has been noticed when it was written there.
      ...(this.#regions.holdsReferences(from)
        ? this.#regions.written(target, source, { kind: "ref", typeIdx: from })
        : []),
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
function header(address: number, field: FieldLayout, value: Instr[]): Instr[] {
  return [...headerWord(address, field), ...value, ...store({ ...field, offset: 0 })];
}
/** `[] -> [address]`: where the header field lies, which is before the address of the object. */
const headerWord = (address: number, { offset }: FieldLayout): Instr[] => [get(address), i32(-offset), op("i32.sub")];

/** Null traps for an empty range, too. */
const checkNonNullRange = (sequence: number, start: number, count: number, layout: SequenceLayout): Instr[] => [
  get(sequence),
  op("i32.eqz"),
  trapIf(),
  ...checkRange(sequence, start, count, layout),
];
