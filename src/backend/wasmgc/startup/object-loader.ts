// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) The start function of a program that has already started: it makes the objects from a compact table. Constant
// expressions could make them too, but engines compile those as one function, and one took five times as long for a
// parser whose objects were all there.
//
// Objects are named by the order they are made in, from 1. A reference in the table is 0 for null, twice the number of an
// object, or an odd number for a small integer. A function has a number of its own kind, also from 1.

import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { ConstantObjects } from "./constant-objects.js";
import type { CreationOrder, LateSlot } from "./creation-order.js";
import { type FreeIndices, ModuleAdditions } from "../module-additions.js";
import { OBJECT, repeat, setGlobal } from "./code.js";
import { call, get, I32, i32, op, set, tee, when } from "../../../wasm/model/instruction-builders.js";
import { StreamReader } from "./stream-reader.js";
import { markWeakRoots } from "./weak-roots.js";
import { ObjectStream } from "./object-stream.js";
import { nullOf, type ObjectTypes, slotAt } from "./object-types.js";
import type { StartedHeap, StartedValue } from "./started-heap.js";

/** What the loader works on. */
export interface Loaded {
  readonly heap: StartedHeap;
  readonly types: ObjectTypes;
  readonly order: CreationOrder;
  readonly constants: ConstantObjects;
  /** The program's globals that hold an object the loader makes. */
  readonly globals: readonly { readonly index: number; readonly type: ValType; readonly object: number }[];
}

const numbersIn = (values: readonly StartedValue[]): (number | bigint)[] =>
  values.flatMap((value) => (value.kind === "number" ? [value.value] : []));

export class ObjectLoader {
  readonly module: ModuleAdditions;
  /** The data that the start function reads. */
  readonly segments: readonly Uint8Array[];
  readonly start: number;
  readonly #loaded: Loaded;
  readonly #stream = new ObjectStream();
  readonly #reader: StreamReader;
  /** By object: its number for the loader. */
  readonly #numbers = new Map<number, number>();
  readonly #functions = new Map<number, number>();

  constructor(loaded: Loaded, free: FreeIndices) {
    this.#loaded = loaded;
    this.module = new ModuleAdditions(free);
    this.#reader = new StreamReader(this.module, loaded.types);
    const work = this.#work();
    const { stream, arrays } = this.#stream.segments();
    this.segments = [stream, arrays];
    this.start = this.module.function(
      "start",
      undefined,
      this.#reader.around(work, stream.length, this.#numbers.size, this.#functions.size),
    );
  }

