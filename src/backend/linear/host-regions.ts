// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8513, #9352) The regions of the calls that come from the host. Each exported function has one of its own, unless
// it makes nothing. A host that needs several calls for one call of the program, to carry values in and out, puts one
// region around them: between the calls the values refer to each other, so only all of them together can go.

import type { FuncTypeDef } from "../../wasm/model/module-records.js";
import type { Instr } from "../../wasm/model/instructions.js";
import { CALLS_WAITING } from "../../shared/contracts/page-abi.js";
import { readsThrownValue } from "../../shared/contracts/thrown-value-abi.js";
import { VALUES_BEGIN, VALUES_END } from "../../shared/contracts/value-bridge-abi.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { Collector } from "./collector.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, op, readGlobal, set, tee, when, writeGlobal } from "./emit.js";
import { type MemoryRegions, word } from "./memory-regions.js";
import type { ModuleSink } from "./module-sink.js";
import { CALL_REGION, REGION_SIZE } from "./static-image.js";

export interface Callee {
  readonly index: number;
  readonly signature: FuncTypeDef;
}

/** What a call allocated and the next one finds (#9441): nothing, objects that must stay in place, or others. */
export type BetweenCalls = "nothing" | "fixed" | MovingObjects;
interface MovingObjects {
  /** The host may call the program while another call waits for it, whose variables the collector cannot see. */
  readonly nested: boolean;
}

const zeroGlobal = (sink: ModuleSink, name: string): number =>
  sink.addGlobal({ name, type: I32, mutable: true, init: [i32(0)] });

export class HostRegions {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #regions: MemoryRegions;
  readonly #allocator: BumpAllocator;
  readonly #keepsNothing: boolean;
  readonly #collector: Collector;
  /** The global with the region around several calls, or 0; undefined in a module that has none. */
  readonly #around: number | undefined;
  /** Those that are not zero while something refers to objects the collector does not know of; see `beforeCall`. */
  readonly #busy: readonly number[] | undefined;
  /** The global with the top of the heap when the call began, or 0, in a program that keeps nothing. */
  #callStart: number | undefined;

  /** `exported`: the names of the module's exports. */
  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    regions: MemoryRegions,
    allocator: BumpAllocator,
    exported: readonly string[],
    collector: Collector,
    between: BetweenCalls,
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#regions = regions;
    this.#allocator = allocator;
    this.#collector = collector;
    if (exported.includes(VALUES_BEGIN)) this.#around = zeroGlobal(sink, "__region_around_calls");
    this.#keepsNothing = between === "nothing";
    if (typeof between === "string") return;
    const waiting = between.nested ? zeroGlobal(sink, CALLS_WAITING) : undefined;
    this.#busy = [this.#around, waiting].filter((index) => index !== undefined);
  }

  /** The function a host calls as `name`. The program itself calls `callee`. */
  entry(name: string, callee: Callee, makesNothing: boolean): number {
    const around = this.#around;
    if (around !== undefined && name === VALUES_BEGIN) return this.#begin(callee, around);
    if (around !== undefined && name === VALUES_END) return this.#end(callee, around);
    if (makesNothing) return callee.index;
    if (this.#keepsNothing) return this.#callKeepingNothing(callee);
    // The collector does not know the value that JavaScript hands to a reader.
    return this.#call(callee, readsThrownValue(name) ? [] : this.#collect());
  }

  /** `[] -> []`, before any region begins. */
  #collect(): Instr[] {
    return this.#collector.beforeCall(this.#busy);
  }

  /** `[] -> [results]`: calls `callee` with the parameters of the function around it. */
  #forward({ index, signature }: Callee): Instr[] {
    return [...signature.params.map((_, param) => get(param)), call(index)];
  }

  /** `[] -> []`: the region of a call begins. An exception may have ended the last call, so its regions may be open. */
  #beginCall(region: number): Instr[] {
    let end = this.#regions.abandon();
    if (this.#around !== undefined)
      end = [readGlobal(this.#around), tee(region), when(this.#regions.closeInner(region), end)];
    return [...end, i32(CALL_REGION), set(region), ...this.#regions.begin(region)];
  }

  /**
   * All that the call allocated goes when it ends. An exception may have ended the last call, whose memory goes now. No
   * region of a loop is open between two calls, but the last one may have left its loop without a word.
   */
  #callKeepingNothing(callee: Callee): number {
    const { params, results } = callee.signature;
    const { top } = this.#allocator;
    this.#callStart ??= zeroGlobal(this.#sink, "__call_start");
    const start: Instr = readGlobal(this.#callStart);
    const setStart: Instr = writeGlobal(this.#callStart);
    return this.#sink.helper(`__entry_${callee.index}`, params, results, [], () => [
      ...[start, when(this.#allocator.release([start])), ...this.#regions.forget(), ...this.#collect()],
      ...[top, setStart],
      ...this.#forward(callee),
      ...this.#allocator.releaseAny(start),
      ...[i32(0), setStart],
    ]);
  }

  #call(callee: Callee, before: readonly Instr[]): number {
    const { params, results } = callee.signature;
    const held = results.map((type, result) => ({ type, read: get(params.length + result) }));
    const region = params.length + results.length;
    const locals = [...results.map((type) => this.#types.carrier(type)), I32];
    return this.#sink.helper(`__entry_${callee.index}`, params, results, locals, () => [
      ...before,
      ...this.#beginCall(region),
      ...this.#forward(callee),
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
  #begin(callee: Callee, around: number): number {
    const { params, results } = callee.signature;
    const region = params.length;
    return this.#sink.helper(`__entry_${callee.index}`, params, results, [I32], () => [
      ...this.#collect(),
      ...this.#regions.abandon(),
      i32(REGION_SIZE),
      call(this.#allocator.allocate),
      set(region),
      ...this.#regions.begin(region),
      get(region),
      writeGlobal(around),
      ...this.#forward(callee),
    ]);
  }

  /** `callee` lets go of the values. */
  #end(callee: Callee, around: number): number {
    const { params, results } = callee.signature;
    const region = params.length;
    return this.#sink.helper(`__entry_${callee.index}`, params, results, [I32], () => [
      ...this.#forward(callee),
      readGlobal(around),
      set(region),
      get(region),
      when([
        get(region),
        i32(0),
        this.#regions.giveBack(),
        op("drop"),
        ...this.#regions.leave(get(region)),
        i32(0),
        writeGlobal(around),
      ]),
      // A call of the program may be waiting for the host: it goes on as after any other call from there.
      ...this.#beginCall(region),
    ]);
  }
}
