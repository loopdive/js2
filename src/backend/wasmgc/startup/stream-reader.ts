// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) The code that reads what `object-stream.ts` wrote, and the tables of what references in it mean.

import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import { getGlobal, loop, OBJECT, setGlobal } from "./code.js";
import { call, get, I32, i32, op, set, tee, when } from "../../../wasm/model/instruction-builders.js";
import type { ModuleAdditions } from "../module-additions.js";
import { converted, nullOf, type ObjectTypes } from "./object-types.js";

const FUNCTION: ValType = { kind: "funcref" };

/** An array in a global, while the start function runs. */
interface Table {
  readonly type: number;
  readonly global: number;
}

export class StreamReader {
  readonly #module: ModuleAdditions;
  readonly #types: ObjectTypes;
  readonly #cursor: number;
  readonly #objects: Table;
  readonly #functions: Table;
  readonly #bytes: Table;
  /** The function that reads the next number. */
  readonly next: number;
  readonly #reference: number;

  constructor(module: ModuleAdditions, types: ObjectTypes) {
    this.#module = module;
    this.#types = types;
    this.#cursor = module.global("cursor", I32, i32(0));
    this.#objects = this.#table("objects", OBJECT);
    this.#functions = this.#table("functions", FUNCTION);
    this.#bytes = this.#table("bytes", { kind: "i8" });
    this.next = this.#nextFunction(this.#bytes);
    this.#reference = this.#referenceFunction();
  }

  /** What comes before and after the reading, for a stream of `length` bytes. */
  around(work: readonly Instr[], length: number, objects: number, functions: number): Instr[] {
    return [
      ...this.#fromData(this.#bytes, length),
      ...this.#empty(this.#objects, objects + 1),
      ...this.#empty(this.#functions, functions + 1),
      ...work,
      // Nothing is kept alive for the loader's sake.
      ...[this.#bytes, this.#objects, this.#functions].flatMap(({ type, global }): Instr[] => [
        { op: "ref.null", typeIdx: type },
        setGlobal(global),
      ]),
    ];
  }

  /** Gives the object that `made` pushes the number that `number` pushes. */
  setObject(number: readonly Instr[], made: readonly Instr[]): Instr[] {
    return [getGlobal(this.#objects.global), ...number, ...made, { op: "array.set", typeIdx: this.#objects.type }];
  }
  setFunction(number: number, funcIdx: number): Instr[] {
    return [
      getGlobal(this.#functions.global),
      i32(number),
      { op: "ref.func", funcIdx },
      { op: "array.set", typeIdx: this.#functions.type },
    ];
  }

  /** Reads what a slot of `type` gets from the stream. */
  read(type: ValType): Instr[] {
    const next = call(this.next);
    // prettier-ignore
    const long: Instr[] = [
      next, op("i64.extend_i32_s"), { op: "i64.const", value: 32n }, op("i64.shl"),
      next, op("i64.extend_i32_u"), op("i64.or"),
    ];
    if (type.kind === "i64") return long;
    if (type.kind === "f64") return [...long, op("f64.reinterpret_i64")];
    if (!nullOf(type)) return [next];
    const cast: Instr[] =
      type.kind === "ref" || type.kind === "ref_null"
        ? [{ op: type.kind === "ref" ? "ref.cast" : "ref.cast_null", typeIdx: type.typeIdx }]
        : [];
    if (!this.#isFunction(type)) return converted([call(this.#reference), ...cast], type);
    const { type: typeIdx, global } = this.#functions;
    return [getGlobal(global), next, { op: "array.get", typeIdx }, ...cast];
  }

  #isFunction(type: ValType): boolean {
    if (type.kind === "ref" || type.kind === "ref_null") return !this.#types.has(type.typeIdx);
    return type.kind === "funcref";
  }

  #table(name: string, element: ValType): Table {
    const type = this.#module.type({ kind: "array", name, element, mutable: true });
    const global = this.#module.global(name, { kind: "ref_null", typeIdx: type }, { op: "ref.null", typeIdx: type });
    return { type, global };
  }
  #empty({ type: typeIdx, global }: Table, length: number): Instr[] {
    return [i32(length), { op: "array.new_default", typeIdx }, setGlobal(global)];
  }
  #fromData({ type: typeIdx, global }: Table, length: number): Instr[] {
    const dataIdx = this.#module.free.data;
    return [i32(0), i32(length), { op: "array.new_data", typeIdx, dataIdx }, setGlobal(global)];
  }

  /** Reads the next number: LEB128, signed. */
  #nextFunction({ type: typeIdx, global }: Table): number {
    const [byte, shift, result] = [0, 1, 2];
    const cursor = this.#cursor;
    // The sign is in the last byte.
    const unused = [i32(32), get(shift), op("i32.sub")];
    // prettier-ignore
    const body: Instr[] = [
      loop([
        getGlobal(global), getGlobal(cursor), { op: "array.get_u", typeIdx }, set(byte),
        getGlobal(cursor), i32(1), op("i32.add"), setGlobal(cursor),
        get(result), get(byte), i32(0x7f), op("i32.and"), get(shift), op("i32.shl"), op("i32.or"), set(result),
        get(shift), i32(7), op("i32.add"), set(shift),
        get(byte), i32(0x80), op("i32.and"),
      ]),
      get(shift), i32(32), op("i32.ge_s"),
      when([get(result)], [get(result), ...unused, op("i32.shl"), ...unused, op("i32.shr_s")], I32),
    ];
    return this.#module.function("next", I32, body, [I32, I32, I32]);
  }

  #referenceFunction(): number {
    const { type: typeIdx, global } = this.#objects;
    // prettier-ignore
    const body: Instr[] = [
      call(this.next), tee(0), i32(1), op("i32.and"),
      when(
        [get(0), i32(1), op("i32.shr_s"), op("ref.i31")],
        [getGlobal(global), get(0), i32(1), op("i32.shr_u"), { op: "array.get", typeIdx }],
        OBJECT,
      ),
    ];
    return this.#module.function("reference", OBJECT, body, [I32]);
  }
}
