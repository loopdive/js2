// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The structs of the sealed instances (`classes/sealed-shapes.ts`) in a program: which classes its bodies name,
 * and the struct type of each.
 */
import type { IrBindingId, IrClassId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { ValType } from "../types.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../wasm/physical/type-layout.js";
import type { StructTypeDef, TypeDef } from "../../wasm/model/module-records.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import { forEachInstrDeep, type IrBlock, type IrInstr, type IrValueId } from "../core/nodes.js";
import { IDENTIFIED_HEADER, IDENTITY_FIELD, SEALED_HEADER } from "../core/sealed-header.js";
import { inlineFieldOf, type IrClassFieldDescriptor, type IrClassShape, type IrType } from "../core/types.js";
import type { IdentifiedStructs } from "../../runtime/wasmgc/values/key-hash-body.js";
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

/** Whether a body has a reference to an instance, which can also be of a class that no body names. */
function hasReferences(functions: readonly PreparedIrFunction[]): boolean {
  let isFound = false;
  forEachInstr(functions, ({ resultType: type }) => {
    isFound ||= type?.kind === "val" && type.typeRef?.binding.kind === "class";
  });
  return isFound;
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

const notInline = ({ isInline }: IrClassFieldDescriptor): boolean => !isInline;

/** One class of the plan: its struct takes the ABI's slot. */
export interface PhysicalSealedClass {
  readonly bindingId: IrBindingId;
  readonly shape: IrClassShape;
}

/** The reserved struct types: the ABI's indices, and the resolver's answers about classes. */
export interface SealedClassTypes {
  readonly indices: ReadonlyMap<IrBindingId, number>;
  structOf(classId: IrClassId): number;
  /**
   * (#10890) The header of the structs that can be keys. A library under the program is compiled before they are known, so
   * there all have one hash.
   */
  readonly identified?: IdentifiedStructs;
  readonly resolveClassRecord: NonNullable<IrLowerResolver["resolveClassRecord"]>;
}

/**
 * Whether two of the classes extend the same one and have fields of the same types. It ignores which class a reference
 * holds, because two groups of classes that refer to each other alike are equal too.
 */
function hasTwins(shapes: readonly IrClassShape[]): boolean {
  // Arrays have a type for each kind of element, and no two of them are alike.
  const structures = shapes
    .filter(({ elements }) => !elements)
    .map(({ fields, parent }) =>
      [parent?.classId, ...fields.map(({ type }) => (type.kind === "val" ? type.val.kind : type.kind))].join(),
    );
  return new Set(structures).size < structures.length;
}

export function reserveSealedClasses(
  tx: PhysicalModuleReservations,
  types: readonly TypeDef[],
  classes: readonly PhysicalSealedClass[],
  functions: readonly PreparedIrFunction[],
  stringType: ValType | undefined,
  vectorType: (type: IrType) => ValType | undefined,
  /** The type of the header that the vectors have already, where some hold instances. */
  header: TypeReservation | undefined,
): SealedClassTypes {
  const shapes = classes
    .map(({ shape }) => shape)
    .filter(({ classId }) => !header || classId !== SEALED_HEADER.classId);
  // The structs are the program's: a library that is under it has none of them.
  const reserve = (key: string, type: TypeDef) => tx.reserveType(key, type, "program");
  const nextIndex = (): number => indexPhysicalTypes(types).entries.length;
  // Wasm compares types by structure, but one recursive group has no two equal members. A type before the classes that
  // refers to the last of them puts all into one, so a test can tell twins apart.
  if (hasTwins(shapes)) {
    const last = nextIndex() + shapes.length;
    const fields = [{ name: "last", type: { kind: "ref_null" as const, typeIdx: last }, mutable: false }];
    reserve("physical:sealed-classes:group", { kind: "struct", name: "SealedClasses", fields });
  }
  const root = nextIndex();
  const indexOf = new Map(shapes.map(({ classId }, member) => [classId, root + member]));
  if (header) indexOf.set(SEALED_HEADER.classId, header.typeIndex);
  /** The struct for a class no body names, which has no instance: a slot of it only ever holds null. */
  let empty = shapes.length ? root : undefined;
  const reserveEmpty = (): number => {
    const index = nextIndex();
    reserve("physical:sealed-class:none", { kind: "struct", name: "none", fields: [] });
    return index;
  };
  const structOf = (classId: IrClassId): number => indexOf.get(classId) ?? (empty ??= reserveEmpty());
  // Without any class, a signature can be the first to ask, which is too late for a new type; else a field is.
  if (!shapes.length && hasReferences(functions)) empty = reserveEmpty();
  const fieldType = (type: IrType): ValType => {
    if (type.kind === "string" && stringType) return stringType;
    const vector = vectorType(type);
    if (vector) return vector;
    if (type.kind !== "val") throw new Error(`a sealed instance has no slot for ${type.kind}`);
    if (type.typeRef?.binding.kind === "class")
      return { kind: "ref_null", typeIdx: structOf(type.typeRef.binding.classId) };
    return { kind: type.val.kind } as ValType;
  };
  /** (#10959) The vector that the struct extends, whose fields come first in it. */
  const vectorBelow = (shape: IrClassShape) => {
    const inline = inlineFieldOf(shape);
    const type = inline && vectorType(inline.type);
    if (!type || !("typeIdx" in type)) return undefined;
    const { typeIndex, definition } = indexPhysicalTypes(types).entries[type.typeIdx]!;
    return { typeIndex, fields: (definition as StructTypeDef).fields };
  };
  const parents = new Set(shapes.map(({ parent }) => parent?.classId));
  for (const shape of shapes) {
    const { classId, className, fields, elements, parent } = shape;
    const key = `physical:sealed-class:${classId}`;
    if (elements) {
      reserve(key, { kind: "array", name: className, element: fieldType(elements), mutable: false });
      continue;
    }
    const vector = vectorBelow(shape);
    reserve(key, {
      kind: "struct",
      name: className,
      fields: [
        ...(vector?.fields ?? []),
        ...fields.filter(notInline).map(({ name, type, isReplaced }) => ({
          name,
          type: fieldType(type),
          mutable: type.kind !== "vec" || isReplaced === true,
        })),
      ],
      superTypeIdx: vector?.typeIndex ?? (parent ? structOf(parent.classId) : -1),
      ...((vector || parent) && !parents.has(classId) && { final: true }),
    });
  }
  const identified = indexOf.get(IDENTIFIED_HEADER.classId);
  return {
    identified: identified === undefined ? undefined : { typeIdx: identified, identityField: IDENTITY_FIELD },
    indices: new Map(classes.map(({ bindingId, shape }) => [bindingId, structOf(shape.classId)])),
    structOf,
    resolveClassRecord(shape) {
      const own = shape.fields.filter(notInline);
      const first = vectorBelow(shape)?.fields.length ?? 0;
      const fieldIdx = (name: string): number => {
        const index = own.findIndex((field) => field.name === name);
        return index < 0 ? index : first + index;
      };
      return { typeIdx: structOf(shape.classId), fieldIdx };
    },
  };
}
