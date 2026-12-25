// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9469) A record with the role `cache` keeps nothing alive. When the memory of a region is given back, the caches that
// refer to it lose their references, instead of making it stay as any other older object would.
//
// To find them, a cache that is written while a region is open joins the list of its type, once. The lists are emptied
// when the next outermost region begins: whatever the caches refer to by then is older than any region to come. The
// lists are walked only when a cache was written since the region began whose memory goes.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, i64, loop, op, set, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { type FieldLayout, type Layouts, load, store } from "./record-layout.js";
import { isAddress, unboxAddress } from "./value-code.js";

/** Ends a list, where zero says that a record is in none. */
const LAST = 1;

/** `[value of `type`] -> [i32]`: the address of the object, or zero for a value that is none. */
export function addressOf(type: ValType, sink: ModuleSink, types: DeclaredTypes): Instr[] {
  if (!types.isValue(type)) return [];
  const body = (): Instr[] => [get(0), ...unboxAddress(), i32(0), ...isAddress(types.encoding, 0), op("select")];
  return [call(sink.helper("__address_of", [types.carrier(type)], [I32], [], body))];
}

/** The records of one type, and the global with the first one of their list. */
interface List {
  readonly type: number;
  readonly first: number;
  readonly link: FieldLayout;
}

export class WeakRecords {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #allocator: BumpAllocator;
  readonly #lists: ReadonlyMap<number, List>;
  /** The global with the address that everything the caches in the lists refer to lies before. */
  readonly #behind: number;

  constructor(sink: ModuleSink, types: DeclaredTypes, layouts: Layouts, allocator: BumpAllocator) {
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#allocator = allocator;
    const lists = types.objects().flatMap((type): List[] => {
      const { link } = types.definition(type).kind === "struct" ? layouts.record(type) : {};
      if (!link) return [];
      const first = sink.addGlobal({ name: "__caches_written", type: I32, mutable: true, init: [i32(LAST)] });
      return [{ type, first, link }];
    });
    this.#lists = new Map(lists.map((list) => [list.type, list]));
    this.#behind = lists.length
      ? sink.addGlobal({ name: "__caches_behind", type: I32, mutable: true, init: [i32(0)] })
      : -1;
  }

  /** The globals with the lists: they belong to the state of the program as its memory does. */
  get globals(): readonly number[] {
    return [...this.#lists.values()].map(({ first }) => first);
  }

  /** `[address of a cache] -> []`: it is written. */
  written(type: number): Instr {
    const { first, link } = this.#lists.get(type)!;
    const body = (): Instr[] => [
      ...[this.#allocator.top, { op: "global.set", index: this.#behind } as const],
      ...[get(0), ...load(link), when([op("return")])],
      ...[get(0), { op: "global.get", index: first } as const, ...store(link)],
      ...[get(0), { op: "global.set", index: first } as const],
    ];
    return call(this.#sink.helper(`__cache_written_${type}`, [I32], [], [], body));
  }

  /** `[] -> []`: the cache of `type` in the local `record` refers to nothing. */
  empty(type: number, record: number): Instr[] {
    const nothing = (type: ValType): Instr => (this.#types.isValue(type) ? i64(this.#types.encoding.nil) : i32(0));
    return this.#layouts.references(type).flatMap(({ type, at }) => [get(record), nothing(type), ...store(at)]);
  }

  /** `[] -> []`: the memory from the address `start` pushes on goes, so no cache may refer to it. */
  forget(start: readonly Instr[]): Instr[] {
    if (!this.#lists.size) return [];
    const walks = [...this.#lists.values()].flatMap((list) => {
      const [from, record, next] = [0, 1, 2];
      const references = this.#layouts.references(list.type);
      const goes = references.flatMap(({ type, at }) => [
        ...[get(record), ...load(at), ...addressOf(type, this.#sink, this.#types), get(from), op("i32.ge_u")],
        op("i32.or"),
      ]);
      const clear = this.empty(list.type, record);
      const body = (): Instr[] => this.#each(list, record, next, [i32(0), ...goes, when(clear)]);
      return [...start, call(this.#sink.helper(`__cache_forget_${list.type}`, [I32], [], [I32, I32], body))];
    });
    const behind = this.#behind;
    return [
      ...[{ op: "global.get", index: behind } as const, ...start, op("i32.gt_u")],
      when([...walks, ...start, { op: "global.set", index: behind }]),
    ];
  }

  /** `[] -> []`: empties the lists. */
  release(): Instr[] {
    return [...this.#lists.values()].map((list) => {
      const [record, next] = [0, 1];
      const body = (): Instr[] => [
        ...this.#each(list, record, next, [get(record), i32(0), ...store(list.link)]),
        ...[i32(LAST), { op: "global.set", index: list.first } as const],
      ];
      return call(this.#sink.helper(`__cache_release_${list.type}`, [], [], [I32, I32], body));
    });
  }

  /** `[] -> []`: runs `visit` with each record of the list in the local `record`. */
  #each({ first, link }: List, record: number, next: number, visit: readonly Instr[]): Instr[] {
    return [
      ...[{ op: "global.get", index: first } as const, set(record)],
      loop([
        ...[get(record), i32(LAST), op("i32.eq"), { op: "br_if", depth: 1 } as const],
        ...[get(record), ...load(link), set(next)],
        ...visit,
        ...[get(next), set(record)],
      ]),
    ];
  }
}