  #work(): Instr[] {
    const { order, globals, constants } = this.#loaded;
    const known = order.shared.flatMap((object) => {
      const { code } = constants.value(OBJECT, { kind: "object", object })!;
      return this.#reader.setObject([i32(this.#number(object))], code);
    });
    const made = order.others.length ? this.#makeObjects(order.others) : [];
    const filled = [...this.#lateSlots()].flatMap((slots) => this.#fillSlots(slots));
    const set = globals.flatMap(({ index, type, object }): Instr[] => {
      this.#write({ kind: "object", object });
      return [...this.#reader.read(type), setGlobal(index)];
    });
    const functions = [...this.#functions].flatMap(([funcIdx, number]) => this.#reader.setFunction(number, funcIdx));
    return [
      ...functions,
      ...known,
      ...made,
      ...filled,
      ...set,
      ...[...constants.unfilled].flatMap((array) => this.#fillArray(array)),
      ...markWeakRoots(this.#loaded),
    ];
  }

  #number(object: number): number {
    const number = this.#numbers.get(object) ?? this.#numbers.size + 1;
    this.#numbers.set(object, number);
    return number;
  }

  /** The counterpart of `StreamReader.read`. A reference to an object that is not made yet is written as null. */
  #write(value: StartedValue): void {
    if (value.kind === "number" && typeof value.value === "bigint") this.#stream.long(value.value);
    else this.#stream.int(this.#word(value));
  }

  #word(value: StartedValue): number {
    switch (value.kind) {
      case "number":
        return Number(value.value);
      case "null":
        return 0;
      case "small-integer":
        return (value.value << 1) | 1;
      case "function": {
        const number = this.#functions.get(value.index) ?? this.#functions.size + 1;
        this.#functions.set(value.index, number);
        return number;
      }
      case "object":
        return (this.#numbers.get(value.object) ?? 0) << 1;
    }
  }

  /** Makes objects one after the other, each by the function for its type. */
  #makeObjects(objects: readonly number[]): Instr[] {
    const { heap } = this.#loaded;
    const makers = new Map<number, { number: number; funcIdx: number }>();
    for (const object of objects) {
      const { type, values } = heap.objects[object]!;
      const maker = makers.get(type) ?? { number: makers.size, funcIdx: this.#maker(type) };
      makers.set(type, maker);
      this.#stream.int(maker.number);
      this.#writeObject(type, values);
      this.#number(object);
    }
    const [left, made] = [0, 1];
    const make = this.#chooser([...makers.values()].map(({ funcIdx }) => funcIdx));
    const next = [get(made), i32(1), op("i32.add"), tee(made)];
    const loop = this.module.function(
      "make objects",
      undefined,
      [
        i32(objects.length),
        set(left),
        i32(this.#loaded.order.shared.length),
        set(made),
        repeat(left, this.#reader.setObject(next, [call(make)])),
      ],
      [I32, I32],
    );
    return [call(loop)];
  }

  /** Calls the one of `makers` that the stream names. */
  #chooser(makers: readonly number[]): number {
    const arms = makers.flatMap((maker, index) => [
      get(0),
      i32(index),
      op("i32.eq"),
      when([call(maker), op("return")]),
    ]);
    return this.module.function(
      "make object",
      OBJECT,
      [call(this.#reader.next), set(0), ...arms, op("unreachable")],
      [I32],
    );
  }

  #writeObject(type: number, values: readonly StartedValue[]): void {
    const definition = this.#loaded.types.get(type)!;
    const element = slotAt(definition, 0)?.type;
    if (definition.kind === "array" && !nullOf(element)) {
      this.#stream.numbers(element, numbersIn(values));
      return;
    }
    if (definition.kind === "array") this.#stream.int(values.length);
    for (const value of values) this.#write(value);
  }

  #maker(typeIdx: number): number {
    const { kind, slots } = this.#loaded.types.get(typeIdx)!;
    const name = `make ${typeIdx}`;
    if (kind === "struct") {
      const values = slots.flatMap(({ type }) => this.#reader.read(type));
      return this.module.function(name, OBJECT, [...values, { op: "struct.new", typeIdx }]);
    }
    const next = call(this.#reader.next);
    if (nullOf(slots[0]!.type)) return this.#referencesMaker(name, typeIdx, slots[0]!.type);
    return this.module.function(name, OBJECT, [next, next, this.#arrayFromData(typeIdx)]);
  }

  #arrayFromData(typeIdx: number): Instr {
    return { op: "array.new_data", typeIdx, dataIdx: this.module.free.data + 1 };
  }

  /** Copies its numbers into an array of the constants. What is zero at its end is there already. */
  #fillArray(object: number): Instr[] {
    const { heap, types, constants } = this.#loaded;
    const { type: typeIdx, values } = heap.objects[object]!;
    const { type } = slotAt(types.get(typeIdx)!, 0);
    const numbers = numbersIn(values);
    let length = numbers.length;
    while (length && !numbers[length - 1]) length--;
    const offset = this.#stream.putArray(type, numbers.slice(0, length));
    const { code } = constants.value({ kind: "ref", typeIdx }, { kind: "object", object })!;
    // prettier-ignore
    return [
      ...code, i32(0),
      i32(offset), i32(length), this.#arrayFromData(typeIdx), i32(0),
      i32(length), { op: "array.copy", dstTypeIdx: typeIdx, srcTypeIdx: typeIdx },
    ];
  }

  #referencesMaker(name: string, typeIdx: number, element: ValType): number {
    const [left, array] = [0, 1];
    const position = [get(array), op("array.len"), get(left), op("i32.sub")];
    const fill = repeat(left, [get(array), ...position, ...this.#reader.read(element), { op: "array.set", typeIdx }]);
    // prettier-ignore
    const body: Instr[] = [
      call(this.#reader.next), tee(left), { op: "array.new_default", typeIdx }, set(array),
      get(left), when([fill]),
      get(array),
    ];
    return this.module.function(name, OBJECT, body, [I32, { kind: "ref_null", typeIdx }]);
  }

  /** Fills slots that are the same in their holders' type. */
  #fillSlots(slots: readonly LateSlot[]): Instr[] {
    const { heap, types } = this.#loaded;
    const { holder, position } = slots[0]!;
    const { type: typeIdx } = heap.objects[holder]!;
    const definition = types.get(typeIdx)!;
    const { type } = slotAt(definition, position);
    const holderType: ValType = { kind: "ref", typeIdx };
    for (const slot of slots) {
      this.#write({ kind: "object", object: slot.holder });
      if (definition.kind === "array") this.#stream.int(slot.position);
      this.#write({ kind: "object", object: slot.object });
    }
    const fill = this.module.function(
      `fill ${typeIdx}`,
      undefined,
      [
        i32(slots.length),
        set(0),
        repeat(0, [
          ...this.#reader.read(holderType),
          ...(definition.kind === "array" ? [call(this.#reader.next)] : []),
          ...this.#reader.read(type),
          definition.kind === "array"
            ? { op: "array.set", typeIdx }
            : { op: "struct.set", typeIdx, fieldIdx: position },
        ]),
      ],
      [I32],
    );
    return [call(fill)];
  }

  /** The late slots by type and field, or by type alone for the elements of arrays. */
  #lateSlots(): Iterable<LateSlot[]> {
    const { heap, types, order } = this.#loaded;
    const groups = new Map<string, LateSlot[]>();
    for (const slot of order.late) {
      const { type } = heap.objects[slot.holder]!;
      const key = types.get(type)!.kind === "array" ? `${type}` : `${type} ${slot.position}`;
      const group = groups.get(key);
      if (group) group.push(slot);
      else groups.set(key, [slot]);
    }
    return groups.values();
  }
}
