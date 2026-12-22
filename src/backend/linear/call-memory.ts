// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8513, ADR-0017) What a call from the host allocates is given back when it ends, unless something that stays may refer
// to it. Blocks lie in the order of their allocation, so an address behind the start of the call is part of it. A write of
// such an address into an older object keeps the memory of the call, and so does one in a global or a result at the end.
// Globals wait for the end because some hold a value for a moment only, such as the arguments of a callback.
// A call that an exception or a trap ends keeps its memory, too.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { FuncTypeDef } from "../../wasm/model/module-records.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, op, set, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { isAddress, unboxAddress } from "./value-code.js";

/** A global that a function can write. */
export interface Root {
  readonly type: ValType;
  readonly read: Instr;
}
/** Where the memory of the running call starts, whether it stays, and whether the call wrote a reference to a global. */
interface CallState {
  readonly start: number;
  readonly keeps: number;
  readonly wroteGlobal: number;
}

export class CallMemory {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  #variables: CallState | undefined;

  constructor(sink: ModuleSink, types: DeclaredTypes) {
    this.#sink = sink;
    this.#types = types;
  }

  #state(): CallState {
    const variable = (name: string): number => this.#sink.addGlobal({ name, type: I32, mutable: true, init: [i32(0)] });
    return (this.#variables ??= {
      start: variable("__call_start"),
      keeps: variable("__call_keeps"),
      wroteGlobal: variable("__call_wrote_global"),
    });
  }
  #read(variable: keyof CallState): Instr {
    return { op: "global.get", index: this.#state()[variable] };
  }
  #write(variable: keyof CallState): Instr {
    return { op: "global.set", index: this.#state()[variable] };
  }

  /** Whether a value of `type` can be the address of an object. */
  #isReference(type: ValType): boolean {
    if (type.kind !== "ref" && type.kind !== "ref_null") return this.#types.isValue(type);
    if (type.typeIdx < 0) return true;
    return this.#types.primitive(type.typeIdx) === undefined && this.#types.definition(type.typeIdx).kind !== "func";
  }

  /** Whether an element of the sequence can be the address of an object. */
  holdsReferences(sequence: number): boolean {
    return this.#isReference(this.#types.sequence(sequence).element);
  }

  /** `[reference] -> []`: something that stays refers to the object, so if the call made it, its memory stays. */
  #keep(type: ValType): Instr {
    const carrier = this.#types.carrier(type);
    const isValue = this.#types.isValue(type);
    const keep = this.#sink.helper(`__keep_${carrier.kind}`, [carrier], [], [], () => [
      get(0),
      ...(isValue ? unboxAddress() : []),
      this.#read("start"),
      op("i32.ge_u"),
      ...(isValue ? [get(0), ...isAddress(0, this.#types.privateTags), op("i32.and")] : []),
      when([i32(1), this.#write("keeps")]),
    ]);
    return call(keep);
  }

  /** `[] -> []`: the value of `type` in the local `value` goes into the object whose address is in the local `target`. */
  written(target: number, value: number, type: ValType): Instr[] {
    if (!this.#isReference(type)) return [];
    return [get(target), this.#read("start"), op("i32.lt_u"), when([get(value), this.#keep(type)])];
  }
  /** `[] -> []`: a value of `type` went into a global. */
  wroteGlobal(type: ValType): Instr[] {
    return this.#isReference(type) ? [i32(1), this.#write("wroteGlobal")] : [];
  }

  /** The function a host calls instead of `callee`. The program itself calls `callee`, so no such call is inside another. */
  entry(
    callee: { readonly index: number; readonly signature: FuncTypeDef },
    roots: readonly Root[],
    allocator: BumpAllocator,
  ): number {
    const { params, results } = callee.signature;
    const held = results.map((type) => this.#types.carrier(type));
    const result = (index: number): number => params.length + index;
    return this.#sink.helper(`__entry_${callee.index}`, params, results, held, () => [
      allocator.top,
      this.#write("start"),
      i32(0),
      this.#write("keeps"),
      i32(0),
      this.#write("wroteGlobal"),
      ...params.map((_, index) => get(index)),
      call(callee.index),
      ...results.map((_, index) => set(result(index))).reverse(),
      ...results.flatMap((type, index) => (this.#isReference(type) ? [get(result(index)), this.#keep(type)] : [])),
      call(this.#end(roots, allocator)),
      ...results.map((_, index) => get(result(index))),
    ]);
  }

  #end(roots: readonly Root[], allocator: BumpAllocator): number {
    return this.#sink.helper("__end_call", [], [], [], () => [
      allocator.top,
      this.#read("start"),
      op("i32.eq"),
      when([op("return")]),
      this.#read("keeps"),
      op("i32.eqz"),
      this.#read("wroteGlobal"),
      op("i32.and"),
      when(roots.flatMap(({ type, read }) => (this.#isReference(type) ? [read, this.#keep(type)] : []))),
      this.#read("keeps"),
      when([op("return")]),
      ...allocator.release(this.#read("start")),
    ]);
  }
}
