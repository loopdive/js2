// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8513, #9352) The regions of the calls that come from the host. Each exported function has one of its own. A host that
// needs several calls for one call of the program, to carry values in and out, puts one region around them: between the
// calls the values refer to each other, so only all of them together can go.

import type { FuncTypeDef } from "../../wasm/model/module-records.js";
import type { Instr } from "../../wasm/model/instructions.js";
import { VALUES_BEGIN, VALUES_END } from "../../shared/contracts/value-bridge-abi.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, op, set, tee, when } from "./emit.js";
import { BLOCK_SIZE, type MemoryRegions, word } from "./memory-regions.js";
import type { ModuleSink } from "./module-sink.js";
import { CALL_REGION } from "./static-image.js";

export interface Callee {
  readonly index: number;
  readonly signature: FuncTypeDef;
}

export class HostRegions {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #regions: MemoryRegions;
  readonly #allocator: BumpAllocator;
  /** The global with the region around several calls, or 0; undefined in a module that has none. */
  readonly #around: number | undefined;

  /** `exported`: the names of the module's exports. */
  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    regions: MemoryRegions,
    allocator: BumpAllocator,
    exported: readonly string[],
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#regions = regions;
    this.#allocator = allocator;
    if (exported.includes(VALUES_BEGIN) && exported.includes(VALUES_END))
      this.#around = sink.addGlobal({ name: "__region_around_calls", type: I32, mutable: true, init: [i32(0)] });
  }

  /** The function a host calls as `name`. The program itself calls `callee`. */
  entry(name: string, callee: Callee): number {
    const around = this.#around;
    if (around !== undefined && name === VALUES_BEGIN) return this.#begin(callee, around);
    if (around !== undefined && name === VALUES_END) return this.#end(callee, around);
    return this.#call(callee);
  }

  /** `[] -> []`: the region of a call begins. An exception may have ended the last call, so its regions may be open. */
  #beginCall(region: number): Instr[] {
    const abandon = this.#regions.abandon();
    const around: Instr[] = this.#around === undefined ? [] : [{ op: "global.get", index: this.#around }, tee(region)];
    return [
      ...(around.length ? [...around, when(this.#regions.closeInner(region), abandon)] : abandon),
      i32(CALL_REGION),
      set(region),
      ...this.#regions.begin(region),
    ];
  }

  #call({ index, signature: { params, results } }: Callee): number {
    const held = results.map((type, result) => ({ type, read: get(params.length + result) }));
    const region = params.length + results.length;
    const locals = [...results.map((type) => this.#types.carrier(type)), I32];
    return this.#sink.helper(`__entry_${index}`, params, results, locals, () => [
      ...this.#beginCall(region),
      ...params.map((_, param) => get(param)),
      call(index),
      ...results.map((_, result) => set(params.length + result)).reverse(),
      this.#allocator.top,
      ...word(region, "start"),
      op("i32.ne"),
      when([
        get(region),
        ...this.#regions.newest(held.filter(({ type }) => this.#types.isReference(type))),
        this.#regions.giveBack(),
        op("drop"),
      ]),
      ...held.map(({ read }) => read),
    ]);
  }

  /** What `callee` makes belongs to the region, too. */
  #begin({ index, signature: { params, results } }: Callee, around: number): number {
    const region = params.length;
    return this.#sink.helper(`__entry_${index}`, params, results, [I32], () => [
      ...this.#regions.abandon(),
      i32(BLOCK_SIZE),
      call(this.#allocator.allocate),
      set(region),
      ...this.#regions.begin(region),
      get(region),
      { op: "global.set", index: around },
      ...params.map((_, param) => get(param)),
      call(index),
    ]);
  }

  /** `callee` lets go of the values. */
  #end({ index, signature: { params, results } }: Callee, around: number): number {
    const region = params.length;
    return this.#sink.helper(`__entry_${index}`, params, results, [I32], () => [
      ...params.map((_, param) => get(param)),
      call(index),
      { op: "global.get", index: around },
      set(region),
      get(region),
      when([
        get(region),
        i32(0),
        this.#regions.giveBack(),
        op("drop"),
        ...this.#regions.leave(region),
        i32(0),
        { op: "global.set", index: around },
      ]),
      // A call of the program may be waiting for the host: it goes on as after any other call from there.
      ...this.#beginCall(region),
    ]);
  }
}
