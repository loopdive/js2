// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9665) The older objects that got a reference to a newer one since the last collection between two calls, each once: a
// table in a block of its own behind the older objects. It names whole objects, because the collector may write each
// reference only once. When too many come together there is no table.

import type { Instr } from "../../wasm/model/instructions.js";
import type { BumpAllocator } from "./bump-allocator.js";
import { call, get, I32, i32, loop, op, readGlobal, set, tee, when, writeGlobal } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { load, store } from "./record-layout.js";

const SLOT_BITS = 14;
const SLOT_BYTES = 4;
const TABLE_BYTES = SLOT_BYTES << SLOT_BITS;
/** An address goes into one of so many slots, or the table counts as full. */
const PROBES = 16;
/** Spreads the addresses over the table: 2^32 divided by the golden ratio. */
const SPREAD = 0x9e3779b1 | 0;
const SLOT = { storage: "i32", offset: 0 } as const;

export class RememberedObjects {
  readonly #sink: ModuleSink;
  readonly #allocator: BumpAllocator;
  /** The global with the address of the table, or 0. */
  readonly #table: number;

  constructor(sink: ModuleSink, allocator: BumpAllocator) {
    this.#sink = sink;
    this.#allocator = allocator;
    this.#table = sink.addGlobal({ name: "__heap_remembered", type: I32, mutable: true, init: [i32(0)] });
  }

  /** `[] -> [i32]`: whether the table names every such object. */
  get areKnown(): Instr {
    return readGlobal(this.#table);
  }
  /** `[] -> []`: there is no table any more. */
  forget(): Instr[] {
    return [i32(0), writeGlobal(this.#table)];
  }
  /** `[] -> []`: an empty table at the top of the heap, behind which memory is zero. */
  begin(): Instr[] {
    const table = [...this.#allocator.claim(i32(TABLE_BYTES)), writeGlobal(this.#table)];
    return [...this.#allocator.reserve([i32(TABLE_BYTES)]), when(table, this.forget())];
  }

  /** `[address] -> []`: of an older object. */
  add(): Instr {
    const [address, slot, probes] = [0, 1, 2];
    const firstSlot = [get(address), i32(SPREAD), op("i32.mul"), i32(32 - SLOT_BITS), op("i32.shr_u")];
    const next = [get(slot), i32(1), op("i32.add"), i32((1 << SLOT_BITS) - 1), op("i32.and"), set(slot)];
    const place = [readGlobal(this.#table), get(slot), i32(SLOT_BYTES), op("i32.mul"), op("i32.add")];
    const body = (): Instr[] => [
      ...[this.areKnown, op("i32.eqz"), when([op("return")])],
      ...[...firstSlot, set(slot)],
      loop([
        ...[...place, ...load(SLOT), get(address), op("i32.eq"), when([op("return")])],
        ...[...place, ...load(SLOT), op("i32.eqz"), when([...place, get(address), ...store(SLOT), op("return")])],
        ...[get(probes), i32(1), op("i32.add"), tee(probes), i32(PROBES), op("i32.eq")],
        when([...this.forget(), op("return")]),
        ...next,
      ]),
    ];
    return call(this.#sink.helper("__remember", [I32], [], [I32, I32], body));
  }

  /** `[] -> []`: runs `visit` with the address of each in the local `address`; the local `slot` is for the place in the table. */
  each(address: number, slot: number, visit: readonly Instr[]): Instr[] {
    return [
      ...[readGlobal(this.#table), set(slot)],
      loop([
        ...[get(slot), readGlobal(this.#table), op("i32.sub"), i32(TABLE_BYTES), op("i32.eq")],
        { op: "br_if", depth: 1 },
        ...[get(slot), ...load(SLOT), tee(address), when([...visit])],
        ...[get(slot), i32(SLOT_BYTES), op("i32.add"), set(slot)],
      ]),
    ];
  }
}
