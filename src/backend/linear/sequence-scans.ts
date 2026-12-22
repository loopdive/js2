// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8493) The scans over character sequences in steps of 16 bytes. A sequence may end with the last byte of memory, so
// no step reads behind it: the last one reads the last 16 bytes again, which overlaps the step before.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { call, get, I32, I64, i32, i64, loop, op, set, tee, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { checkRange, elementAddress, type Layouts, type SequenceLayout } from "./record-layout.js";

const V128: ValType = { kind: "v128" };
const PLACES = 8;
const ONE_BIT_PER_BYTE = 0x0101010101010101n;
// A character has two bytes, and that is all its address is aligned to.
const loadCharacter: Instr = { op: "i32.load16_u", align: 1, offset: 0 };
const spreadCharacter: Instr = { op: "v128.load16_splat", align: 1, offset: 0 };
const loadVector: Instr = { op: "v128.load", align: 1, offset: 0 };

const leaveLoop: Instr = { op: "br_if", depth: 1 };
const giveBack = (value: Instr[]): Instr[] => [...value, op("return")];
/** `[] -> [bytes]` of as many characters as `count` leaves. */
const bytesOf = (count: Instr[]): Instr[] => [...count, i32(1), op("i32.shl")];
/** `[] -> [address]` of the character at `index`, counted from the one at the address in `base`. */
const character = (base: number, index: Instr[]): Instr[] => [get(base), ...bytesOf(index), op("i32.add")];

/** Move `at` on by `step`, but not past `last`, where the range ends with the step. */
const advance = (at: number, step: number, last: number): Instr[] => [
  get(at),
  i32(step),
  op("i32.add"),
  tee(at),
  get(last),
  get(at),
  get(last),
  op("i32.lt_u"),
  op("select"),
  set(at),
];

export class SequenceScans {
  readonly #sink: ModuleSink;
  readonly #layouts: Layouts;

  constructor(sink: ModuleSink, layouts: Layouts) {
    this.#sink = sink;
    this.#layouts = layouts;
  }

