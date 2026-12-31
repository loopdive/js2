// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The functions that build, fill and copy records and sequences, each added to the module at its first use.
// The allocator hands out zero memory, so a constructor writes only what is not zero.
//
// (#9205) A record that nothing reaches any more when its function ends goes on a list of its type, where the next one of
// that kind takes its block from. The list goes through the count of the header, which nothing reads in a record.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { AdjacentBlocks } from "./adjacent-blocks.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import type { FreeRecords } from "./free-records.js";
import { call, get, I32, i32, i64, LEAVE, loop, op, set, tee, trapIf, when } from "./emit.js";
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
import { copyUnits } from "./short-unit-copy.js";
import { addressOf } from "./weak-records.js";

/** The most fields one function gets: with an address that is 1,000 parameters, above which V8 refuses a module. */
const MAX_FIELDS = 999;

export class Heap {
  readonly adjacent: AdjacentBlocks;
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
    this.adjacent = new AdjacentBlocks(sink, allocator);
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#regions = regions;
    this.#allocator = allocator;
    this.#free = free;
  }

  #tag(type: number, address: number) {
    return header(address, HEADER_TYPE, [i32(this.#types.range(type).first)]);
  }

  #fresh(type: number, address: number) {
    return [call(this.#allocator.allocate), set(address), ...this.#tag(type, address)];
  }

  /** `[fields…] -> [address]`. */
  record(type: number): Instr[] {
    return this.#record(`__new_${type}`, type);
  }

  /** The same in the block of a record that is no longer in use, where there is one. */
  temporaryRecord(type: number): Instr[] {
    const free = this.#free.of(type);
    return this.#record(`__new_temporary_${type}`, type, (address) => [
      free.read,
      tee(address),
      when(
        [...headerWord(address, HEADER_COUNT), ...load({ ...HEADER_COUNT, offset: 0 }), free.write],
        [i32(this.#layouts.record(type).size), ...this.#fresh(type, address)],
      ),
    ]);
  }

  /** Only a temporary record supplies its own way to acquire the payload address. */
  #record(name: string, type: number, block?: (address: number) => Instr[]): Instr[] {
    const params = this.#types.record(type).fields.map((field) => this.#types.carrier(field.type));
    // The last fields are on top of the stack, so they come first.
    let first = Math.max(0, params.length - MAX_FIELDS);
    const code = [call(this.#newRecord(name, type, params.slice(first), first, block))];
    while (first > 0) {
      const end = first;
      first = Math.max(0, end - MAX_FIELDS);
      code.push(call(this.#earlierFields(type, params.slice(first, end), first)));
    }
    return code;
  }

  /** `[fields from first…] -> [address]`: a new record, with zero in the fields before `first`. */
  #newRecord(
    name: string,
    type: number,
    params: ValType[],
    first: number,
    block?: (address: number) => Instr[],
  ): number {
    const address = params.length;
    const { size, words } = this.#layouts.record(type);
    const fields = () => [
      ...header(address, HEADER_COUNT, [i32(1)]),
      ...words.flatMap(({ offset, value }) => [get(address), i32(value), ...store({ storage: "i32", offset })]),
      ...this.#storeFields(type, first, address),
    ];
    const index = this.#sink.helper(name, params, [I32], [I32], () => [
      ...(block ? block(address) : [i32(size), ...this.#fresh(type, address)]),
      ...fields(),
    ]);
    if (!block && !first) this.adjacent.register(index, size, params, () => [...this.#tag(type, address), ...fields()]);
    return index;
  }

  /** The `code` of a tidy function, and the memory it allocated goes. The local `start` is for its beginning. */
  leavingNothing(code: Instr, start: number): Instr[] {
    return [this.#allocator.top, set(start), code, ...this.#allocator.releaseAny(get(start))];
  }
  /** `[] -> []`: the record in the local `address`, or none where that is 0, is no longer in use. */
  giveBack(type: number, address: number): Instr[] {
    return [get(address), when([get(address), call(this.#giveBackBlock(type))])];
  }

  /** `[address] -> []`: the record is the first one to use again, unless it is older than the innermost region. */
  #giveBackBlock(type: number): number {
    const free = this.#free.of(type);
    return this.#sink.helper(`__free_${type}`, [I32], [], [], () => [
      ...[...this.#regions.isOlder(0), when([op("return")])],
      ...header(0, HEADER_COUNT, [free.read]),
      get(0),
      free.write,
    ]);
  }

  /** `[value of `type`] -> [address]`, or 0 for a value that is no object. */
  addressOf(type: ValType): Instr[] {
    return addressOf(type, this.#sink, this.#types);
  }
  /** The type of the JavaScript objects whose blocks come back (`giveBackObject`), if any do. */
  get reusedObject(): number | undefined {
    return this.#free.object;
  }
  /**
   * (#9568) `[] -> []`: the object in the local `address`, or none where that is 0, is no longer in use. It stays where it
   * is of another type, or where its properties are in a table, because a cache of the runtime can refer to it then.
   */
  giveBackObject(address: number): Instr[] {
    const type = this.reusedObject;
    if (type === undefined) return [];
    const { fields } = this.#layouts.record(type);
    const body = (): Instr[] => [
      ...headerWord(0, HEADER_TYPE),
      ...load({ ...HEADER_TYPE, offset: 0 }),
      i32(this.#types.range(type).first),
      op("i32.ne"),
      get(0),
      ...load(fields[1]!),
      op("i32.or"),
      when([op("return")]),
      get(0),
      call(this.#giveBackBlock(type)),
    ];
    return [get(address), when([get(address), call(this.#sink.helper("__free_object", [I32], [], [], body))])];
  }

  /** `[fields from first…, address] -> [address]`. */
  #earlierFields(type: number, params: ValType[], first: number): number {
    return this.#sink.helper(`__new_${type}_from_${first}`, [...params, I32], [I32], [], () =>
      this.#storeFields(type, first, params.length),
    );
  }

  /** `[] -> [address]`: the first `count` locals become the fields from `first` of the record in the local `count`. */
  #storeFields(type: number, first: number, count: number): Instr[] {
    const fields = this.#layouts.record(type).fields.slice(first, first + count);
    return [...fields.flatMap((field, index) => [get(count), get(index), ...store(field)]), get(count)];
  }

  /** The carrier of a value the sequence stores. */
  #element(type: number): ValType {
    const { element } = this.#types.sequence(type);
    return element.kind === "i8" || element.kind === "i16" ? I32 : this.#types.carrier(element);
  }

  /** `[length] -> [address]`: every element is its type's default. */
  sequence(type: number): number {
    const element = this.#types.defaultElement(type);
    if (!this.#types.isValue(element) || this.#types.encoding.nil === 0n) return this.zeroed(type);
    return this.#sink.helper(`__new_nulls_${type}`, [I32], [I32], [], () => [
      i64(this.#types.encoding.nil),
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

  /** `[length] -> [address]`: every element is zero. */
  zeroed(type: number): number {
    const [length, address] = [0, 1];
    const { elements, elementSize, length: lengthField, longest } = this.#layouts.sequence(type);
    const inHeader = lengthField === HEADER_COUNT;
    const fields = () => [
      ...header(address, HEADER_COUNT, [inHeader ? get(length) : i32(1)]),
      ...(inHeader ? [] : [get(address), get(length), ...store(lengthField)]),
      get(address),
    ];
    const index = this.#sink.helper(`__new_${type}`, [I32], [I32], [I32], () => [
      get(length),
      i32(longest),
      op("i32.gt_u"),
      trapIf(),
      get(length),
      i32(elementSize),
      op("i32.mul"),
      i32(elements.offset),
      op("i32.add"),
      ...this.#fresh(type, address),
      ...fields(),
    ]);
    this.adjacent.register(
      index,
      (n) => (n >= 0 && n <= longest ? n * elementSize + elements.offset : undefined),
      [I32],
      () => [...this.#tag(type, address), ...fields()],
    );
    return index;
  }

  /** `[sequence, start, value, count] -> []`. */
  fill(type: number): number {
    const layout = this.#layouts.sequence(type);
    const [sequence, start, value, count, first] = [0, 1, 2, 3, 4];
    const locals = { value, count, first, at: 5, end: 6, stop: 7, size: 8 };
    const bytes = [get(count), i32(layout.elementSize), op("i32.mul")];
    return this.#sink.helper(`__fill_${type}`, [I32, I32, this.#element(type), I32], [], Array(5).fill(I32), () => [
      ...checkNonNullRange(sequence, start, count, layout),
      ...this.#regions.written(sequence, value, this.#types.sequence(type).element),
      ...elementAddress(sequence, start, layout),
      ...(layout.elementSize === 1
        ? [get(value), get(count), op("memory.fill")]
        : [
            set(first),
            get(value),
            ...(ARE_BITS_ZERO[layout.elements.storage] ?? [op("i32.eqz")]),
            when([get(first), i32(0), ...bytes, op("memory.fill")], fillElements(locals, bytes, layout)),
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
      ...(layouts.to.elements.storage === "i16"
        ? copyUnits(targetStart, sourceStart, count)
        : [get(count), i32(layouts.to.elementSize), op("i32.mul"), op("memory.copy")]),
    ]);
  }
}

/** Write a word of the header of the block in `address`. */
function header(address: number, field: FieldLayout, value: Instr[]): Instr[] {
  return [...headerWord(address, field), ...value, ...store({ ...field, offset: 0 })];
}
/** `[] -> [address]`: where the header field lies, which is before the address of the object. */
const headerWord = (address: number, { offset }: FieldLayout): Instr[] => [get(address), i32(-offset), op("i32.sub")];

/** `[element] -> [i32]`: whether all of its bytes are zero, which those of `-0` are not. An i32 needs no entry. */
const ARE_BITS_ZERO: Partial<Record<SequenceLayout["elements"]["storage"], readonly Instr[]>> = {
  i64: [op("i64.eqz")],
  f32: [op("i32.reinterpret_f32"), op("i32.eqz")],
  f64: [op("i64.reinterpret_f64"), op("i64.eqz")],
};

/** A shorter range is stored one by one: V8 enters a function of its own for `memory.copy`, which takes about 5 ns. */
const COPIED_FROM = 96;
/** How many elements of a longer range are stored one by one, for the copies to begin with. */
const FIRST_ELEMENTS = 32;

type FillLocals = Readonly<Record<"value" | "count" | "first" | "at" | "end" | "stop" | "size", number>>;

/**
 * Stores `value` into the `bytes` from the address `first` on. In a long range, `memory.copy` puts all that is filled
 * behind itself, over and over: 32 elements become 64, 128, 256 and so on.
 */
function fillElements(locals: FillLocals, bytes: readonly Instr[], { elements, elementSize }: SequenceLayout): Instr[] {
  const { value, count, first, at, end, stop, size } = locals;
  const advance = (step: Instr): Instr[] => [get(at), step, op("i32.add"), set(at)];
  const leaveAt = (address: number): Instr[] => [get(at), get(address), op("i32.eq"), LEAVE];
  const filled = [get(at), get(first), op("i32.sub")];
  const missing = [get(end), get(at), op("i32.sub")];
  return [
    get(first),
    tee(at),
    ...bytes,
    op("i32.add"),
    tee(end),
    get(first),
    i32(FIRST_ELEMENTS * elementSize),
    op("i32.add"),
    get(count),
    i32(COPIED_FROM),
    op("i32.lt_u"),
    op("select"),
    set(stop),
    loop([
      ...leaveAt(stop),
      get(at),
      get(value),
      ...store({ storage: elements.storage, offset: 0 }),
      ...advance(i32(elementSize)),
    ]),
    loop([
      ...leaveAt(end),
      get(at),
      get(first),
      ...filled,
      ...missing,
      ...filled,
      ...missing,
      op("i32.lt_u"),
      op("select"),
      tee(size),
      op("memory.copy"),
      ...advance(get(size)),
    ]),
  ];
}

/** Null traps for an empty range, too. */
const checkNonNullRange = (sequence: number, start: number, count: number, layout: SequenceLayout): Instr[] => [
  get(sequence),
  op("i32.eqz"),
  trapIf(),
  ...checkRange(sequence, start, count, layout),
];
