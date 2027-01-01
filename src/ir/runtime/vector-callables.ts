// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { IrFunction } from "../core/nodes.js";
import { ANY_INSTANCE, isAnyInstance, SEALED_HEADER } from "../core/sealed-header.js";
import { asVal, type IrType } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import {
  irTypedArrayNewSymbol,
  irVecElemSetSymbol,
  irVecNewFilledSymbol,
  irVecOperationSymbol,
  type IrVectorOperation,
} from "../core/vector-runtime.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { StructTypeDef } from "../../wasm/model/module-records.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import type { IrRuntimeCallableDeclaration } from "./callable-declarations.js";
import {
  RUNTIME_BACKENDS,
  type RuntimeFeature,
  type RuntimeProviderDefinition,
  VECTOR_HELPERS,
  type VectorCallable,
  type VectorHelper,
  type VectorHelperElement,
} from "./contracts/manifest.js";
import { collectCallableDemands, type IrNativeAsyncCallableDemand } from "./native-async-callables.js";

/** The element carriers the native backend lays a vector out with, in the order a plan names them. */
export const VECTOR_CALLABLE_ELEMENTS = Object.freeze([
  "f64",
  "externref",
  "i8",
  "i16",
  "i32",
  "f32",
  "instance",
] as const);
export type VectorCallableElement = (typeof VECTOR_CALLABLE_ELEMENTS)[number];

/** The carrier of the values of `type`, where a vector of the native backend can hold them. */
export function elementCarrier(type: IrType): VectorCallableElement | undefined {
  if (type.kind !== "val") return undefined;
  if (type.typeRef) return isAnyInstance(type) ? "instance" : undefined;
  return VECTOR_CALLABLE_ELEMENTS.find((element) => element === type.val.kind);
}

/** The carrier of the elements of `type`, where the native backend lays the vector out. */
export const vectorElementOf = ({
  layout,
  elementType,
}: Extract<IrType, { kind: "vec" }>): VectorCallableElement | undefined =>
  layout ? undefined : elementCarrier(elementType);

/** (#10837) The struct that an `instance` refers to. */
export const createInstanceHeaderType = (): StructTypeDef => ({
  kind: "struct",
  name: SEALED_HEADER.className,
  superTypeIdx: -1,
  fields: SEALED_HEADER.fields.map(({ name, type }) => ({ name, type: asVal(type)!, mutable: true })),
});

const typeOf = (element: VectorCallableElement): IrType =>
  element === "instance" ? ANY_INSTANCE : Object.freeze({ kind: "val", val: Object.freeze({ kind: element }) });
const vectorOf = (elementType: IrType): IrType => Object.freeze({ kind: "vec", elementType, nullable: true });
const I32 = typeOf("i32");

/** The declarations of one helper, one for each of the elements that it takes. */
function helpers<Helper extends VectorHelper>(
  helper: Helper,
  signatureOf: (type: IrType) => { readonly params: readonly IrType[]; readonly results?: readonly IrType[] },
  symbolOf: (type: IrType, element: VectorHelperElement<Helper>) => string,
) {
  const elements: readonly VectorHelperElement<Helper>[] = VECTOR_HELPERS[helper];
  const rows = elements.map((element): [string, IrRuntimeCallableDeclaration] => {
    const { params, results = [] } = signatureOf(typeOf(element));
    const callable = `${helper}.${element}`;
    return [
      callable,
      Object.freeze({
        feature: `js.vector.${callable as VectorCallable}` as const,
        ref: irIntrinsicFuncRef(symbolOf(typeOf(element), element)),
        params: Object.freeze(params),
        results: Object.freeze(results),
      }),
    ];
  });
  return Object.fromEntries(rows) as Record<`${Helper}.${VectorHelperElement<Helper>}`, IrRuntimeCallableDeclaration>;
}

/** A helper that works on the elements of a vector that is there. */
const rangeHelpers = <Helper extends IrVectorOperation>(helper: Helper, signatureOf: Parameters<typeof helpers>[1]) =>
  helpers(helper, signatureOf, (type) => irVecOperationSymbol(helper, type));

export const VECTOR_CALLABLE_DECLARATIONS = Object.freeze({
  // Grows the vector where it has no such index, and stores.
  ...helpers("elem-set", (type) => ({ params: [vectorOf(type), I32, type] }), irVecElemSetSymbol),
  // (#8666) Stores a number behind the last one if the vector has room, and answers whether it had.
  ...rangeHelpers("append", (type) => ({ params: [vectorOf(type), type], results: [I32] })),
  // (#8537) These two touch a range `[start, end)`.
  ...rangeHelpers("slice", (type) => ({ params: [vectorOf(type), I32, I32], results: [vectorOf(type)] })),
  ...rangeHelpers("fill", (type) => ({ params: [vectorOf(type), type, I32, I32] })),
  ...rangeHelpers("reverse", (type) => ({ params: [vectorOf(type)] })),
  // (#10959) Makes a vector with the element at every place.
  ...helpers("new-filled", (type) => ({ params: [type, I32], results: [vectorOf(type)] }), irVecNewFilledSymbol),
  // (#9091) Makes the zeros of a typed array.
  ...helpers(
    "new-typed",
    (type) => ({ params: [I32], results: [vectorOf(type)] }),
    (_, storage) => irTypedArrayNewSymbol(storage),
  ),
} satisfies Record<VectorCallable, IrRuntimeCallableDeclaration>);

