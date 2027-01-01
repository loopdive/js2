// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { isAnyInstance, SEALED_HEADER } from "../../../ir/core/sealed-header.js";
import { asVal, type IrType } from "../../../ir/core/types.js";
import type { NativeVectorHelperPlan, NativeVectorResourcePlan } from "../../../ir/program/native-vector-resources.js";
import {
  VECTOR_CALLABLE_DECLARATIONS,
  elementOfCallable,
  VECTOR_CALLABLE_ELEMENTS,
  vectorElementOf,
  type VectorCallable,
  type VectorCallableElement,
} from "../../../ir/runtime/vector-callables.js";
import { irCallableBindingKey } from "../../../ir/core/callable-bindings.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import { HOLE_F64_BITS, NO_WORD } from "../../../shared/contracts/f64-value-markers.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralFunction } from "../../../wasm/model/neutral-instructions.js";
import {
  type PhysicalModuleReservations,
  type PhysicalFunctionSignature,
  type TypeReservation,
  type FunctionReservation,
  type TagReservation,
  type TagImportReservation,
} from "../../../wasm/physical/module-reservations.js";
import {
  buildVectorGrowStoreBody,
  createVectorBaseType,
  createVectorBackingArrayType,
  createVectorCarrierType,
} from "../../../runtime/wasmgc/values/vector-grow-store.js";
import {
  type VectorTypeIndices,
  vectorAppendBody,
  vectorFillBody,
  vectorReverseBody,
  typedVectorBody,
  vectorSliceBody,
} from "../../../runtime/wasmgc/values/vector-ranges.js";

export interface NativeVectorLayout {
  readonly vecStructTypeIdx: number;
  readonly arrayTypeIdx: number;
  readonly elementValType: ValType;
  // Deliberately no valueType: each logical use owns its nullability.
}
export interface NativeVectorReservedLayout {
  readonly element: VectorCallableElement;
  readonly array: TypeReservation;
  readonly carrier: TypeReservation;
  readonly layout: NativeVectorLayout;
}
export interface NativeVectorTypeReservations {
  readonly base?: TypeReservation;
  /** (#10837) The header that all sealed instances share, where a vector holds them. */
  readonly header?: TypeReservation;
  readonly layouts: readonly NativeVectorReservedLayout[];
}
export interface NativeVectorHelperReservation {
  readonly plan: NativeVectorHelperPlan;
  readonly function: FunctionReservation;
}

// Provenance/completion checks only; physical allocation and resource identity remain
// exclusively owned by the caller's PhysicalModuleReservations transaction.
const typeOwners = new WeakMap<
  NativeVectorTypeReservations,
  { transaction: PhysicalModuleReservations; plan: NativeVectorResourcePlan; snapshot: NativeVectorResourcePlan }
>();
const helperOwners = new WeakMap<
  NativeVectorHelperReservation,
  {
    transaction: PhysicalModuleReservations;
    types: NativeVectorTypeReservations;
    tag: TagReservation | TagImportReservation;
    signature: PhysicalFunctionSignature;
    tagTypeIndex: number;
  }
>();

function fail(detail: string): never {
  throw new Error(`native vector resources: ${detail}`);
}
function equal(actual: unknown, expected: unknown, detail: string): void {
  if (preparedIrDataMismatch(actual, expected) !== undefined) fail(detail);
}
const layoutOf = ({ layouts }: NativeVectorTypeReservations, element: VectorCallableElement) =>
  layouts.find((row) => row.element === element)?.layout;

const createSealedHeaderType = (): StructTypeDef => ({
  kind: "struct",
  name: SEALED_HEADER.className,
  superTypeIdx: -1,
  fields: SEALED_HEADER.fields.map(({ name, type }) => ({ name, type: asVal(type)!, mutable: true })),
});

/** What the backing array holds. The header is there where a vector holds instances. */
const elementType = (element: VectorCallableElement, header: TypeReservation | undefined): ValType =>
  element === "instance" ? { kind: "ref_null", typeIdx: header!.typeIndex } : { kind: element };

function validateTypes(types: NativeVectorTypeReservations, transaction?: PhysicalModuleReservations): void {
  const owner = typeOwners.get(types);
  if (!owner || (transaction && owner.transaction !== transaction)) fail("foreign vector type reservations");
  if (types.layouts.length === 0) {
    if (types.base) fail("unexpected vector base");
    return;
  }
  if (!types.base) fail("missing shared vector base");
  equal(types.base.object, createVectorBaseType(), "vector base descriptor mismatch");
  for (const row of types.layouts) {
    equal(
      row.array.object,
      createVectorBackingArrayType(`__arr_${row.element}`, elementType(row.element, types.header)),
      "vector backing array descriptor mismatch",
    );
    equal(
      row.carrier.object,
      createVectorCarrierType({
        name: `__vec_${row.element}`,
        baseTypeIndex: types.base.typeIndex,
        arrayTypeIndex: row.array.typeIndex,
      }),
      "vector carrier descriptor mismatch",
    );
    equal(
      row.layout,
      {
        vecStructTypeIdx: row.carrier.typeIndex,
        arrayTypeIdx: row.array.typeIndex,
        elementValType: elementType(row.element, types.header),
      },
      "vector lookup descriptor mismatch",
    );
  }
}

