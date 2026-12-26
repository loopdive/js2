// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441, #9466, #9665) How far the heap grows before the collector (`collector.ts`) runs again. It copies what may move
// behind the top of the heap, so in all cases the limit leaves room for that.

import type { Instr } from "../../wasm/model/instructions.js";
import type { BumpAllocator } from "./bump-allocator.js";
import { call, get, I32, i32, op } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

/**
 * The heap doubles before all of it is collected again, and it grows by this many bytes at least. A collection before a call
 * reads everything that a small program keeps, one in a loop only what may refer to what its passes made.
 */
export const LEAST_GROWTH = { call: 1 << 22, loop: 1 << 20 } as const;
/**
 * The next collection of the whole heap comes before this address where it can: it copies all that is in use, for which the
 * 4 GB have no room from 2 GB on, and the calls until then need some, too.
 */
const LAST_FULL_LIMIT = 0x78000000;

/** The first limit in front of a call or a pass of a loop when the static objects end at `staticEnd`. */
export const firstLimit = (before: keyof typeof LEAST_GROWTH, staticEnd: number): number =>
  staticEnd + Math.max(LEAST_GROWTH[before], staticEnd);

/** `[] -> [i32]`; both run twice. */
const smaller = (a: readonly Instr[], b: readonly Instr[]): Instr[] => [
  ...[...a, ...b, ...a, ...b],
  ...[op("i32.lt_u"), op("select")],
];
export const larger = (a: readonly Instr[], b: readonly Instr[]): Instr[] => [
  ...[...a, ...b, ...a, ...b],
  ...[op("i32.gt_u"), op("select")],
];

export class CollectionLimits {
  readonly #sink: ModuleSink;
  readonly #allocator: BumpAllocator;

  constructor(sink: ModuleSink, allocator: BumpAllocator) {
    this.#sink = sink;
    this.#allocator = allocator;
  }

  /** `[] -> [bytes]`: the addresses behind the heap, divided by `parts`. */
  rest(parts: number): Instr[] {
    return [i32(0), this.#allocator.top, op("i32.sub"), i32(parts), op("i32.div_u")];
  }
  /** `[] -> [address]`: where the heap has grown by `growth`, but as much room as that, and more, is left. */
  #after(growth: readonly Instr[]): Instr[] {
    const body = (): Instr[] => [...smaller([get(0)], this.rest(3)), this.#allocator.top, op("i32.add")];
    return [...growth, call(this.#sink.helper("__limit_after", [I32], [I32], [], body))];
  }
  /** `[] -> [address]`: where the heap has doubled. */
  doubled(before: keyof typeof LEAST_GROWTH): Instr[] {
    return this.#after(larger([this.#allocator.top], [i32(LEAST_GROWTH[before])]));
  }
  /** `[] -> [address]`: the same before {@link LAST_FULL_LIMIT}, but a little room is left in any case. */
  full(): Instr[] {
    const least = [this.#allocator.top, i32(LEAST_GROWTH.call), op("i32.add")];
    const body = (): Instr[] => smaller(this.doubled("call"), larger([i32(LAST_FULL_LIMIT)], least));
    return [call(this.#sink.helper("__next_full_limit", [], [I32], [], body))];
  }
  /**
   * `[] -> [address]`: where the newer objects of a heap of `size` bytes are collected. An older sequence that refers to one
   * of them is read as a whole, so the more there is the more has to be new.
   */
  newer(size: readonly Instr[]): Instr[] {
    return this.#after(larger([...size, i32(3), op("i32.shr_u")], [i32(LEAST_GROWTH.call)]));
  }
}
