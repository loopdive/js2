// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) A host sees the objects of a WasmGC module as opaque references, but it can hand them back to functions of the
// module. These are the functions that a module needs so that its state can be read.

import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import { isPacked } from "../../../wasm/physical/numeric-signatures.js";
import { type PackedFunction, packFunction, type PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import type { ObjectTypes } from "./object-types.js";

type Reader = (...args: readonly unknown[]) => unknown;
/** `slot` and `global` give an f64 as the i64 with its bits, because a host may change those of a NaN. */
export interface StateReader {
  typeOf(object: object): number;
  lengthOf(type: number, array: object): number;
  slot(type: number, object: object, position: number): unknown;
  global(index: number): unknown;
  /** The module's functions are the same to the host each time. */
  function(index: number): unknown;
}

const I32: ValType = { kind: "i32" };
const globalReader = (index: number): string => `global ${index}`;

/**
 * `module` with functions that read its objects and globals, and a reader for an instance of it. Their code joins that
 * of `module`.
 *
 * (#11115) Its only export is a table of all functions: an engine takes ten million entries there, but 100,000 exports.
 */
export function withStateReaders(module: PackedStorage, objects: ObjectTypes) {
  const firstType = indexPhysicalTypes(module.types).entries.length;
  const types: FuncTypeDef[] = [];
  const functions: PackedFunction[] = [];
  const positions = new Map<string, number>();
  const add = (name: string, params: ValType[], result: ValType, body: Instr[]): void => {
    positions.set(name, module.functions.length + functions.length);
    functions.push(
      packFunction(module.code, { name, typeIdx: firstType + types.length, locals: [], body, exported: false }),
    );
    types.push({ kind: "func", params, results: [result] });
  };
  const addForValue = (name: string, params: ValType[], type: ValType, read: Instr[]): void =>
    type.kind === "f64"
      ? add(name, params, { kind: "i64" }, [...read, { op: "i64.reinterpret_f64" }])
      : add(name, params, isPacked(type) ? I32 : type, read);

  // The type an object was made with has no subtype that it also has.
  const mostSpecificFirst = [...objects].sort(([a, one], [b, other]) => other.depth - one.depth || a - b);
  add("type", [{ kind: "eqref" }], I32, [
    ...mostSpecificFirst.flatMap(([typeIdx]): Instr[] => [
      { op: "local.get", index: 0 },
      { op: "ref.test", typeIdx },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: typeIdx }, { op: "return" }] },
    ]),
    { op: "unreachable" },
  ]);
  for (const [typeIdx, { kind, slots }] of objects) {
    const object: ValType = { kind: "ref_null", typeIdx };
    if (kind === "array") {
      const element = slots[0]!.type;
      add(`${typeIdx} length`, [object], I32, [{ op: "local.get", index: 0 }, { op: "array.len" }]);
      addForValue(`${typeIdx} element`, [object, I32], element, [
        { op: "local.get", index: 0 },
        { op: "local.get", index: 1 },
        { op: isPacked(element) ? "array.get_u" : "array.get", typeIdx },
      ]);
    } else
      slots.forEach(({ type }, fieldIdx) =>
        addForValue(`${typeIdx} field ${fieldIdx}`, [object], type, [
          { op: "local.get", index: 0 },
          { op: "struct.get", typeIdx, fieldIdx },
        ]),
      );
  }
  module.globals.forEach(({ type }, index) =>
    addForValue(globalReader(index), [], type, [{ op: "global.get", index }]),
  );
  const all = [...module.functions, ...functions];
  const readable: PackedStorage = {
    ...module,
    types: [...module.types, ...types],
    functions: all,
    tables: [{ elementType: "funcref", min: all.length }],
    elements: [{ tableIdx: 0, offset: [{ op: "i32.const", value: 0 }], funcIndices: all.map((_, index) => index) }],
    exports: [{ name: "functions", desc: { kind: "table", index: 0 } }],
  };
  const isArray = (type: number): boolean => objects.get(type)!.kind === "array";
  const readerOf = ({ functions: table }: WebAssembly.Exports): StateReader => {
    const at = (index: number) => (table as WebAssembly.Table).get(index);
    const call = (name: string, ...args: readonly unknown[]): unknown => (at(positions.get(name)!) as Reader)(...args);
    return {
      typeOf: (object) => call("type", object) as number,
      lengthOf: (type, array) =>
        isArray(type) ? (call(`${type} length`, array) as number) : objects.get(type)!.slots.length,
      slot: (type, object, position) =>
        isArray(type) ? call(`${type} element`, object, position) : call(`${type} field ${position}`, object),
      global: (index) => call(globalReader(index)),
      function: at,
    };
  };
  return { readable, readerOf };
}
