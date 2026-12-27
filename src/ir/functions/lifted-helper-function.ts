// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The derived functions a pass makes for a lowering unit, private to it. (#7557, #7777) A helper function's body is
 * one call of a front-end helper symbol on its own parameters, with a declared result type: the dynamic-value
 * legalization writes the helper's algorithm there, so a program holds that algorithm once however many sites reach it.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "../callable-bindings.js";
import {
  allocateLiftedFunctionArtifact,
  recordLiftedUnitProvenance,
  type IrDerivedUnitProvenance,
} from "../identity.js";
import {
  irDynamic,
  type IrClosureSignature,
  type IrFuncRef,
  type IrFunction,
  type IrType,
  type IrValueId,
} from "../nodes.js";

const DYNAMIC = irDynamic();

/** The slice of a lowering context a derived function is lifted into. */
export interface LiftedFunctionHost {
  /** The function whose body is being lowered: the parent of one lifted out of it (`sourceFunctionOf` climbs there). */
  readonly builder: { readonly id: Pick<IrFunction, "unitId"> };
  readonly liftedCounter: { value: number };
  readonly lifted: IrFunction[];
  readonly liftedUnitProvenance: IrDerivedUnitProvenance[];
  readonly allocRegistry?: AllocSiteRegistry;
}

/**
 * Lift `name`: a function of the named `parameters` and of `resultTypes`, whose one block `fill` writes and whose
 * answer are the values `fill` returns. With `closure` it is that closure signature's function (it takes `__self`
 * first, (#8167) has `captureFieldTypes`, and (#9173) can be one whose every call is known); without, a plain function a unit calls directly.
 */
export function liftFunction(
  cx: LiftedFunctionHost,
  name: string,
  parameters: readonly (readonly [name: string, type: IrType])[],
  resultTypes: readonly IrType[],
  fill: (builder: IrFunctionBuilder, args: readonly IrValueId[], self?: IrValueId) => readonly IrValueId[],
  closure?: IrClosureSignature,
  captureFieldTypes: readonly IrType[] = [],
  isOnlyCalledDirectly = false,
): IrFuncRef {
  const lower = (builder: IrFunctionBuilder, args: readonly IrValueId[], self?: IrValueId) =>
    builder.terminate({ kind: "return", values: fill(builder, args, self) });
  return irUnitFuncRef(
    liftSourceBody(cx, name, parameters, resultTypes, lower, closure, captureFieldTypes, isOnlyCalledDirectly),
  );
}

/**
 * (#8123) Lift `name` as {@link liftFunction} does, but `lower` writes its block whole, its returns included: the
 * lowering of a source body. The lifted function is returned, for checks of its body.
 */
export function liftSourceBody(
  cx: LiftedFunctionHost,
  name: string,
  parameters: readonly (readonly [name: string, type: IrType])[],
  resultTypes: readonly IrType[],
  lower: (builder: IrFunctionBuilder, args: readonly IrValueId[], self?: IrValueId) => void,
  closure?: IrClosureSignature,
  captureFieldTypes: readonly IrType[] = [],
  isOnlyCalledDirectly = false,
): IrFunction {
  const owner = { ownerUnitId: cx.builder.id.unitId, liftedCounter: cx.liftedCounter };
  const identity = allocateLiftedFunctionArtifact(owner, () => name);
  recordLiftedUnitProvenance(identity, cx);
  const builder = new IrFunctionBuilder(identity, resultTypes, false, cx.allocRegistry);
  const self = closure && builder.addParam("__self", { kind: "closure", signature: closure });
  const args = parameters.map(([parameter, type]) => builder.addParam(parameter, type));
  builder.openBlock();
  lower(builder, args, self);
  const count = parameters.length;
  const lifted = builder.finish(
    closure && {
      signature: closure,
      captureFieldTypes: [...captureFieldTypes],
      parameters: { kind: "fixed", count, publicLength: closure.defaultParamStart ?? count },
      ...(isOnlyCalledDirectly && { isOnlyCalledDirectly }),
    },
  );
  cx.lifted.push(lifted);
  return lifted;
}

/**
 * Lift `name`: `(...parameters) -> helper(...parameters)`, dynamic operands but those of `parameterTypes`, and a dynamic
 * result by default; with `closure`, that closure's function; (#8781) with `realmOfParameter`, one that runs in the
 * realm of that parameter's built-in (a program that makes realms: `backend/wasmgc/program/realm-copies.ts`); (#10001)
 * with `isForRareCase`, one that is copied only to few calls.
 */
export function liftHelperFunction(
  cx: LiftedFunctionHost,
  name: string,
  helper: string,
  parameters: readonly string[],
  {
    closure,
    resultType = DYNAMIC,
    parameterTypes = new Map(),
    realmOfParameter,
    isForRareCase,
  }: {
    closure?: IrClosureSignature;
    resultType?: IrType;
    parameterTypes?: ReadonlyMap<string, IrType>;
    realmOfParameter?: number;
    isForRareCase?: true;
  } = {},
): IrFuncRef {
  const typed = parameters.map((parameter) => [parameter, parameterTypes.get(parameter) ?? DYNAMIC] as const);
  const fill = (builder: IrFunctionBuilder, args: readonly IrValueId[]) => [
    builder.emitCall(irRuntimeFuncRef(helper), args, resultType)!,
  ];
  const ref = liftFunction(cx, name, typed, [resultType], fill, closure);
  // The function lifted last; a closure's takes `__self` first.
  cx.lifted.push({
    ...cx.lifted.pop()!,
    ...(realmOfParameter !== undefined && { realmOfParameter: realmOfParameter + (closure ? 1 : 0) }),
    ...(isForRareCase && { isForRareCase }),
  });
  return ref;
}
