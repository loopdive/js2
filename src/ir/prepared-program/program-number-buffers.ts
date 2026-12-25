// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The memory of the number buffers a program's bodies name: one array type for each element, and for each
 * buffer a constant global with its array. Linear memory lays such an array out at compile time, so its address is a
 * constant. A program that addresses memory itself gets an empty one, which its platform gives a size.
 */
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type {
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../wasm/physical/module-reservations.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import type { IrFunction } from "../core/nodes.js";
import { BUFFER_LAYOUTS, type BufferElementLayout, type IrNumberBuffer } from "../core/number-buffers.js";
import type { LibraryRole } from "../program/prepared-contracts.js";
import { forEachPreparedIrInstruction } from "../runtime/prepared-instructions.js";

interface NumberBufferReservation {
  readonly buffer: IrNumberBuffer;
  readonly array: TypeReservation;
  readonly global: GlobalReservation;
}

export function reserveNumberBuffers(
  tx: PhysicalModuleReservations,
  functions: readonly IrFunction[],
  /** (#8635) A program may have a buffer at the same place of a file of the same name as its library. */
  role: LibraryRole | undefined,
): readonly NumberBufferReservation[] {
  const buffers = new Map<string, IrNumberBuffer>();
  let addressesMemory = false;
  for (const fn of functions)
    forEachPreparedIrInstruction(fn, (instr) => {
      if (instr.kind === "buffer.get" || instr.kind === "buffer.set") buffers.set(instr.buffer.id, instr.buffer);
      else if (instr.kind.startsWith("memory.")) addressesMemory = true;
    });
  if (addressesMemory) tx.reserveMemory("physical:addressed-memory", { min: 0 });
  const scope = `physical:${role === "library" ? "library-" : ""}number-buffer`;
  const arrays = new Map<string, TypeReservation>();
  const arrayOf = (kind: BufferElementLayout["storage"]): TypeReservation => {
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
    return array;
  };
  return [...buffers.values()].map((buffer) => {
    const array = arrayOf(BUFFER_LAYOUTS[buffer.element].storage);
    // Nullable like the other constant arrays of a module: the numeric presentation widens no other reference.
    const type = { kind: "ref_null", typeIdx: array.typeIndex } as const;
    return {
      buffer,
      array,
      global: tx.reserveGlobal(`${scope}:${buffer.id}`, buffer.name, type, false, "program"),
    };
  });
}

/** Fills the reserved globals; answers the resolver's question. */
export function fillNumberBuffers(
  tx: PhysicalModuleReservations,
  reserved: readonly NumberBufferReservation[],
): NonNullable<IrLowerResolver["resolveNumberBuffer"]> {
  const places = new Map<string, { readonly global: number; readonly array: number }>();
  for (const { buffer, array, global } of reserved) {
    const place = { global: tx.physicalIndex(global), array: tx.physicalIndex(array) };
    tx.fillGlobal(global, initialElements(buffer, place.array));
    places.set(buffer.id, place);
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
