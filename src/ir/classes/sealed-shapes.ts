// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The struct of each sealed constructor (`sealed-facts.ts`), as the class contract the instance
 * operations (`sealed-instances.ts`) name. An instance is one struct: a short header, then a slot for each field in the
 * type every store has. It is no `$Object`, so a generic operation that meets one finds no property table to misread.
 *
 * The header is its own class, the parent of all the others: it answers "is this a sealed instance" and "what is its
 * prototype" for a receiver whose constructor is not known. (#9151) Between the two are the classes of
 * `sealed-families.ts`. (#10890) Where a struct can be a key of a Map or Set, the header also has the number that is the
 * key's hash, since WasmGC offers no address.
 */
import { ts } from "../../ts-api.js";
import type { IrClassId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import { propertySlot } from "../../shared/contracts/property-slots.js";
import { irClassTypeRef } from "../abi-bindings.js";
import {
  IDENTITY_SLOT,
  IR_CLASS_SHAPE_CELL,
  type IrClassFieldDescriptor,
  type IrClassShape,
  type IrType,
  PROTOTYPE_SLOT,
  irDynamic,
  irVal,
  irVec,
} from "../core/types.js";
import { type NumberBufferElement, NUMBER_BUFFER_ELEMENTS, typedArrayType } from "../core/number-buffers.js";
import { createDerivedIrClassId } from "../identity.js";
import type { ArrayKind, ElementKind } from "../analysis/object-flow/array-forms.js";
import type { Field, FieldType, SealedLayout } from "../analysis/object-flow/sealed-layouts.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import type { SealedFacts } from "./sealed-facts.js";
import { sealedFamilies, type SealedFamily } from "./sealed-families.js";

export const F64 = irVal({ kind: "f64" });
export const I32 = irVal({ kind: "i32" });
export const I64 = irVal({ kind: "i64" });
export const BOOLEAN = irVal({ kind: "i32", boolean: true });
/** A dynamic value inside a struct: the carrier, because a struct's type outlives the legalization. */
export const CARRIER = irVal({ kind: "externref" });
const PROTOTYPE: IrClassFieldDescriptor = { name: PROTOTYPE_SLOT, type: CARRIER };
const IDENTITY: IrClassFieldDescriptor = { name: IDENTITY_SLOT, type: CARRIER };

/**
 * One class, or its null reference for the one nullish value it can be besides (`absent`) or for no value yet. Where it
 * can be both, the null reference is null, and undefined an instance of its own (`sealed-values.ts`).
 */
export interface ReferenceStorage {
  readonly kind: "reference";
  readonly type: IrType;
  readonly absent: FieldType["nullable"];
  readonly classId: IrClassId;
  target(): StructShape;
}

/** A number, or the one nullish value `absent` as a hole. */
export interface OptionalNumberStorage {
  readonly kind: "optional-f64";
  readonly type: IrType;
  readonly absent: "null" | "undefined";
}

/**
 * How a slot, a parameter or a result holds its values. (#9609) `numbers` is for a parameter or a result alone: an array
 * for which `source-number-vectors.ts` has a form of its own, which the code on both sides uses.
 */
export type SlotStorage =
  | { readonly kind: "f64" | "int32" | "boolean" | "string" | "dynamic" | "numbers"; readonly type: IrType }
  | OptionalNumberStorage
  | ReferenceStorage;

/** A dynamic value that a parameter or a result holds. */
export const DYNAMIC: SlotStorage = { kind: "dynamic", type: irDynamic() };

/** What a struct holds that no site sees: a vector, and an object or null. */
export type HiddenStorage =
  | { readonly kind: "elements"; readonly type: IrType; readonly element: IrType }
  | { readonly kind: "object"; readonly type: IrType };

/** One struct under the header: its slots, after the header's. A fixed array has no header and no slots. */
export interface StructShape {
  readonly shape: IrClassShape;
  readonly slots: ReadonlyMap<string, { readonly storage: SlotStorage | HiddenStorage }>;
}

export interface SealedSlot {
  /** The ancestor that first declared a shared slot, if any. */
  readonly declaredBy?: IrClassShape;
  readonly field: Field;
  readonly storage: SlotStorage;
}

export interface SealedShape extends StructShape {
  readonly slots: ReadonlyMap<string, SealedSlot>;
}

export interface SealedShapes {
  readonly header: IrClassShape;
  /** Every sealed instance, known by nothing but the header. */
  readonly root: SealedShape;
  readonly of: ReadonlyMap<SealedConstructor, SealedShape>;
  /** The arrays of a kind (`proven-array-forms.ts`). */
  arrayOf(kind: ArrayKind): StructShape;
  storageOf(type: FieldType): SlotStorage;
  /** The closest class of all the constructors, with the slots that all of them have in the same place. */
  commonOf(makers: readonly SealedConstructor[]): SealedShape;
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
 * A number, a Boolean and a string have a slot of their own type, and an instance a reference to the closest class of
 * all the constructors that it can be from. A field with a second kind of value (a string that may be null) stays
 * dynamic: only that slot. So does a reference to an object without a struct.
 */
function storageOf(type: FieldType, targetOf: (layouts: readonly SealedLayout[]) => Target | undefined): SlotStorage {
  const target = type.kind === "instance" ? targetOf(type.layouts) : undefined;
  if (target) return referenceTo(target.classId, target.shape, type.nullable);
  if (type.nullable === "never") {
    if (type.kind === "number") return { kind: "f64", type: F64 };
    if (type.kind === "int32") return { kind: "int32", type: I32 };
    if (type.kind === "boolean") return { kind: "boolean", type: BOOLEAN };
    if (type.kind === "string") return { kind: "string", type: { kind: "string" } };
  }
  return { kind: "dynamic", type: CARRIER };
}

export const referenceTo = (
  classId: IrClassId,
  target: () => StructShape,
  absent: FieldType["nullable"],
): ReferenceStorage => ({
  kind: "reference",
  type: { kind: "val", val: { kind: "ref_null", typeIdx: 0 }, typeRef: irClassTypeRef(classId, "sealed instance") },
  absent,
  classId,
  target,
});

/** The slots of an array: its elements by index, and an ordinary array for the keys that are no dense index. */
export const ELEMENTS_SLOT = "elements";
export const OTHERS_SLOT = "others";
/** (#10720) Beside a vector of int32s: a vector with the numbers that are none, or null. */
export const FAR_SLOT = "far";
/** An element of an array of numbers, and whatever else is a number or undefined. */
export const OPTIONAL_NUMBER = { kind: "optional-f64", type: F64, absent: "undefined" } as const;
const NULLABLE_NUMBER = { kind: "optional-f64", type: F64, absent: "null" } as const;
const OBJECT_OR_NULL = { kind: "object", type: CARRIER } as const;
export const FAR_NUMBERS = { kind: "object", type: irVec(F64) } as const;

/** What the vector holds for an element, by kind. */
export const ELEMENT_TYPES: Readonly<Record<ElementKind, IrType>> = { number: F64, value: CARRIER, int32: I32 };

const fixedArrayShape = (classId: IrClassId, elements: IrType): StructShape => ({
  shape: { ...shapeOf(classId, "FixedArray", []), elements },
  slots: new Map(),
});

function growingArrayShape(classId: IrClassId, kind: ElementKind, header: IrClassShape): StructShape {
  const element = ELEMENT_TYPES[kind];
  const elements = { kind: "elements", type: irVec(element), element } as const;
  const hidden: [name: string, storage: HiddenStorage][] = [
    [ELEMENTS_SLOT, elements],
    [OTHERS_SLOT, OBJECT_OR_NULL],
  ];
  const fields: IrClassFieldDescriptor[] = hidden.map(([name, { type }]) => ({ name, type }));
  if (kind === "int32") {
    hidden.push([FAR_SLOT, FAR_NUMBERS]);
    fields.push({ name: FAR_SLOT, type: FAR_NUMBERS.type, isReplaced: true });
  }
  return {
    shape: shapeOf(classId, "ProvenArray", [...header.fields, ...fields], header),
    slots: new Map(hidden.map(([name, storage]) => [name, { storage }])),
  };
}

/** (#10800) Beside the memory of a typed array that can be one of several: the place of its own in `NUMBER_BUFFER_ELEMENTS`. */
export const KIND_SLOT = "kind";

/** (#10028) A typed array: its memory, whose length never changes. */
function typedArrayShape(
  classId: IrClassId,
  element: NumberBufferElement | "mixed",
  header: IrClassShape,
): StructShape {
  const type = typedArrayType({ element: element === "mixed" ? "float64" : element });
  const storages: [name: string, storage: SlotStorage | HiddenStorage][] = [[ELEMENTS_SLOT, { kind: "object", type }]];
  if (element === "mixed") storages.push([KIND_SLOT, { kind: "int32", type: I32 }]);
  const fields = storages.map(([name, storage]) => ({ name, type: storage.type }));
  return {
    shape: shapeOf(classId, "ProvenTypedArray", [...header.fields, ...fields], header),
    slots: new Map(storages.map(([name, storage]) => [name, { storage }])),
  };
}

/** A class whose struct exists once all are made. */
interface Target {
  readonly classId: IrClassId;
  shape(): StructShape;
}

type KeyFacts = Pick<SealedFacts, "areKeys">;

/** The class of the header, which derives from the unit `parentId`. */
export const headerShape = (parentId: IrUnitId, { areKeys }: KeyFacts): IrClassShape =>
  shapeOf(createDerivedIrClassId({ parentId, role: "sealed-header", ordinal: 0 }), "SealedInstance", [
    PROTOTYPE,
    ...(areKeys ? [IDENTITY] : []),
  ]);

/** Array layouts share a stable identity even in programs that keep general objects. */
export function arrayShapes(parentId: IrUnitId, keys: KeyFacts): Pick<SealedShapes, "header" | "arrayOf"> {
  const header = headerShape(parentId, keys);
  const arrayId = (ordinal: number): IrClassId => createDerivedIrClassId({ parentId, role: "sealed-array", ordinal });
  const growing = (first: number) => ({
    number: growingArrayShape(arrayId(first), "number", header),
    value: growingArrayShape(arrayId(first + 1), "value", header),
  });
  const arrays = {
    growing: {
      ...growing(0),
      int32: growingArrayShape(arrayId(7 + NUMBER_BUFFER_ELEMENTS.length), "int32", header),
    },
    fixed: {
      number: fixedArrayShape(arrayId(2), ELEMENT_TYPES.number),
      value: fixedArrayShape(arrayId(3), ELEMENT_TYPES.value),
      int32: fixedArrayShape(arrayId(4), ELEMENT_TYPES.int32),
    },
    dense: growing(5 + NUMBER_BUFFER_ELEMENTS.length),
  };
  const typed = new Map<NumberBufferElement | "mixed", StructShape>([
    ...NUMBER_BUFFER_ELEMENTS.map(
      (element, index) => [element, typedArrayShape(arrayId(5 + index), element, header)] as const,
    ),
    ["mixed", typedArrayShape(arrayId(8 + NUMBER_BUFFER_ELEMENTS.length), "mixed", header)],
  ]);
  const arrayOf = (kind: ArrayKind): StructShape => {
    if (kind.form === "typed") return typed.get(kind.elements)!;
    return kind.form === "dense" ? arrays.dense[kind.elements] : arrays[kind.form][kind.elements];
  };
  return { header, arrayOf };
}

/** The shapes of the sealed constructors and arrays. Classes that belong to no constructor derive from the unit `parentId`. */
export function sealedShapes(
  facts: Pick<SealedFacts, "constructors" | "arrays" | "accesses" | "bodies" | "areKeys">,
  unitOf: (maker: SealedConstructor) => IrUnitId,
  parentId: IrUnitId,
): SealedShapes {
  const { constructors } = facts;
  const { header, arrayOf } = arrayShapes(parentId, facts);
  const families = sealedFamilies(facts);
  const classIds = new Map<SealedConstructor | SealedFamily, IrClassId>([
    ...families.map(
      (family, ordinal) => [family, createDerivedIrClassId({ parentId, role: "sealed-family", ordinal })] as const,
    ),
    ...constructors.map((maker) => {
      const { isLiteral, ordinal } = maker;
      const role = isLiteral ? "sealed-literal" : "sealed-instance";
      return [maker, createDerivedIrClassId({ parentId: unitOf(maker), role, ordinal })] as const;
    }),
  ]);
  const familyOf = (makers: readonly SealedConstructor[]): SealedFamily | undefined =>
    families.filter(({ members }) => makers.every((maker) => members.has(maker))).pop();
  /** One constructor's own class, or the closest one above several. */
  const closest = (makers: readonly SealedConstructor[]): SealedConstructor | SealedFamily | undefined =>
    makers.length === 1 ? makers[0] : familyOf(makers);

  const shapes = new Map<SealedConstructor | SealedFamily, SealedShape>();
  const root: SealedShape = { shape: header, slots: new Map() };
  const makerOf = new Map(constructors.map((maker) => [maker.layout, maker]));
  const targetOf = (layouts: readonly SealedLayout[]): Target | undefined => {
    if (!layouts.every((layout) => makerOf.has(layout))) return undefined;
    const target = closest(layouts.map((layout) => makerOf.get(layout)!));
    return target
      ? { classId: classIds.get(target)!, shape: () => shapes.get(target)! }
      : { classId: header.classId, shape: () => root };
  };
  const storage = (type: FieldType): SlotStorage => {
    if (type.kind === "array") {
      const array = arrayOf(type);
      // No instance of it could stand for undefined beside null.
      if (type.form === "fixed" && type.nullable === "both") return { kind: "dynamic", type: CARRIER };
      return referenceTo(array.shape.classId, () => array, type.nullable);
    }
    const isNumeric = type.kind === "number" || type.kind === "int32";
    if (isNumeric && type.nullable === "undefined") return OPTIONAL_NUMBER;
    if (isNumeric && type.nullable === "null") return NULLABLE_NUMBER;
    return storageOf(type, targetOf);
  };
  /** The class of `target`: the slots of its family, and then those of `fields` that the family lacks. */
  const addShape = (
    target: SealedConstructor | SealedFamily,
    name: string,
    fields: readonly Field[],
    family: SealedFamily | undefined,
  ): void => {
    const parent = family ? shapes.get(family)! : root;
    const own = new Map(fields.map((field) => [field.name, field]));
    const slots = new Map<string, SealedSlot>();
    for (const [key, slot] of parent.slots)
      slots.set(key, { ...slot, declaredBy: slot.declaredBy ?? parent.shape, field: own.get(key) ?? slot.field });
    for (const [key, field] of own) if (!slots.has(key)) slots.set(key, { field, storage: storage(field.type) });
    const descriptors = [...slots].map(([key, slot]) => ({ name: propertySlot(key), type: slot.storage.type }));
    shapes.set(target, {
      shape: shapeOf(classIds.get(target)!, name, [...header.fields, ...descriptors], parent.shape),
      slots,
    });
  };
  for (const family of families) addShape(family, "SealedFamily", [...family.fields.values()], family.parent);
  for (const maker of constructors) addShape(maker, maker.layout.name, maker.layout.fields, familyOf([maker]));
  return {
    header,
    root,
    of: new Map(constructors.map((maker) => [maker, shapes.get(maker)!])),
    arrayOf,
    storageOf: storage,
    commonOf(makers) {
      const target = closest(makers);
      return target ? shapes.get(target)! : root;
    },
  };
}
