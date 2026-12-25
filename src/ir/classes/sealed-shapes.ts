// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The struct of each sealed constructor (`sealed-facts.ts`), as the class contract the instance
 * operations (`sealed-instances.ts`) name. An instance is one struct: a short header, then a slot for each field in the
 * type every store has. It is no `$Object`, so a generic operation that meets one finds no property table to misread.
 *
 * The header is its own class, the parent of all the others: it answers "is this a sealed instance" and "what is its
 * prototype" for a receiver whose constructor is not known.
 */
import type { IrClassId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irClassTypeRef } from "../abi-bindings.js";
import {
  IR_CLASS_SHAPE_CELL,
  type IrClassFieldDescriptor,
  type IrClassShape,
  type IrType,
  irVal,
} from "../core/types.js";
import { createDerivedIrClassId } from "../identity.js";
import type { Field, FieldType, SealedLayout } from "../analysis/object-flow/sealed-layouts.js";
import type { SealedConstructor } from "./sealed-constructors.js";

/** The header's one slot. No field slot has this name: theirs start with a dot. */
export const PROTOTYPE_SLOT = "[[Prototype]]";
export const slotOf = (key: string): string => `.${key}`;

export const F64 = irVal({ kind: "f64" });
export const I32 = irVal({ kind: "i32" });
export const BOOLEAN = irVal({ kind: "i32", boolean: true });
/** A dynamic value inside a struct: the carrier, because a struct's type outlives the legalization. */
const CARRIER = irVal({ kind: "externref" });
const HEADER: IrClassFieldDescriptor = { name: PROTOTYPE_SLOT, type: CARRIER };

/**
 * One class, or its null reference for the one nullish value it can be besides (`absent`) or for no value yet. Where it
 * can be both, the null reference is null, and undefined an instance of its own (`sealed-values.ts`).
 */
export interface ReferenceStorage {
  readonly kind: "reference";
  readonly type: IrType;
  readonly absent: FieldType["nullable"];
  readonly classId: IrClassId;
  target(): SealedShape;
}

/** How a slot, a parameter or a result holds its values. */
export type SlotStorage =
  | { readonly kind: "f64" | "int32" | "boolean" | "string" | "dynamic"; readonly type: IrType }
  | ReferenceStorage;

export interface SealedSlot {
  readonly field: Field;
  readonly storage: SlotStorage;
}

export interface SealedShape {
  readonly shape: IrClassShape;
  readonly slots: ReadonlyMap<string, SealedSlot>;
}

export interface SealedShapes {
  readonly header: IrClassShape;
  readonly of: ReadonlyMap<SealedConstructor, SealedShape>;
  storageOf(type: FieldType): SlotStorage;
}

const shapeOf = (
  classId: IrClassId,
  className: string,
  fields: readonly IrClassFieldDescriptor[],
  parent?: IrClassShape,
): IrClassShape => ({
  [IR_CLASS_SHAPE_CELL]: true,
  classId,
  className,
  fields,
  methods: [],
  // `new` allocates with a value for each slot; the constructor's body then runs as a call.
  constructorParams: fields.map((field) => field.type),
  ...(parent && { parent }),
});

/**
 * A number, a Boolean and a string have a slot of their own type, and one class of objects a reference. A field with a
 * second kind of value (a number that may be null, several constructors) stays dynamic: only that slot. So does a
 * reference to an object without a struct.
 */
function storageOf(type: FieldType, targets: ReadonlyMap<SealedLayout, () => SealedShape>, ids: ClassIds): SlotStorage {
  if (type.kind === "instance" && type.layouts.length === 1) {
    const [layout] = type.layouts;
    const [classId, target] = [ids.get(layout!), targets.get(layout!)];
    if (classId && target)
      return {
        kind: "reference",
        type: {
          kind: "val",
          val: { kind: "ref_null", typeIdx: 0 },
          typeRef: irClassTypeRef(classId, "sealed instance"),
        },
        absent: type.nullable,
        classId,
        target,
      };
  }
  if (type.nullable === "never") {
    if (type.kind === "number") return { kind: "f64", type: F64 };
    if (type.kind === "int32") return { kind: "int32", type: I32 };
    if (type.kind === "boolean") return { kind: "boolean", type: BOOLEAN };
    if (type.kind === "string") return { kind: "string", type: { kind: "string" } };
  }
  return { kind: "dynamic", type: CARRIER };
}

type ClassIds = ReadonlyMap<SealedLayout, IrClassId>;

/** The shapes of the sealed constructors, of which there is at least one. */
export function sealedShapes(
  constructors: readonly SealedConstructor[],
  unitOf: (maker: SealedConstructor) => IrUnitId,
): SealedShapes {
  const classIdOf = (role: "sealed-header" | "sealed-instance", maker: SealedConstructor): IrClassId =>
    createDerivedIrClassId({ parentId: unitOf(maker), role, ordinal: maker.ordinal });
  const header = shapeOf(classIdOf("sealed-header", constructors[0]!), "SealedInstance", [HEADER]);
  const classIds = new Map(constructors.map((maker) => [maker.layout, classIdOf("sealed-instance", maker)]));
  const targets = new Map(constructors.map((maker) => [maker.layout, () => shapes.get(maker)!]));
  const storage = (type: FieldType): SlotStorage => storageOf(type, targets, classIds);
  const shapeFor = ({ layout }: SealedConstructor): SealedShape => {
    const slots = new Map(layout.fields.map((field) => [field.name, { field, storage: storage(field.type) }]));
    const fields = [...slots].map(([key, slot]) => ({ name: slotOf(key), type: slot.storage.type }));
    return { shape: shapeOf(classIds.get(layout)!, layout.name, [HEADER, ...fields], header), slots };
  };
  const shapes = new Map(constructors.map((maker) => [maker, shapeFor(maker)]));
  return { header, of: shapes, storageOf: storage };
}
