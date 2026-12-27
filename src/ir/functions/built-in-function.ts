// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10131) CreateBuiltinFunction (§10.3.4) where the steps of a closure of the specification are written as IR. */
import { FUNCTION_CONSTRUCTOR_KIND } from "../../shared/contracts/function-constructor-kind.js";
import { NATIVE_FUNCTION_SOURCE_AROUND_NAME } from "../../shared/contracts/native-function-source.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrClosureSignature, type IrValueId } from "../nodes.js";
import { dynamicFunctionObject } from "./function-declaration-values.js";
import { initializeFunctionObject } from "./function-object-lowering.js";
import { liftFunction, type LiftedFunctionHost } from "./lifted-helper-function.js";

/** Where a built-in function is made. */
export interface BuiltInFunctionHost extends LiftedFunctionHost {
  readonly builder: IrFunctionBuilder;
}

/** A function named `name` of `length` parameters, whose `steps` get the arguments and the values it captures. */
export function emitBuiltInFunction(
  cx: BuiltInFunctionHost,
  { name, length }: { readonly name: string; readonly length: number },
  captured: readonly IrValueId[],
  steps: (b: IrFunctionBuilder, args: readonly IrValueId[], captured: readonly IrValueId[]) => IrValueId,
): IrValueId {
  const { builder } = cx;
  const parameters = Array.from({ length }, (_, index) => [`a${index}`, irDynamic()] as const);
  const signature: IrClosureSignature = { params: parameters.map(([, type]) => type), returnType: irDynamic() };
  const types = captured.map((value) => builder.typeOf(value));
  const fill = (b: IrFunctionBuilder, args: readonly IrValueId[], self?: IrValueId) => [
    steps(
      b,
      args,
      types.map((type, index) => b.emitClosureCap(self!, index, type)),
    ),
  ];
  const code = liftFunction(cx, `built_in_${name}`, parameters, [irDynamic()], fill, signature, types);
  const closure = builder.emitClosureNew(code, signature, types, captured);
  initializeFunctionObject(builder, closure, {
    name: () => builder.emitStringConst(name),
    length,
    constructorKind: FUNCTION_CONSTRUCTOR_KIND.none,
    source: NATIVE_FUNCTION_SOURCE_AROUND_NAME.join(name),
  });
  return dynamicFunctionObject(builder, closure, signature);
}
