// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { DESCRIPTOR_WORD } from "../../../shared/contracts/descriptor-word.js";
import {
  BRAND_NUMBER_BITS,
  REALM_BRAND,
  isNumberedBrand,
  type RealmBrand,
} from "../../../shared/contracts/realm-brands.js";
import { BUILTIN_GUARDED_FLAG } from "./builtin-function-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";

/**
 * The ordinary object's encodings, in one table: a property entry's flags (`writable` … `tombstone`), the object's own
 * flags (`nonExtensible` … `nullPrototype`, then the realm's brands `REALM_BRAND`: [[ErrorData]] and the Array exotic
 * object), and (`DESCRIPTOR_WORD`, shared with the IR) a descriptor word's presence bits. Presence bits do not encode an
 * operand value.
 */
export const ORDINARY_OBJECT_DESCRIPTOR_ENCODING = Object.freeze({
  writable: 1,
  enumerable: 2,
  configurable: 4,
  accessor: 8,
  /** (#8162) An exported binding of a module namespace object (`module-namespace-bodies.ts`). */
  moduleBinding: 16,
  /** (#9262) A built-in's property that the program's start froze: another object may still have its own of the key. */
  frozenBuiltIn: 32,
  /** The immutable entry key is a string known at construction to have no array index. */
  literalName: 64,
  tombstone: 128,
  nonExtensible: 1,
  sealed: 2,
  frozen: 4,
  nullPrototype: 128,
  errorData: REALM_BRAND.error,
  arrayExotic: REALM_BRAND.array,
  noneHeap: -18,
  writableSpecified: DESCRIPTOR_WORD.writableSpecified,
  enumerableSpecified: DESCRIPTOR_WORD.enumerableSpecified,
  configurableSpecified: DESCRIPTOR_WORD.configurableSpecified,
  hasValue: DESCRIPTOR_WORD.hasValue,
  getterSpecified: DESCRIPTOR_WORD.getterSpecified,
  setterSpecified: DESCRIPTOR_WORD.setterSpecified,
});

/** The object flags of the integrity level frozen, which includes the levels below it. */
export const FROZEN_OBJECT =
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nonExtensible |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.sealed |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.frozen;

/**
 * The object flags that say nothing about which properties an object has. With no other flag, its table holds them all,
 * but for a String wrapper's and the global object's. (#9262) The frozen built-ins have these flags.
 */
export const PLAIN_MARKS = ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nullPrototype | FROZEN_OBJECT | REALM_BRAND.hardened;

