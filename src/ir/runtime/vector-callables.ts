// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irCallableBindingKey, irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { forEachInstrDeep, type IrFunction, type IrValueId, type IrInstr } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import {
  irTypedArrayNewSymbol,
  irVecElemSetSymbol,
  irVecOperationSymbol,
  type IrVectorOperation,
} from "../core/vector-runtime.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import type { IrRuntimeCallableDeclaration } from "./callable-declarations.js";
import { RUNTIME_BACKENDS, type RuntimeFeature, type RuntimeProviderDefinition } from "./contracts/manifest.js";
import {
  nativeAsyncCallMismatch,
  nativeAsyncCallableValueTypes,
  type IrNativeAsyncCallableDemand,
} from "./native-async-callables.js";

/** The element carriers the native backend lays a vector out with, in the order a plan names them. */
export const VECTOR_CALLABLE_ELEMENTS = Object.freeze(["f64", "externref", "i8", "i16", "i32", "f32"] as const);
export type VectorCallableElement = (typeof VECTOR_CALLABLE_ELEMENTS)[number];
export const isVectorCallableElement = (kind: string): kind is VectorCallableElement =>
  (VECTOR_CALLABLE_ELEMENTS as readonly string[]).includes(kind);

/** The vector helpers by operation and element carrier, not a general vector or allocation catalog. */
export type VectorCallable =
  | "elem-set.f64"
  | "elem-set.externref"
  | "fill.externref"
  | `${IrVectorOperation}.f64`
  | `new-typed.${TypedArrayStorage}`;

/** (#9091) How the elements of a typed array lie in a vector. */
export type TypedArrayStorage = Exclude<VectorCallableElement, "externref">;

const I32: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32" }) });
const F64: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "f64" }) });
const EXTERNREF: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "externref" }) });

const vectorOf = (elementType: IrType): IrType => Object.freeze({ kind: "vec", elementType, nullable: true });

/** (#9091) The zeros of a typed array with the length. */
const newTyped = (storage: TypedArrayStorage): IrRuntimeCallableDeclaration =>
  declaration(
    `new-typed.${storage}`,
    irTypedArrayNewSymbol(storage),
    [I32],
    [vectorOf(Object.freeze({ kind: "val", val: Object.freeze({ kind: storage }) }))],
  );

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

/**
 * Grow and store of each element carrier. (#8666) `append` stores a number behind the last one if the vector has room,
 * and answers whether it had. (#8537) The methods that touch a range `[start, end)` of numbers.
 */
export const VECTOR_CALLABLE_DECLARATIONS = Object.freeze({
  "elem-set.f64": declaration("elem-set.f64", irVecElemSetSymbol(F64), [vectorOf(F64), I32, F64]),
  "elem-set.externref": declaration("elem-set.externref", irVecElemSetSymbol(EXTERNREF), [
    vectorOf(EXTERNREF),
    I32,
    EXTERNREF,
  ]),
  "append.f64": declaration("append.f64", irVecOperationSymbol("append", F64), [vectorOf(F64), F64], [I32]),
  "slice.f64": declaration("slice.f64", irVecOperationSymbol("slice", F64), [vectorOf(F64), I32, I32], [vectorOf(F64)]),
  "fill.f64": declaration("fill.f64", irVecOperationSymbol("fill", F64), [vectorOf(F64), F64, I32, I32]),
  "reverse.f64": declaration("reverse.f64", irVecOperationSymbol("reverse", F64), [vectorOf(F64)]),
  "fill.externref": declaration("fill.externref", irVecOperationSymbol("fill", EXTERNREF), [
    vectorOf(EXTERNREF),
    EXTERNREF,
    I32,
    I32,
  ]),
  "new-typed.i8": newTyped("i8"),
  "new-typed.i16": newTyped("i16"),
  "new-typed.i32": newTyped("i32"),
  "new-typed.f32": newTyped("f32"),
  "new-typed.f64": newTyped("f64"),
} satisfies Record<VectorCallable, IrRuntimeCallableDeclaration>);

/** Every helper, in the order a plan names them. */
export const VECTOR_CALLABLES = Object.freeze(Object.keys(VECTOR_CALLABLE_DECLARATIONS) as VectorCallable[]);

export const VECTOR_CALLABLE_ELEMENT: Readonly<Record<VectorCallable, VectorCallableElement>> = Object.freeze({
  "elem-set.f64": "f64",
  "elem-set.externref": "externref",
  "append.f64": "f64",
  "slice.f64": "f64",
  "fill.f64": "f64",
  "reverse.f64": "f64",
  "fill.externref": "externref",
  "new-typed.i8": "i8",
  "new-typed.i16": "i16",
  "new-typed.i32": "i32",
  "new-typed.f32": "f32",
  "new-typed.f64": "f64",
});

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

function buffers(fn: IrFunction): readonly { readonly region: string; readonly body: readonly IrInstr[] }[] {
  return [
    ...fn.blocks.map((block, index) => ({ region: `block:${index}`, body: block.instrs })),
    ...(fn.asyncPlan?.states.map((state) => ({ region: `state:${state.id}`, body: state.body })) ?? []),
  ];
}

/** Complete owner population, including zero-call owners and every nested/state occurrence. */
export function collectVectorCallableDemands(functions: readonly IrFunction[]): readonly IrVectorCallableDemand[] {
  const owners = new Set<IrUnitId>();
  return Object.freeze(
    functions.map((fn) => {
      if (owners.has(fn.unitId)) throw new IrVectorCallableError(fn.unitId, "duplicate vector callable demand owner");
      owners.add(fn.unitId);
      const uses: IrVectorCallableDemand["uses"][number][] = [];
      let types: ReadonlyMap<IrValueId, IrType> | undefined;
      for (const { region, body } of buffers(fn)) {
        let ordinal = 0;
        for (const root of body)
          forEachInstrDeep(root, (instr) => {
            const position = ordinal++;
            const ref =
              instr.kind === "call" ? instr.target : instr.kind === "closure.new" ? instr.liftedFunc : undefined;
            if (!ref) return;
            if (declarationOfSymbol(ref, "runtime"))
              throw new IrVectorCallableError(fn.unitId, "vector callable requires its exact intrinsic binding");
            const contract = irVectorCallableDeclaration(ref);
            if (!contract) return;
            if (instr.kind !== "call")
              throw new IrVectorCallableError(fn.unitId, "vector builtin is not a lifted closure body");
            const mismatch = nativeAsyncCallMismatch(instr, contract, (types ??= nativeAsyncCallableValueTypes(fn)));
            if (mismatch)
              throw new IrVectorCallableError(fn.unitId, `${irCallableBindingKey(ref.binding)}: ${mismatch}`);
            uses.push(
              Object.freeze({
                region,
                ordinal: position,
                bindingKey: irCallableBindingKey(ref.binding),
                feature: contract.feature,
              }),
            );
          });
      }
      return Object.freeze({ unitId: fn.unitId, uses: Object.freeze(uses) });
    }),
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