/** Reserve on the caller's empty-origin transaction; never adopt legacy caches. */
export function reserveNativeVectorTypes(
  transaction: PhysicalModuleReservations,
  plan: NativeVectorResourcePlan,
): NativeVectorTypeReservations {
  equal(
    plan.layouts,
    VECTOR_CALLABLE_ELEMENTS.filter((element) => plan.layouts.includes(element)),
    "noncanonical vector layout order/population",
  );
  const key = (role: string): string => `physical:vector:${role}`;
  const base = plan.layouts.length ? transaction.reserveType(key("base"), createVectorBaseType()) : undefined;
  // The instances are the program's: a library that is under it has no vector of them.
  const header = plan.layouts.includes("instance")
    ? transaction.reserveType(key("header"), createSealedHeaderType(), "program")
    : undefined;
  const layouts = plan.layouts.map((element): NativeVectorReservedLayout => {
    const owner = element === "instance" ? "program" : "runtime";
    const array = transaction.reserveType(
      key(`array:${element}`),
      createVectorBackingArrayType(`__arr_${element}`, elementType(element, header)),
      owner,
    );
    const carrier = transaction.reserveType(
      key(`carrier:${element}`),
      createVectorCarrierType({
        name: `__vec_${element}`,
        baseTypeIndex: base!.typeIndex,
        arrayTypeIndex: array.typeIndex,
      }),
      owner,
    );
    return Object.freeze({
      element,
      array,
      carrier,
      layout: Object.freeze({
        vecStructTypeIdx: carrier.typeIndex,
        arrayTypeIdx: array.typeIndex,
        elementValType: Object.freeze(elementType(element, header)),
      }),
    });
  });
  const result = Object.freeze({ ...(base && { base }), ...(header && { header }), layouts: Object.freeze(layouts) });
  typeOwners.set(result, { transaction, plan, snapshot: structuredClone(plan) });
  return result;
}

/** Read-only producer/ledger check before another owner uses these physical carriers. */
export function requireNativeVectorTypeReservations(
  transaction: PhysicalModuleReservations,
  types: NativeVectorTypeReservations,
  expectedPlan: NativeVectorResourcePlan,
): NativeVectorTypeReservations {
  const owner = typeOwners.get(types);
  if (!owner || owner.plan !== expectedPlan) fail("foreign or substituted vector plan");
  validateTypes(types, transaction);
  equal(owner.plan, owner.snapshot, "stale vector resource plan");
  for (const token of typeTokens(types)) {
    if (transaction.state === "reserving") transaction.assertTypeReservation(token);
    else if (transaction.physicalIndex(token) !== token.typeIndex) fail("changed vector type coordinate");
  }
  return types;
}

export function resolveNativeVectorForElement(
  types: NativeVectorTypeReservations,
  element: ValType,
): NativeVectorLayout | undefined {
  validateTypes(types);
  return types.layouts.find((row) => preparedIrDataMismatch(row.layout.elementValType, element) === undefined)?.layout;
}
export function resolveNativeVector(
  types: NativeVectorTypeReservations,
  value: ValType,
): NativeVectorLayout | undefined {
  validateTypes(types);
  return value.kind === "ref" || value.kind === "ref_null"
    ? types.layouts.find((row) => row.carrier.typeIndex === value.typeIdx)?.layout
    : undefined;
}
export function nativeVectorPhysicalType(types: NativeVectorTypeReservations, type: IrType): ValType | undefined {
  validateTypes(types);
  if (type.kind === "val" && !type.typeRef) return type.val;
  if (isAnyInstance(type)) return types.header && elementType("instance", types.header);
  if (type.kind !== "vec") return undefined;
  const element = vectorElementOf(type);
  const layout = element && layoutOf(types, element);
  return layout ? { kind: type.nullable ? "ref_null" : "ref", typeIdx: layout.vecStructTypeIdx } : undefined;
}
export function nativeVectorPhysicalSignature(
  types: NativeVectorTypeReservations,
  signature: { readonly params: readonly IrType[]; readonly results: readonly IrType[] },
): PhysicalFunctionSignature | undefined {
  const params = signature.params.map((type) => nativeVectorPhysicalType(types, type));
  const results = signature.results.map((type) => nativeVectorPhysicalType(types, type));
  return params.every((type): type is ValType => type !== undefined) &&
    results.every((type): type is ValType => type !== undefined)
    ? { params, results }
    : undefined;
}