/** Every helper, in the order a plan names them. */
export const VECTOR_CALLABLES = Object.freeze(Object.keys(VECTOR_CALLABLE_DECLARATIONS) as VectorCallable[]);

export const elementOfCallable = (callable: VectorCallable): VectorCallableElement =>
  VECTOR_CALLABLE_ELEMENTS.find((element) => callable.endsWith(`.${element}`))!;

const DECLARATIONS: readonly IrRuntimeCallableDeclaration[] = Object.values(VECTOR_CALLABLE_DECLARATIONS);

function declarationOfSymbol(ref: IrFuncRef, binding: "intrinsic" | "runtime") {
  if (ref.binding.kind !== binding) return undefined;
  const { symbol } = ref.binding;
  return DECLARATIONS.find(({ ref: { binding: known } }) => known.kind === "intrinsic" && known.symbol === symbol);
}

export function irVectorCallableDeclaration(ref: IrFuncRef): IrRuntimeCallableDeclaration | undefined {
  return declarationOfSymbol(ref, "intrinsic");
}

/** Symbolic resolver obligation only; physical vector/growth resources remain backend-owned. */
export const VECTOR_CALLABLE_RUNTIME_PROVIDERS: readonly RuntimeProviderDefinition[] = Object.freeze(
  VECTOR_CALLABLES.map((callable) =>
    Object.freeze({
      id: `native.js.vector.${callable}` as const,
      feature: VECTOR_CALLABLE_DECLARATIONS[callable].feature,
      dependencies: Object.freeze([]),
      hostCapabilities: Object.freeze([]),
      supportedTargets: Object.freeze(["standalone"] as const),
      supportedBackends: RUNTIME_BACKENDS,
      implementation: Object.freeze({
        kind: "runtime-callable",
        symbol: VECTOR_CALLABLE_DECLARATIONS[callable].ref.name,
      } as const),
    }),
  ),
);

export function vectorProviderMismatch(provider: RuntimeProviderDefinition): string | undefined {
  const canonical = VECTOR_CALLABLE_RUNTIME_PROVIDERS.find(
    ({ id, feature }) => provider.id === id || provider.feature === feature,
  );
  if (!canonical) return undefined;
  for (const field of ["id", "feature", "signature", "implementation"] as const)
    if (JSON.stringify(provider[field]) !== JSON.stringify(canonical[field]))
      return `vector callable provider ${field} mismatch`;
  for (const field of ["dependencies", "hostCapabilities", "supportedTargets", "supportedBackends"] as const)
    if (JSON.stringify([...provider[field]].sort()) !== JSON.stringify([...canonical[field]].sort()))
      return `vector callable provider ${field} mismatch`;
  return undefined;
}

/** Vector admission is independent of string storage and async frame intents. */
export function vectorCallablePolicyMismatch(
  feature: RuntimeFeature,
  policy: RuntimeManifestPolicy,
): string | undefined {
  if (!DECLARATIONS.some((declaration) => declaration.feature === feature)) return undefined;
  return policy.target === "standalone" ? undefined : `${feature} requires the standalone target`;
}

export class IrVectorCallableError extends Error {
  constructor(
    readonly unitId: IrUnitId,
    detail: string,
  ) {
    super(detail);
    this.name = "IrVectorCallableError";
  }
}

/** Same occurrence schema, separate population: never enlarge the six async bindings. */
export type IrVectorCallableDemand = IrNativeAsyncCallableDemand;

/** Complete owner population, including zero-call owners and every nested/state occurrence. */
export function collectVectorCallableDemands(functions: readonly IrFunction[]): readonly IrVectorCallableDemand[] {
  const errorOf = (owner: IrUnitId, detail: string) => new IrVectorCallableError(owner, detail);
  return collectCallableDemands(
    functions,
    "vector",
    (ref, owner) => {
      if (declarationOfSymbol(ref, "runtime"))
        throw errorOf(owner, "vector callable requires its exact intrinsic binding");
      return irVectorCallableDeclaration(ref);
    },
    errorOf,
  );
}

/** Recompute independently from the current complete semantic graph before provider selection. */
export function assertVectorCallableDemands(
  functions: readonly IrFunction[],
  demands: readonly IrVectorCallableDemand[],
): void {
  const actual = collectVectorCallableDemands(functions);
  if (actual.length !== demands.length) throw new Error("vector callable demand owner population differs");
  for (const [index, entry] of actual.entries())
    if (JSON.stringify(entry) !== JSON.stringify(demands[index]))
      throw new IrVectorCallableError(entry.unitId, "vector callable demand vector differs from semantic population");
}
