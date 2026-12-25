// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8513, #9352) The regions of the calls that come from the host. Each exported function has one of its own. A host that
// needs several calls for one call of the program, to carry values in and out, puts one region around them: between the
// calls the values refer to each other, so only all of them together can go.

import type { FuncTypeDef } from "../../wasm/model/module-records.js";
import type { Instr } from "../../wasm/model/instructions.js";
import { CALLS_WAITING } from "../../shared/contracts/page-abi.js";
import { VALUES_BEGIN, VALUES_END } from "../../shared/contracts/value-bridge-abi.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { Collector } from "./collector.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, op, set, tee, when } from "./emit.js";
import { BLOCK_SIZE, type MemoryRegions, word } from "./memory-regions.js";
import type { ModuleSink } from "./module-sink.js";
import { CALL_REGION } from "./static-image.js";

export interface Callee {
  readonly index: number;
  readonly signature: FuncTypeDef;
}

/** What a call allocated and the next one finds (#9441): nothing, objects that must stay in place, or others. */
export type BetweenCalls = "nothing" | "fixed" | MovingObjects;
interface MovingObjects {
  readonly collector: Collector;
  /** The host may call the program while another call waits for it, whose variables the collector cannot see. */
  readonly nested: boolean;
}

export class HostRegions {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #regions: MemoryRegions;
  readonly #allocator: BumpAllocator;
  readonly #collector: Collector | undefined;
  /** The global with the region around several calls, or 0; undefined in a module that has none. */
  readonly #around: number | undefined;
  /** The globals that are not zero while something refers to objects that the collector does not know of. */
  readonly #busy: number[] = [];
  /** The global with the top of the heap when the call began, or 0, in a program that keeps nothing. */
  readonly #callStart: number | undefined;

  /** `exported`: the names of the module's exports. */
  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    regions: MemoryRegions,
    allocator: BumpAllocator,
    exported: readonly string[],
    between: BetweenCalls,
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#regions = regions;
    this.#allocator = allocator;
    const zeroGlobal = (name: string): number => sink.addGlobal({ name, type: I32, mutable: true, init: [i32(0)] });
    if (exported.includes(VALUES_BEGIN)) this.#around = zeroGlobal("__region_around_calls");
    if (between === "nothing") this.#callStart = zeroGlobal("__call_start");
    if (typeof between === "string") return;
    this.#collector = between.collector;
    if (this.#around !== undefined) this.#busy.push(this.#around);
    if (between.nested) this.#busy.push(zeroGlobal(CALLS_WAITING));
  }

  /** The function a host calls as `name`. The program itself calls `callee`. */
  entry(name: string, callee: Callee): number {
    const around = this.#around;
    if (around !== undefined && name === VALUES_BEGIN) return this.#begin(callee, around);
    if (around !== undefined && name === VALUES_END) return this.#end(callee, around);
    return this.#callStart === undefined ? this.#call(callee) : this.#callKeepingNothing(callee, this.#callStart);
  }

  /** `[] -> []`, before any region begins. */
  #collect(): Instr[] {
    return this.#collector?.beforeCall(this.#busy) ?? [];
  }

  /** `[] -> [results]`: calls `callee` with the parameters of the function around it. */
  #forward({ index, signature }: Callee): Instr[] {
    return [...signature.params.map((_, param) => get(param)), call(index)];
  }

  /** `[] -> []`: the region of a call begins. An exception may have ended the last call, so its regions may be open. */
  #beginCall(region: number): Instr[] {
    let end = this.#regions.abandon();
    if (this.#around !== undefined)
      end = [{ op: "global.get", index: this.#around }, tee(region), when(this.#regions.closeInner(region), end)];
    return [...end, i32(CALL_REGION), set(region), ...this.#regions.begin(region)];
  }

  /**
   * All that the call allocated goes when it ends. An exception may have ended the last call, whose memory goes now. No
   * region of a loop is open between two calls, but the last one may have left its loop without a word.
   */
  #callKeepingNothing(callee: Callee, callStart: number): number {
    const { params, results } = callee.signature;
    const { top } = this.#allocator;
    const start: Instr = { op: "global.get", index: callStart };
    const setStart: Instr = { op: "global.set", index: callStart };
    return this.#sink.helper(`__entry_${callee.index}`, params, results, [], () => [
      ...[start, when(this.#allocator.release([start])), ...this.#regions.forget()],
      ...[top, setStart],
      ...this.#forward(callee),
      ...[top, start, op("i32.ne"), when(this.#allocator.release([start]))],
      ...[i32(0), setStart],
    ]);
  }

  #call(callee: Callee): number {
    const { params, results } = callee.signature;
    const held = results.map((type, result) => ({ type, read: get(params.length + result) }));
    const region = params.length + results.length;
    const locals = [...results.map((type) => this.#types.carrier(type)), I32];
    return this.#sink.helper(`__entry_${callee.index}`, params, results, locals, () => [
      ...this.#collect(),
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
      i32(BLOCK_SIZE),
      call(this.#allocator.allocate),
      set(region),
      ...this.#regions.begin(region),
      get(region),
      { op: "global.set", index: around },
      ...this.#forward(callee),
    ]);
  }

  /** `callee` lets go of the values. */
  #end(callee: Callee, around: number): number {
    const { params, results } = callee.signature;
    const region = params.length;
    return this.#sink.helper(`__entry_${callee.index}`, params, results, [I32], () => [
      ...this.#forward(callee),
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