  #characters(type: number): SequenceLayout {
    const layout = this.#layouts.sequence(type);
    if (layout.elementSize !== 2) throw new Error("linear backend: a scan of other elements than characters");
    return layout;
  }

  /** `[address, address, bytes] -> [whether the bytes are the same]`: an even number of them, known to lie in memory. */
  #sameBytes(): number {
    const [a, b, bytes, at, last] = [0, 1, 2, 3, 4];
    const both = (load: Instr, offset: Instr[] = []): Instr[] =>
      [a, b].flatMap((address) => [get(address), ...offset, load]);
    const atLeast = (size: number, then: Instr[]): Instr[] => [
      get(bytes),
      i32(size),
      op("i32.ge_u"),
      when([get(bytes), i32(size), op("i32.sub"), set(last), ...then]),
    ];
    /** From `half` bytes to twice as many: the first and the last `half` bytes, which may overlap. */
    const inHalves = (half: 4 | 8): Instr[] => {
      const type = half === 8 ? "i64" : "i32";
      const load: Instr = { op: `${type}.load`, align: 1, offset: 0 };
      const differ = (offset?: Instr[]): Instr[] => [...both(load, offset), op(`${type}.xor`)];
      const inLast = differ([get(last), op("i32.add")]);
      return atLeast(half, giveBack([...differ(), ...inLast, op(`${type}.or`), op(`${type}.eqz`)]));
    };
    return this.#sink.helper("__same_bytes", [I32, I32, I32], [I32], [I32, I32], () => [
      ...atLeast(16, [
        loop([
          ...both(loadVector, [get(at), op("i32.add")]),
          op("v128.xor"),
          op("v128.any_true"),
          when(giveBack([i32(0)])),
          get(at),
          get(last),
          op("i32.eq"),
          when(giveBack([i32(1)])),
          ...advance(at, 16, last),
        ]),
      ]),
      ...inHalves(8),
      ...inHalves(4),
      get(bytes),
      op("i32.eqz"),
      when(giveBack([i32(1)])),
      ...both(loadCharacter),
      op("i32.eq"),
    ]);
  }

  /** `[a, aStart, b, bStart, count] -> [whether the elements are the same]`. */
  equal(type: number): number {
    const layout = this.#characters(type);
    const [a, aStart, b, bStart, count] = [0, 1, 2, 3, 4];
    return this.#sink.helper(`__equal_${type}`, [I32, I32, I32, I32, I32], [I32], [], () => [
      ...checkRange(a, aStart, count, layout),
      ...checkRange(b, bStart, count, layout),
      ...elementAddress(a, aStart, layout),
      ...elementAddress(b, bStart, layout),
      ...bytesOf([get(count)]),
      call(this.#sameBytes()),
    ]);
  }

  /** `[a, aStart, b, bStart, length, from, last] -> [the first place where the elements of b stand in a, or -1]`. */
  search(type: number): number {
    const layout = this.#characters(type);
    const [a, aStart, b, bStart, length, place, last] = [0, 1, 2, 3, 4, 5, 6];
    // `places` has a byte for each of the eight places in turn, zero where `b` cannot stand.
    const [count, step, head, tail, needle, hit, places, first, final, hits] = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
    const params = [I32, I32, I32, I32, I32, I32, I32];
    const locals = [I32, I32, I32, I32, I32, I32, I64, V128, V128, V128];
    const lengthLessOne = [get(length), i32(1), op("i32.sub")];
    /** Give back the place `at` leaves if all of `b` stands there. */
    const tryPlace = (at: Instr[]): Instr[] => [
      ...character(head, [...at, tee(hit)]),
      get(needle),
      ...bytesOf([get(length)]),
      call(this.#sameBytes()),
      when(giveBack([get(hit)])),
    ];
    const eightPlaces = (base: number, wanted: number): Instr[] => [
      ...character(base, [get(place)]),
      loadVector,
      get(wanted),
      op("i16x8.eq"),
    ];
    const nextOfPlaces = [get(places), op("i64.ctz"), op("i32.wrap_i64"), i32(3), op("i32.shr_u")];
    // The first character alone would stop at every common letter, so the last one has to agree, too.
    const inSteps = (): Instr[] => [
      get(last),
      i32(PLACES - 1),
      op("i32.sub"),
      set(step),
      get(needle),
      spreadCharacter,
      set(first),
      ...character(needle, lengthLessOne),
      spreadCharacter,
      set(final),
      loop([
        ...eightPlaces(head, first),
        ...eightPlaces(tail, final),
        op("v128.and"),
        tee(hits),
        get(hits),
        op("i8x16.narrow_i16x8_s"),
        { op: "i64x2.extract_lane", lane: 0 },
        i64(ONE_BIT_PER_BYTE),
        op("i64.and"),
        set(places),
        loop([
          get(places),
          op("i64.eqz"),
          leaveLoop,
          ...tryPlace([get(place), ...nextOfPlaces, op("i32.add")]),
          get(places),
          get(places),
          i64(1n),
          op("i64.sub"),
          op("i64.and"),
          set(places),
        ]),
        get(place),
        get(step),
        op("i32.eq"),
        when(giveBack([i32(-1)])),
        ...advance(place, PLACES, step),
      ]),
    ];
    return this.#sink.helper(`__search_${type}`, params, [I32], locals, () => [
      get(last),
      get(place),
      op("i32.lt_s"),
      when(giveBack([i32(-1)])),
      ...checkRange(b, bStart, length, layout),
      get(last),
      get(length),
      op("i32.add"),
      set(count),
      ...checkRange(a, aStart, count, layout),
      ...elementAddress(b, bStart, layout),
      set(needle),
      ...elementAddress(a, aStart, layout),
      set(head),
      ...character(head, lengthLessOne),
      set(tail),
      get(last),
      get(place),
      op("i32.sub"),
      i32(PLACES - 1),
      op("i32.ge_s"),
      when(inSteps()),
      loop([
        get(place),
        get(last),
        op("i32.gt_s"),
        leaveLoop,
        ...character(head, [get(place)]),
        loadCharacter,
        get(needle),
        loadCharacter,
        op("i32.eq"),
        when(tryPlace([get(place)])),
        get(place),
        i32(1),
        op("i32.add"),
        set(place),
      ]),
      i32(-1),
    ]);
  }
}