/** Descriptor bits that can refuse a verified nonnull own data entry. */
export function maskOwnDataEntryFlags(
  entryTypeIdx: TypeHandle,
  entry: number,
  required: boolean | "fixed" = false,
): NeutralInstr[] {
  const { accessor, tombstone, writable, configurable, moduleBinding } = ORDINARY_OBJECT_DESCRIPTOR_ENCODING;
  // A fixed entry survives every legal redefinition with the same value.
  const mask = required === "fixed" ? writable | configurable | moduleBinding : required ? writable : 0;
  return [
    { op: "local.get", index: entry },
    { op: "record.get", type: entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
    { op: "i32.const", value: accessor | tombstone | mask },
    { op: "i32.and" },
  ];
}

/** Update a checked own writable data entry and return success. Only the value changes. */
export function storeOwnDataValue(entryTypeIdx: TypeHandle, entry: number, value: number): NeutralInstr[] {
  return [
    { op: "local.get", index: entry },
    { op: "object.non_null" },
    { op: "local.get", index: value },
    { op: "value.to_object" },
    { op: "record.set", type: entryTypeIdx, field: PROP_ENTRY_FIELD.value },
    { op: "i32.const", value: 1 },
  ];
}

/** The `$Object` of the externref on the stack. */
export const asOrdinaryObject = (objectTypeIdx: number): NeutralInstr[] => [
  { op: "value.to_object" },
  { op: "object.as", type: objectTypeIdx },
];
/** The own flags word (`OBJECT_FIELD.flags`) of the object whose externref `object` pushes. */
export function objectFlags(objectTypeIdx: number, object: readonly NeutralInstr[]): NeutralInstr[] {
  return [
    ...object,
    ...asOrdinaryObject(objectTypeIdx),
    { op: "record.get", type: objectTypeIdx, field: OBJECT_FIELD.flags },
  ];
}
/** (#8150) Whether (an i32) no write has changed the guarded object whose externref `object` pushes. */
export const hasGuardMark = (objectTypeIdx: number, object: readonly NeutralInstr[]): NeutralInstr[] => [
  ...objectFlags(objectTypeIdx, object),
  { op: "i32.const", value: BUILTIN_GUARDED_FLAG },
  { op: "i32.and" },
  { op: "i32.const", value: 0 },
  { op: "i32.ne" },
];
/** (#8634) Whether (an i32, not 0) an object whose flags word `flags` pushes has the realm brand `brand`. */
export function testBrand(flags: readonly NeutralInstr[], brand: RealmBrand): NeutralInstr[] {
  return isNumberedBrand(brand)
    ? [...brandNumber(flags), { op: "i32.const", value: brand }, { op: "i32.eq" }]
    : [...flags, { op: "i32.const", value: brand }, { op: "i32.and" }];
}
/** Whether (an i32, not 0) the externref `object` pushes is an object of `objectTypeIdx` with the realm brand `brand`. */
export const isBrandedObject = (
  objectTypeIdx: number,
  object: readonly NeutralInstr[],
  brand: RealmBrand,
): NeutralInstr[] => [
  ...object,
  { op: "value.to_object" },
  { op: "object.is", type: objectTypeIdx },
  {
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then: testBrand(objectFlags(objectTypeIdx, object), brand),
    else: [{ op: "i32.const", value: 0 }],
  },
];
/** (#8634) The number of a numbered brand, still in its place, of the flags word or brand `word` pushes; 0 for none. */
export const brandNumber = (word: readonly NeutralInstr[]): NeutralInstr[] => [
  ...word,
  { op: "i32.const", value: BRAND_NUMBER_BITS },
  { op: "i32.and" },
];
/** (#7354 G1, A1) The realm brand `brand` given to the object, so far without a numbered one, `object` pushes. */
export function markBrand(objectTypeIdx: number, object: readonly NeutralInstr[], brand: RealmBrand): NeutralInstr[] {
  return updateObjectFlags(objectTypeIdx, object, brand, "i32.or");
}
/** `bit` (an object flag; a brand: {@link markBrand}) set in the flags of the object whose externref `object` pushes. */
export function markObjectFlag(objectTypeIdx: number, object: readonly NeutralInstr[], bit: number): NeutralInstr[] {
  return updateObjectFlags(objectTypeIdx, object, bit, "i32.or");
}
/** (#8130) `bit` cleared in the flags of the object whose externref `object` pushes. */
export function clearObjectFlag(objectTypeIdx: number, object: readonly NeutralInstr[], bit: number): NeutralInstr[] {
  return updateObjectFlags(objectTypeIdx, object, ~bit, "i32.and");
}
function updateObjectFlags(
  objectTypeIdx: number,
  object: readonly NeutralInstr[],
  operand: number,
  op: "i32.or" | "i32.and",
): NeutralInstr[] {
  return [
    ...object,
    ...asOrdinaryObject(objectTypeIdx),
    ...objectFlags(objectTypeIdx, object),
    { op: "i32.const", value: operand },
    { op },
    { op: "record.set", type: objectTypeIdx, field: OBJECT_FIELD.flags },
  ];
}
/**
 * (#7354 A1) The realm's one brand dispatch of a define: `array` (the realm's ArrayDefineOwnProperty) where the object
 * whose externref `object` pushes is an Array exotic object, else `ordinary`, as one `if` of `blockType`.
 */
export function ifArrayBrand(
  objectTypeIdx: number,
  object: readonly NeutralInstr[],
  blockType: Extract<NeutralInstr, { op: "if" }>["blockType"],
  array: NeutralInstr[],
  ordinary: NeutralInstr[],
): NeutralInstr[] {
  return [
    ...testBrand(objectFlags(objectTypeIdx, object), REALM_BRAND.array),
    { op: "if", blockType, then: array, ...(ordinary.length > 0 ? { else: ordinary } : {}) },
  ];
}
export interface OrdinaryDescriptorFlags {
  readonly writable: number;
  readonly enumerable: number;
  readonly configurable: number;
  readonly accessor: number;
  readonly nonExtensible: number;
  readonly sealed: number;
  readonly frozen: number;
  readonly noneHeap: TypeHandle;
}
export interface OrdinaryDescriptorErrors {
  readonly constructorIdx: FuncHandle;
  readonly tagIdx: number;
  /** Pre-acquired string literal operands, in the donor's evaluation order. */
  readonly messages: readonly (readonly NeutralInstr[])[];
  /**
   * (#6770 S4) The define-REJECTION channel: when present, every
   * ValidateAndApplyPropertyDescriptor rejection parks its TypeError in this
   * externref global before throwing it, so `Reflect.defineProperty` can turn
   * exactly that throw into `false` (define-rejection-channel.ts).
   */
  readonly rejectionGlobal?: number;
}
export interface OrdinaryDescriptorResources {
  readonly mappedArguments?: boolean;
  readonly objectTypeIdx: TypeHandle;
  readonly propEntryTypeIdx: TypeHandle;
  readonly objFindIdx: FuncHandle;
  /** Only an issued String descriptor selection supplies this virtual-first provider. */
  readonly stringVirtualOwnIdx?: FuncHandle;
  readonly objInsertIdx: FuncHandle;
  readonly objGrowIdx: FuncHandle;
  readonly sameValueIdx: FuncHandle;
  readonly flags: OrdinaryDescriptorFlags;
  readonly errors: OrdinaryDescriptorErrors;
}
export interface OrdinaryAccessorNonExtensible {
  /** Only legacy carrier substitution uses its original own-key dispatcher. */
  readonly ownKeyIdx: FuncHandle | undefined;
  readonly errors: OrdinaryDescriptorErrors;
}

export function descriptorFlagBit(local: number, bit: number): NeutralInstr[] {
  return [
    { op: "local.get", index: local },
    { op: "i32.const", value: bit },
    { op: "i32.and" },
    { op: "i32.const", value: 0 },
    { op: "i32.ne" },
  ];
}
export function descriptorTypeError(d: OrdinaryDescriptorErrors, ordinal: number): NeutralInstr[] {
  const literal = d.messages[ordinal];
  if (!literal) throw new Error("ordinary descriptor: missing error literal " + ordinal);
  const park: NeutralInstr[] =
    d.rejectionGlobal === undefined
      ? []
      : [
          { op: "global.set", index: d.rejectionGlobal },
          { op: "global.get", index: d.rejectionGlobal },
        ];
  return [
    ...structuredClone(literal),
    { op: "call", funcIdx: d.constructorIdx },
    ...park,
    { op: "throw", tagIdx: d.tagIdx },
  ];
}
