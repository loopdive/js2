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
import type { Field, SealedLayout } from "../analysis/object-flow/sealed-layouts.js";
import type { SealedConstructor } from "./sealed-facts.js";

/** The header's one slot. No field slot has this name: theirs start with a dot. */
export const PROTOTYPE_SLOT = "[[Prototype]]";
export const slotOf = (key: string): string => `.${key}`;

const F64 = irVal({ kind: "f64" });
export const BOOLEAN = irVal({ kind: "i32", boolean: true });
/** A dynamic value inside a struct: the carrier, because a struct's type outlives the legalization. */
const CARRIER = irVal({ kind: "externref" });
const HEADER: IrClassFieldDescriptor = { name: PROTOTYPE_SLOT, type: CARRIER };

/** How a slot holds its field's values. */
export type SlotStorage =
  | { readonly kind: "f64" | "boolean" | "string" | "dynamic"; readonly type: IrType }
  /** One class, or its null reference for the field's one nullish value (`absent`) or for no value yet. */
  | { readonly kind: "reference"; readonly type: IrType; readonly absent: "never" | "null" | "undefined" };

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
function storageOf({ type }: Field, classIds: ReadonlyMap<SealedLayout, IrClassId>): SlotStorage {
  if (type.kind === "instance" && type.layouts.length === 1 && type.nullable !== "both") {
    const target = classIds.get(type.layouts[0]!);
    if (target)
      return {
        kind: "reference",
        type: {
          kind: "val",
          val: { kind: "ref_null", typeIdx: 0 },
          typeRef: irClassTypeRef(target, "sealed instance"),
        },
        absent: type.nullable,
      };
  }
  if (type.nullable === "never") {
    if (type.kind === "number" || type.kind === "int32") return { kind: "f64", type: F64 };
    if (type.kind === "boolean") return { kind: "boolean", type: BOOLEAN };
    if (type.kind === "string") return { kind: "string", type: { kind: "string" } };
  }
  return { kind: "dynamic", type: CARRIER };
}

/** The shapes of the sealed constructors, of which there is at least one. */
export function sealedShapes(
  constructors: readonly SealedConstructor[],
  unitOf: (maker: SealedConstructor) => IrUnitId,
): SealedShapes {
  const classIdOf = (role: "sealed-header" | "sealed-instance", maker: SealedConstructor): IrClassId =>
    createDerivedIrClassId({ parentId: unitOf(maker), role, ordinal: 0 });
  const header = shapeOf(classIdOf("sealed-header", constructors[0]!), "SealedInstance", [HEADER]);
  const classIds = new Map(constructors.map((maker) => [maker.layout, classIdOf("sealed-instance", maker)]));
  const shapeFor = ({ layout }: SealedConstructor): SealedShape => {
    const slots = new Map(layout.fields.map((field) => [field.name, { field, storage: storageOf(field, classIds) }]));
    const fields = [...slots].map(([key, { storage }]) => ({ name: slotOf(key), type: storage.type }));
    return { shape: shapeOf(classIds.get(layout)!, layout.name, [HEADER, ...fields], header), slots };
  };
  return { header, of: new Map(constructors.map((maker) => [maker, shapeFor(maker)])) };
}
