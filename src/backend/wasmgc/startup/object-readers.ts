// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) A host sees the objects of a WasmGC module as opaque references, but it can hand them back to functions of the
// module. These are the functions that a module needs so that its state can be read.

import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmExport, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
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
export const isPacked = ({ kind }: ValType): boolean => kind === "i8" || kind === "i16";
const globalReader = (index: number): string => `global ${index}`;
const functionExport = (index: number): string => `function ${index}`;

/** `module` with functions that read its objects and globals, and with only what {@link stateReader} needs exported. */
export function withStateReaders(
  module: PhysicalModuleStorage<LoweredInstr>,
  objects: ObjectTypes,
): PhysicalModuleStorage<LoweredInstr> {
  const firstType = indexPhysicalTypes(module.types).entries.length;
  const types: FuncTypeDef[] = [];
  const functions: WasmFunction[] = [];
  const exports: WasmExport[] = module.functions.map((_, index) => ({
    name: functionExport(index),
    desc: { kind: "func", index },
  }));
  const add = (name: string, params: ValType[], result: ValType, body: Instr[]): void => {
    exports.push({ name, desc: { kind: "func", index: module.functions.length + functions.length } });
    functions.push({ name, typeIdx: firstType + types.length, locals: [], body, exported: true });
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
  return {
    ...module,
    types: [...module.types, ...types],
    functions: [...module.functions, ...functions],
    exports,
  };
}

/** Reads an instance of what {@link withStateReaders} returned. */
export function stateReader(exports: WebAssembly.Exports, objects: ObjectTypes): StateReader {
  const call = (name: string, ...args: readonly unknown[]): unknown => (exports[name] as Reader)(...args);
  return {
    typeOf: (object) => call("type", object) as number,
    lengthOf: (type, array) =>
      objects.get(type)!.kind === "array" ? (call(`${type} length`, array) as number) : objects.get(type)!.slots.length,
    slot: (type, object, position) =>
      objects.get(type)!.kind === "array"
        ? call(`${type} element`, object, position)
        : call(`${type} field ${position}`, object),
    global: (index) => call(globalReader(index)),
    function: (index) => exports[functionExport(index)],
  };
}
