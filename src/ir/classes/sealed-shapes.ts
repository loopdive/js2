// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The struct of each sealed constructor (`program/sealed-layouts.ts`), as the class contract the instance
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
import type { SealedConstructorId, SealedField, SealedLayouts } from "../program/sealed-layouts.js";

/** The header's one slot. No field slot has this name: theirs start with a dot. */
export const PROTOTYPE_SLOT = "[[Prototype]]";
export const slotOf = (key: string): string => `.${key}`;

const F64 = irVal({ kind: "f64" });
const BOOLEAN = irVal({ kind: "i32", boolean: true });
/** A dynamic value inside a struct: the carrier, because a struct's type outlives the legalization. */
const CARRIER = irVal({ kind: "externref" });
const HEADER: IrClassFieldDescriptor = { name: PROTOTYPE_SLOT, type: CARRIER };

/** How a slot holds its field's values. */
export type SlotStorage =
  | { readonly kind: "f64" | "boolean" | "string" | "dynamic"; readonly type: IrType }
  /** One class, or its null reference for the field's one nullish value (`absent`) or for no value yet. */
  | {
      readonly kind: "reference";
      readonly type: IrType;
      readonly target: SealedConstructorId;
      readonly absent?: "null" | "undefined";
    };

export interface SealedShape {
  readonly shape: IrClassShape;
  readonly fields: ReadonlyMap<string, { readonly field: SealedField; readonly storage: SlotStorage }>;
}

export interface SealedShapes {
  readonly header: IrClassShape;
  readonly byConstructor: ReadonlyMap<SealedConstructorId, SealedShape>;
}

const isClassId = (id: SealedConstructorId): id is IrClassId => id.startsWith("ir-class:");

const instanceClassId = (id: SealedConstructorId): IrClassId =>
  isClassId(id) ? id : createDerivedIrClassId({ parentId: id, role: "sealed-instance", ordinal: 0 });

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
 * second kind of value (a number that may be null, several constructors) stays dynamic: only that slot.
 */
function storageOf({ type }: SealedField): SlotStorage {
  if (type.kind === "object" && type.constructors.length === 1) {
    const target = type.constructors[0]!;
    const typeRef = irClassTypeRef(instanceClassId(target), "sealed instance");
    return {
      kind: "reference",
      type: { kind: "val", val: { kind: "ref_null", typeIdx: 0 }, typeRef },
      target,
      ...(type.absent && { absent: type.absent }),
    };
  }
  if (type.absent === undefined) {
    if (type.kind === "f64" || type.kind === "i32") return { kind: "f64", type: F64 };
    if (type.kind === "boolean") return { kind: "boolean", type: BOOLEAN };
    if (type.kind === "string") return { kind: "string", type: { kind: "string" } };
  }
  return { kind: "dynamic", type: CARRIER };
}

/** The shapes of the sealed constructors, or undefined where there is none. */
export function sealedShapes(
  layouts: SealedLayouts,
  nameOf: (id: SealedConstructorId) => string | undefined,
): SealedShapes | undefined {
  const sealed = [...layouts.constructors].flatMap(([id, verdict]) =>
    verdict.kind === "sealed" ? [[id, verdict] as const] : [],
  );
  const owner = sealed[0]?.[0];
  if (owner === undefined) return undefined;
  const headerId = createDerivedIrClassId({ parentId: owner, role: "sealed-header", ordinal: 0 });
  const header = shapeOf(headerId, "SealedInstance", [HEADER]);
  const byConstructor = new Map(
    sealed.map(([id, layout]): [SealedConstructorId, SealedShape] => {
      const fields = new Map(layout.fields.map((field) => [field.key, { field, storage: storageOf(field) }]));
      const slots = [...fields].map(([key, { storage }]) => ({ name: slotOf(key), type: storage.type }));
      return [
        id,
        { shape: shapeOf(instanceClassId(id), nameOf(id) ?? "Instance", [HEADER, ...slots], header), fields },
      ];
    }),
  );
  return { header, byConstructor };
}
