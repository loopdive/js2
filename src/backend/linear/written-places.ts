// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10205) What the places in the list of old objects (`old-objects.ts`) refer to moves, for the collector.
//
// A new address looks like an old one, so no reference may move twice. A record is in the list once. But an element may
// be there several times, and in a sequence that is there, too. So its new address is odd until all are done.

import type { Instr } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, i64, I64, LEAVE, loop, op, set, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { ELEMENT_BITS, OBJECT_BITS, type OldObjects, PLACES } from "./old-objects.js";
import { HEADER_COUNT, load, store } from "./record-layout.js";
import { isAddress } from "./value-code.js";

/** How the collector moves things. */
export interface Moves {
  /** `[] -> [address]`: the objects behind it move. */
  readonly from: () => Instr;
  /** `[reference] -> [reference]`: where the object is in the end. */
  readonly address: () => number;
  readonly value: () => number;
  /** `[block] -> [next block]`: what the block refers to moves. */
  readonly follow: () => number;
  /** `[] -> []`: runs behind each entry. */
  readonly then: () => Instr[];
}

export class WrittenPlaces {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #old: OldObjects;
  readonly #moves: Moves;

  constructor(sink: ModuleSink, types: DeclaredTypes, old: OldObjects, moves: Moves) {
    this.#sink = sink;
    this.#types = types;
    this.#old = old;
    this.#moves = moves;
  }

  /** `[] -> []` */
  move(): Instr {
    const [at, entry] = [0, 1];
    const isRecord = [get(entry), i32(ELEMENT_BITS), op("i32.and"), op("i32.eqz")];
    const body = (): Instr[] => [
      ...this.#old.eachWritten(at, entry, [
        ...isRecord,
        when(
          [get(entry), i32(BLOCK_HEADER.size), op("i32.sub"), call(this.#moves.follow()), op("drop")],
          [get(entry), i32(0), this.#elements()],
        ),
        ...this.#moves.then(),
      ]),
      ...this.#old.eachWritten(at, entry, [...isRecord, when([], [get(entry), i32(1), this.#elements()])]),
    ];
    return call(this.#sink.helper("__move_written", [], [], [I32, I32], body));
  }

  /** `[entry, whether all others are done] -> []` */
  #elements(): Instr {
    const [entry, isLast, count] = [0, 1, 2];
    const is = (number: number, bits: number): Instr[] => [
      get(entry),
      i32(bits),
      op("i32.and"),
      i32(number),
      op("i32.eq"),
    ];
    const range = [get(entry), get(count), get(isLast)];
    const ofSequence = [get(entry), i32(~OBJECT_BITS), op("i32.and"), ...load(HEADER_COUNT)];
    const body = (): Instr[] => [
      ...[...is(ELEMENT_BITS, ELEMENT_BITS), when(ofSequence, [i32(1)], I32), set(count)],
      ...[...is(PLACES.values, OBJECT_BITS), ...is(PLACES.value, ELEMENT_BITS), op("i32.or")],
      when([...range, this.#values()], [...range, this.#addresses()]),
    ];
    return call(this.#sink.helper("__move_written_elements", [I32, I32], [], [I32], body));
  }

  /** `[entry, count, whether all others are done] -> []` */
  #values(): Instr {
    const value = 4;
    const low = (bits: bigint, by: "i64.and" | "i64.or"): Instr[] => [get(value), i64(bits), op(by)];
    const isNew = [get(value), op("i32.wrap_i64"), this.#moves.from(), op("i32.ge_u")];
    return this.#each(
      "i64",
      [...[set(value), ...isAddress(this.#types.encoding, value)], when([...low(~1n, "i64.and")], [get(value)], I64)],
      [
        set(value),
        ...isAddress(this.#types.encoding, value),
        when([
          ...[...low(1n, "i64.and"), op("i64.eqz")],
          when([
            ...[get(value), call(this.#moves.value()), set(value)],
            ...[...isNew, when([...low(1n, "i64.or"), set(value)])],
          ]),
        ]),
        get(value),
      ],
    );
  }
  /** The same for elements that are addresses. */
  #addresses(): Instr {
    const address = 4;
    const isOdd = [get(address), i32(1), op("i32.and")];
    return this.#each(
      "i32",
      [i32(~1), op("i32.and")],
      [
        ...[set(address), ...isOdd, op("i32.eqz")],
        when([
          ...[get(address), call(this.#moves.address()), set(address)],
          ...[get(address), get(address), this.#moves.from(), op("i32.ge_u"), op("i32.or"), set(address)],
        ]),
        get(address),
      ],
    );
  }
  /** `last` and `first` are `[element] -> [element]`, and may use the local 4. */
  #each(storage: "i32" | "i64", last: readonly Instr[], first: readonly Instr[]): Instr {
    const [at, count, isLast, end] = [0, 1, 2, 3];
    const [type, size] = storage === "i64" ? [I64, 8] : [I32, 4];
    const element = { storage, offset: 0 } as const;
    const body = (): Instr[] => [
      // An element that is an address lies at a multiple of four, a sequence and a value at one of eight.
      ...[get(at), i32(storage === "i64" ? ~OBJECT_BITS : ~ELEMENT_BITS), op("i32.and"), set(at)],
      ...[get(at), get(count), i32(size), op("i32.mul"), op("i32.add"), set(end)],
      loop([
        ...[get(at), get(end), op("i32.eq"), LEAVE],
        get(at),
        ...[get(isLast), when([get(at), ...load(element), ...last], [get(at), ...load(element), ...first], type)],
        ...store(element),
        ...[get(at), i32(size), op("i32.add"), set(at)],
      ]),
    ];
    return call(this.#sink.helper(`__move_written_${storage}`, [I32, I32, I32], [], [I32, type], body));
  }
}
