// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) The objects that the globals of a started program lead to, in a form that can be written into a module.

import type { ValType } from "../../../wasm/model/instructions.js";
import type { PackedFunction, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { LiveCode } from "../../../wasm/physical/started-module.js";
import { readsThrownValue } from "../../../shared/contracts/thrown-value-abi.js";
import type { StateReader } from "./object-readers.js";
import { nullOf, numberBytes, type ObjectType, type ObjectTypes, slotAt } from "./object-types.js";

/** What a slot holds. */
export type StartedValue =
  /** An f64 is given as the i64 with its bits. */
  | { readonly kind: "number"; readonly value: number | bigint }
  | { readonly kind: "null" }
  | { readonly kind: "small-integer"; readonly value: number }
  | { readonly kind: "function"; readonly index: number }
  /** An object by its number. */
  | { readonly kind: "object"; readonly object: number };
export interface StartedObject {
  readonly type: number;
  readonly values: readonly StartedValue[];
}
/** What a program that has started can still use. */
export interface StartedHeap {
  /** (#9181) Without the reader of thrown values where no `throw` is left. */
  readonly exports: PackedStorage["exports"];
  /** By global index. The other globals are not needed any more. */
  readonly globals: ReadonlyMap<number, StartedValue>;
  readonly objects: readonly StartedObject[];
  /** All functions of the program. The ones that were only for its start have no code. */
  readonly functions: readonly PackedFunction[];
  /** The globals that they write. */
  readonly written: ReadonlySet<number>;
}

/** What a value takes in the module, about, except in an array of numbers. */
export const VALUE_BYTES = 3;

export function startedObjectBytes(definition: ObjectType, length: number): number {
  const inArray = definition.kind === "array" ? numberBytes(slotAt(definition, 0).type) : undefined;
  return VALUE_BYTES + length * (inArray ?? VALUE_BYTES);
}

/** Nothing when a slot holds what no code can make, or when the values take more than `room` bytes. */
export function readStartedHeap(
  reader: StateReader,
  types: ObjectTypes,
  module: PackedStorage,
  room: number,
): StartedHeap | undefined {
  const globals = new Map<number, StartedValue>();
  const unread: number[] = [];
  const code = new LiveCode(module, { global: (index) => void unread.push(index) });
  let exports = module.exports.filter(({ name }) => !readsThrownValue(name));
  const publish = (added: typeof exports): void => {
    for (const { desc } of added) {
      if (desc.kind === "func") code.reach(desc.index);
      if (desc.kind === "global") unread.push(desc.index);
    }
  };
  publish(exports);
  const functionIndices = new Map(module.functions.map((_, index) => [reader.function(index), index]));
  const numbers = new Map<unknown, number>();
  const found: object[] = [];
  const read = (type: ValType, value: unknown): StartedValue | undefined => {
    if (!nullOf(type))
      return type.kind === "f32" || type.kind === "v128"
        ? undefined
        : { kind: "number", value: value as number | bigint };
    if (value === null) return { kind: "null" };
    if (typeof value === "function") {
      const index = functionIndices.get(value);
      if (index === undefined) return undefined;
      code.reach(index);
      return { kind: "function", index };
    }
    // A host sees a small integer in a reference as a number.
    if (typeof value === "number") return { kind: "small-integer", value };
    if (!numbers.has(value)) numbers.set(value, found.push(value as object) - 1);
    return { kind: "object", object: numbers.get(value)! };
  };

  const readGlobal = (index: number): boolean => {
    if (globals.has(index)) return true;
    const { type } = module.globals[index]!;
    const value = read(type, reader.global(index));
    if (value !== undefined) globals.set(index, value);
    return value !== undefined;
  };
  const objects: StartedObject[] = [];
  let left = room;
  const readObject = (object: object): boolean => {
    const type = reader.typeOf(object);
    const definition = types.get(type)!;
    const length = reader.lengthOf(type, object);
    left -= startedObjectBytes(definition, length);
    if (left < 0) return false;
    const values: StartedValue[] = [];
    for (let position = 0; position < length; position++) {
      const slot = slotAt(definition, position);
      const isEmptied = definition.isCache && nullOf(slot.type);
      const value = read(slot.type, isEmptied ? null : reader.slot(type, object, position));
      if (value === undefined) return false;
      values.push(value);
    }
    objects.push({ type, values });
    return true;
  };
  // Code leads to globals, globals to objects, and objects to more code.
  for (;;) {
    while (code.next());
    const global = unread.pop();
    if (global !== undefined) {
      if (!readGlobal(global)) return undefined;
    } else if (objects.length < found.length) {
      if (!readObject(found[objects.length]!)) return undefined;
    } else if (code.throws && exports.length < module.exports.length) {
      publish(module.exports.filter(({ name }) => readsThrownValue(name)));
      exports = module.exports;
    } else return { exports, globals, objects, functions: code.withoutOthers(), written: code.written };
  }
}
