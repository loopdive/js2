// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The structs of the sealed instances (`classes/sealed-shapes.ts`) in a program: which classes its bodies name,
 * and the struct type of each.
 */
import type { IrBindingId, IrClassId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { ValType } from "../types.js";
import type { PhysicalModuleReservations } from "../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../wasm/physical/type-layout.js";
import {
  nativeVectorPhysicalType,
  type NativeVectorTypeReservations,
} from "../../backend/wasmgc/resources/native-vectors.js";
import type { TypeDef } from "../../wasm/model/module-records.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import { forEachInstrDeep, type IrBlock, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrClassShape, IrType } from "../core/types.js";
import type { PreparedIrFunction } from "../runtime/contracts/prepared.js";

const asyncBodies = (fn: PreparedIrFunction): readonly Pick<IrBlock, "instrs">[] =>
  (fn.asyncRuntime?.states ?? fn.asyncPlan?.states ?? []).map(({ body }) => ({ instrs: body }));

function forEachInstr(
  functions: readonly PreparedIrFunction[],
  visit: (instr: IrInstr, fn: PreparedIrFunction) => void,
): void {
  for (const fn of functions)
    for (const { instrs } of [...fn.blocks, ...asyncBodies(fn)])
      for (const root of instrs) forEachInstrDeep(root, (instr) => visit(instr, fn));
}

/**
 * Each class the bodies name, a parent before its children, with the first body that names it. Asked of the draft too,
 * where a function with an async plan has no runtime states yet.
 */
export function sealedClasses(
  functions: readonly PreparedIrFunction[],
): readonly { readonly shape: IrClassShape; readonly ownerUnitId: IrUnitId }[] {
  const found = new Map<IrClassId, { shape: IrClassShape; ownerUnitId: IrUnitId }>();
  const add = (shape: IrClassShape, ownerUnitId: IrUnitId): void => {
    if (found.has(shape.classId)) return;
    if (shape.parent) add(shape.parent, ownerUnitId);
    found.set(shape.classId, { shape, ownerUnitId });
  };
  forEachInstr(functions, (instr, fn) => {
    if (instr.kind === "class.instanceof") add(instr.targetShape, fn.unitId);
    else if (instr.resultType?.kind === "class") add(instr.resultType.shape, fn.unitId);
  });
  return [...found.values()];
}

/** The places that make an instance of a constructor. One without a prototype is undefined (`sealed-values.ts`). */
export function sealedAllocations(functions: readonly PreparedIrFunction[]): number {
  let count = 0;
  let noPrototypes = new Set<IrValueId>();
  let owner: PreparedIrFunction | undefined;
  forEachInstr(functions, (instr, fn) => {
    if (fn !== owner) [owner, noPrototypes] = [fn, new Set()];
    if (instr.kind === "const" && instr.value.kind === "null") noPrototypes.add(instr.result!);
    else if (instr.kind === "class.new" && !noPrototypes.has(instr.args[0]!)) count++;
  });
  return count;
}

/** One class of the plan: its struct takes the ABI's slot. */
export interface PhysicalSealedClass {
  readonly bindingId: IrBindingId;
  readonly shape: IrClassShape;
}

/** The reserved struct types: the ABI's indices, and the resolver's answers about classes. */
export interface SealedClassTypes {
  readonly indices: ReadonlyMap<IrBindingId, number>;
  structOf(classId: IrClassId): number;
  readonly resolveClassRecord: NonNullable<IrLowerResolver["resolveClassRecord"]>;
}

/**
 * Wasm compares types by structure, so a cast could not tell two classes of equal fields apart. The second one extends
 * a copy of the header that extends the header, the third one a copy of that copy. The key ignores which class a
 * reference holds, because two groups of classes that refer to each other alike are equal too.
 */
function twinDepths(shapes: readonly IrClassShape[]): ReadonlyMap<IrClassId, number> {
  const seen = new Map<string, number>();
  return new Map(
    shapes.map(({ classId, fields }) => {
      const key = fields.map(({ type }) => (type.kind === "val" ? type.val.kind : type.kind)).join();
      const depth = seen.get(key) ?? 0;
      seen.set(key, depth + 1);
      return [classId, depth];
    }),
  );
}

export function reserveSealedClasses(
  tx: PhysicalModuleReservations,
  types: readonly TypeDef[],
  classes: readonly PhysicalSealedClass[],
  stringType: ValType | undefined,
  vectors: NativeVectorTypeReservations | undefined,
): SealedClassTypes | undefined {
  if (!classes.length) return undefined;
  const [header, ...instances] = classes.map((row) => row.shape);
  const depthOf = twinDepths(instances);
  const depth = Math.max(0, ...depthOf.values());
  const root = indexPhysicalTypes(types).entries.length;
  const indexOf = new Map(instances.map(({ classId }, position) => [classId, root + depth + 1 + position]));
  /** The header's own, and that of a class no body names: it has no instance, so a slot of it only ever holds null. */
  const structOf = (classId: IrClassId): number => indexOf.get(classId) ?? root;
  const fieldType = (type: IrType): ValType => {
    if (type.kind === "string" && stringType) return stringType;
    const vector = vectors && nativeVectorPhysicalType(vectors, type);
    if (vector) return vector;
    if (type.kind !== "val") throw new Error(`a sealed instance has no slot for ${type.kind}`);
    if (type.typeRef?.binding.kind === "class")
      return { kind: "ref_null", typeIdx: structOf(type.typeRef.binding.classId) };
    return { kind: type.val.kind } as ValType;
  };
  const reserve = (name: string, shape: IrClassShape, superTypeIdx: number, final?: true): void => {
    const fields = shape.fields.map((field) => ({ name: field.name, type: fieldType(field.type), mutable: true }));
    tx.reserveType(`physical:sealed-class:${name}`, {
      kind: "struct",
      name: shape.className,
      fields,
      superTypeIdx,
      ...(final && { final }),
    });
  };
  for (let level = 0; level <= depth; level++) reserve(`header:${level}`, header!, level === 0 ? -1 : root + level - 1);
  for (const shape of instances) reserve(shape.classId, shape, root + depthOf.get(shape.classId)!, true);
  return {
    indices: new Map(classes.map(({ bindingId, shape }) => [bindingId, structOf(shape.classId)])),
    structOf,
    resolveClassRecord: ({ classId, fields }) => ({
      typeIdx: structOf(classId),
      fieldIdx: (name) => fields.findIndex((field) => field.name === name),
    }),
  };
}
