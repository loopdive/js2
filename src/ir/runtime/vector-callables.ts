// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { IrFunction } from "../core/nodes.js";
import { ANY_INSTANCE, isAnyInstance, SEALED_HEADER } from "../core/sealed-header.js";
import { asVal, type IrType } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import {
  irTypedArrayNewSymbol,
  irVecElemSetSymbol,
  irVecOperationSymbol,
  type IrVectorOperation,
} from "../core/vector-runtime.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { StructTypeDef } from "../../wasm/model/module-records.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import type { IrRuntimeCallableDeclaration } from "./callable-declarations.js";
import { RUNTIME_BACKENDS, type RuntimeFeature, type RuntimeProviderDefinition } from "./contracts/manifest.js";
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

/** The vector helpers by operation and element carrier, not a general vector or allocation catalog. */
export type VectorCallable =
  | "elem-set.f64"
  | `${"elem-set" | "fill" | "slice"}.${"externref" | "i32" | "instance"}`
  | `${IrVectorOperation}.f64`
  | `new-typed.${TypedArrayStorage}`;

/** (#9091) How the elements of a typed array lie in a vector. */
export type TypedArrayStorage = Exclude<VectorCallableElement, "externref" | "instance">;

const I32: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32" }) });
const F64: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "f64" }) });
const EXTERNREF: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "externref" }) });
const ELEMENT_TYPES = { f64: F64, i32: I32, externref: EXTERNREF, instance: ANY_INSTANCE } as const;
type HelperElement = keyof typeof ELEMENT_TYPES;

const vectorOf = (elementType: IrType): IrType => Object.freeze({ kind: "vec", elementType, nullable: true });

function declaration(
  callable: VectorCallable,
  symbol: string,
  params: readonly IrType[],
  results: readonly IrType[] = [],
): IrRuntimeCallableDeclaration {
  return Object.freeze({
    feature: `js.vector.${callable}` as const,
    ref: irIntrinsicFuncRef(symbol),
    params: Object.freeze(params),
    results: Object.freeze(results),
  });
}

/** (#9091) The zeros of a typed array with the length. */
const newTyped = (storage: TypedArrayStorage): IrRuntimeCallableDeclaration =>
  declaration(
    `new-typed.${storage}`,
    irTypedArrayNewSymbol(storage),
    [I32],
    [vectorOf(Object.freeze({ kind: "val", val: Object.freeze({ kind: storage }) }))],
  );

/** Grows the vector where it has no such index, and stores. */
function elementSet(element: HelperElement): IrRuntimeCallableDeclaration {
  const type = ELEMENT_TYPES[element];
  return declaration(`elem-set.${element}`, irVecElemSetSymbol(type), [vectorOf(type), I32, type]);
}

/** (#8537) The methods that touch a range `[start, end)`. */
function slice(element: HelperElement): IrRuntimeCallableDeclaration {
  const type = ELEMENT_TYPES[element];
  const symbol = irVecOperationSymbol("slice", type);
  return declaration(`slice.${element}`, symbol, [vectorOf(type), I32, I32], [vectorOf(type)]);
}
function fill(element: HelperElement): IrRuntimeCallableDeclaration {
  const type = ELEMENT_TYPES[element];
  return declaration(`fill.${element}`, irVecOperationSymbol("fill", type), [vectorOf(type), type, I32, I32]);
}

/** (#8666) `append` stores a number behind the last one if the vector has room, and answers whether it had. */
export const VECTOR_CALLABLE_DECLARATIONS = Object.freeze({
  "elem-set.f64": elementSet("f64"),
  "elem-set.externref": elementSet("externref"),
  "elem-set.i32": elementSet("i32"),
  "append.f64": declaration("append.f64", irVecOperationSymbol("append", F64), [vectorOf(F64), F64], [I32]),
  "slice.f64": slice("f64"),
  "slice.externref": slice("externref"),
  "slice.i32": slice("i32"),
  "fill.i32": fill("i32"),
  "fill.f64": fill("f64"),
  "reverse.f64": declaration("reverse.f64", irVecOperationSymbol("reverse", F64), [vectorOf(F64)]),
  "fill.externref": fill("externref"),
  "new-typed.i8": newTyped("i8"),
  "new-typed.i16": newTyped("i16"),
  "new-typed.i32": newTyped("i32"),
  "new-typed.f32": newTyped("f32"),
  "new-typed.f64": newTyped("f64"),
  "elem-set.instance": elementSet("instance"),
  "slice.instance": slice("instance"),
  "fill.instance": fill("instance"),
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