function typeTokens({ base, header, layouts }: NativeVectorTypeReservations): readonly TypeReservation[] {
  return [...(base ? [base] : []), ...(header ? [header] : []), ...layouts.flatMap((row) => [row.array, row.carrier])];
}

/** The completed slots of the vector types, their shared base included. */
export function nativeVectorTypeIndices(
  transaction: PhysicalModuleReservations,
  types: NativeVectorTypeReservations,
): readonly number[] {
  return Object.freeze(typeTokens(types).map((token) => transaction.physicalIndex(token)));
}

/** Call after imports and original unit functions, before startup support/freeze. */
export function reserveNativeVectorHelpers(
  transaction: PhysicalModuleReservations,
  plan: NativeVectorResourcePlan,
  types: NativeVectorTypeReservations,
  tag: TagReservation | TagImportReservation | undefined,
): readonly NativeVectorHelperReservation[] {
  validateTypes(types, transaction);
  equal(typeOwners.get(types)!.plan, plan, "vector plan changed between reservations");
  if (plan.helpers.length === 0) return [];
  if (!plan.exceptionRequired || !tag) fail("vector helper requires the reserved exception tag");
  return plan.helpers.map((helper) => reserveNativeVectorHelper(transaction, helper, types, tag));
}

function reserveNativeVectorHelper(
  transaction: PhysicalModuleReservations,
  plan: NativeVectorHelperPlan,
  types: NativeVectorTypeReservations,
  tag: TagReservation | TagImportReservation,
): NativeVectorHelperReservation {
  const declaration = VECTOR_CALLABLE_DECLARATIONS[plan.callable];
  if (plan.referenceKey !== irCallableBindingKey(declaration.ref.binding) || plan.name !== declaration.ref.name)
    fail("noncanonical vector helper binding");
  const signature = nativeVectorPhysicalSignature(types, declaration);
  if (!signature) fail("vector helper signature lacks its exact carrier");
  const tagTypeIndex = transaction.internFunctionType([{ kind: "externref" }], []);
  if (tag.kind === "tag")
    equal(tag.object, { name: "__exn", typeIdx: tagTypeIndex }, "exception tag descriptor mismatch");
  else
    equal(
      tag.object,
      { module: "env", name: "__exn", desc: { kind: "tag", typeIdx: tagTypeIndex } },
      "shared exception tag descriptor mismatch",
    );
  const fn = transaction.reserveFunction(plan.referenceKey, plan.name, signature, "program");
  const result = Object.freeze({ plan, function: fn });
  helperOwners.set(result, { transaction, types, tag, signature, tagTypeIndex });
  return result;
}

/** Fill exactly the reserved helper after the caller freezes; never freeze or seal here. */
export function fillNativeVectorHelper(
  transaction: PhysicalModuleReservations,
  helper: NativeVectorHelperReservation,
): void {
  const owner = helperOwners.get(helper);
  if (!owner || owner.transaction !== transaction) fail("foreign vector helper reservation");
  validateTypes(owner.types, transaction);
  for (const token of typeTokens(owner.types))
    if (transaction.physicalIndex(token) !== token.typeIndex) fail("vector type coordinate mismatch");
  transaction.physicalIndex(helper.function);
  const tagIndex = transaction.physicalIndex(owner.tag);
  const { callable } = helper.plan;
  const element = elementOfCallable(callable);
  const layout = layoutOf(owner.types, element);
  if (!layout) fail(`missing ${element} vector carrier`);
  const types = { carrierTypeIndex: layout.vecStructTypeIdx, arrayTypeIndex: layout.arrayTypeIdx };
  transaction.fillFunction(helper.function, helperBody(callable, types, tagIndex));
}

function helperBody(callable: VectorCallable, types: VectorTypeIndices, exceptionTagIndex: number): NeutralFunction {
  switch (callable) {
    case "elem-set.f64":
      return buildVectorGrowStoreBody({
        ...types,
        exceptionTagIndex,
        gapFill: { kind: "f64-hole", bits: HOLE_F64_BITS },
      });
    case "elem-set.externref":
    case "elem-set.instance":
      return buildVectorGrowStoreBody({ ...types, exceptionTagIndex, gapFill: { kind: "default" } });
    case "elem-set.i32":
      return buildVectorGrowStoreBody({ ...types, exceptionTagIndex, gapFill: { kind: "word", value: NO_WORD } });
    case "append.f64":
      return vectorAppendBody(types);
    case "slice.f64":
    case "slice.i32":
    case "slice.externref":
    case "slice.instance":
      return vectorSliceBody(types);
    case "fill.f64":
    case "fill.i32":
    case "fill.externref":
    case "fill.instance":
      return vectorFillBody(types);
    case "new-typed.i8":
    case "new-typed.i16":
    case "new-typed.i32":
    case "new-typed.f32":
    case "new-typed.f64":
      return typedVectorBody(types);
    case "reverse.f64":
      return vectorReverseBody(types, { kind: "f64" });
  }
}
