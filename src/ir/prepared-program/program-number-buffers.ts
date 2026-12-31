// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The memory of the number buffers a program's bodies name: one array type for each element, and for each
 * buffer a constant global with its array. Linear memory lays such an array out at compile time, so its address is a
 * constant. A program that addresses memory itself gets an empty one, which its platform gives a size.
 * (#9472) A buffer that is a value too has the array type of the vectors, and another constant global with the vector of
 * that array. (#10758) Where that value is an array of a class, which is no more than its elements, one global has it.
 */
import type { NativeVectorLayout } from "../../backend/wasmgc/resources/native-vectors.js";
import type { ValType } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type {
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../wasm/physical/module-reservations.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import type { IrFunction } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { BUFFER_LAYOUTS, type BufferElementLayout, type IrNumberBuffer } from "../core/number-buffers.js";
import type { LibraryRole } from "../program/prepared-contracts.js";
import { forEachPreparedIrInstruction } from "../runtime/prepared-instructions.js";
import type { SealedClassTypes } from "./program-sealed-classes.js";

interface NumberBufferReservation {
  readonly buffer: IrNumberBuffer;
  readonly array: number;
  readonly global: GlobalReservation;
  /** Without `vector`, the value is the array itself. */
  readonly value?: { readonly vector?: number; readonly global: GlobalReservation };
}

export function reserveNumberBuffers(
  tx: PhysicalModuleReservations,
  functions: readonly IrFunction[],
  vectorOf: (element: ValType) => NativeVectorLayout | undefined,
  { structOf }: Pick<SealedClassTypes, "structOf">,
  /** (#8635) A program may have a buffer at the same place of a file of the same name as its library. */
  role: LibraryRole | undefined,
): readonly NumberBufferReservation[] {
  const buffers = new Map<string, IrNumberBuffer>();
  const values = new Map<string, IrType>();
  let addressesMemory = false;
  for (const fn of functions)
    forEachPreparedIrInstruction(fn, (instr) => {
      if ("buffer" in instr) buffers.set(instr.buffer.id, instr.buffer);
      if (instr.kind === "buffer.copy") buffers.set(instr.source.id, instr.source);
      if (instr.kind === "buffer.value") values.set(instr.buffer.id, instr.resultType!);
      else if (instr.kind.startsWith("memory.")) addressesMemory = true;
    });
  if (addressesMemory) tx.reserveMemory("physical:addressed-memory", { min: 0 });
  const scope = `physical:${role === "library" ? "library-" : ""}number-buffer`;
  const arrays = new Map<string, TypeReservation>();
  const arrayOf = (kind: BufferElementLayout["storage"]): number => {
    let array = arrays.get(kind);
    if (!array) {
      const name = `__number_buffer_${kind}`;
      const element = { kind };
      array = tx.reserveType(
        `physical:number-buffer:${kind}`,
        { kind: "array", name, element, mutable: true },
        "program",
      );
      arrays.set(kind, array);
    }
    return array.typeIndex;
  };
  // Nullable like the other constant arrays of a module: the numeric presentation widens no other reference.
  const reserveConstant = (id: string, name: string, typeIdx: number): GlobalReservation =>
    tx.reserveGlobal(`${scope}:${id}`, name, { kind: "ref_null", typeIdx }, false, "program");
  return [...buffers.values()].map((buffer) => {
    const { id, name, element } = buffer;
    const { storage } = BUFFER_LAYOUTS[element];
    const value = values.get(id);
    if (value?.kind === "class") {
      const array = structOf(value.shape.classId);
      const global = reserveConstant(id, name, array);
      return { buffer, array, global, value: { global } };
    }
    if (!value) {
      const array = arrayOf(storage);
      return { buffer, array, global: reserveConstant(id, name, array) };
    }
    const layout = vectorOf({ kind: storage });
    if (!layout) throw new Error(`number buffer ${name}: the program has no vector of ${storage} elements`);
    const { arrayTypeIdx: array, vecStructTypeIdx: vector } = layout;
    return {
      buffer,
      array,
      global: reserveConstant(id, name, array),
      value: { vector, global: reserveConstant(`${id}:value`, `${name}.value`, vector) },
    };
  });
}

/** Fills the reserved globals; answers the resolver's question. */
export function fillNumberBuffers(
  tx: PhysicalModuleReservations,
  reserved: readonly NumberBufferReservation[],
): NonNullable<IrLowerResolver["resolveNumberBuffer"]> {
  const places = new Map<string, ReturnType<NonNullable<IrLowerResolver["resolveNumberBuffer"]>>>();
  for (const { buffer, array, global, value } of reserved) {
    const place = { global: tx.physicalIndex(global), array };
    tx.fillGlobal(global, initialElements(buffer, array));
    places.set(buffer.id, value ? { ...place, value: tx.physicalIndex(value.global) } : place);
    if (value?.vector !== undefined)
      tx.fillGlobal(value.global, [
        { op: "i32.const", value: buffer.length },
        { op: "global.get", index: place.global },
        { op: "record.new", type: value.vector },
      ]);
  }
  return ({ id, name }) => {
    const place = places.get(id);
    if (!place) throw new Error(`number buffer ${name} was not reserved`);
    return place;
  };
}

function initialElements({ element, length, contents }: IrNumberBuffer, type: number): NeutralInstr[] {
  if (!contents)
    return [
      { op: "i32.const", value: length },
      { op: "sequence.new_default", type },
    ];
  const { storage } = BUFFER_LAYOUTS[element];
  const constant = (value: number): NeutralInstr => {
    if (storage === "f32") return { op: "f32.const", value };
    return storage === "f64" ? { op: "f64.const", value } : { op: "i32.const", value };
  };
  return [...contents.map(constant), { op: "sequence.new_fixed", type, length }];
}
