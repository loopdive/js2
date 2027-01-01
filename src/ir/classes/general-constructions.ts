// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9698) `new F(…)` where F is one function of the program and its instances are general objects, as they have too many
 * different fields: F's code still runs directly, on an object with the prototype that came with F.
 */
import type { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type AbstractObject, oneObject } from "../analysis/object-flow/objects.js";
import { steadyObject } from "../analysis/object-flow/steady.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import type { Callables, SealedCallable } from "./sealed-callables.js";
import { runBody, type SealedBody } from "./sealed-calls.js";
import { hasGenericCall } from "./sealed-constructors.js";
import { kept } from "./sealed-members.js";

/** The code that the `new` runs, where it always makes `instance` with `maker`, never returns another object, and the prototype stays. */
export function generalConstruction(
  node: ts.NewExpression,
  instance: AbstractObject,
  maker: AbstractObject,
  known: KnownTypes,
  callables: Callables,
): SealedCallable | undefined {
  const hasOwnPrototype = oneObject(instance.prototypes) === known.flow.madeWith(maker, "prototype");
  if (!hasGenericCall(instance) || !hasOwnPrototype || !maker.origin.isOnlyOne()) return undefined;
  const callable = steadyObject(node.expression, known) === maker ? callables.of(maker) : undefined;
  return callable?.result ? undefined : callable;
}

/** What such a `new` needs of the program: the body for direct calls, and the global of the function's `prototype`. */
export interface GeneralConstructionSite {
  readonly body: SealedBody;
  readonly prototypeHome: IrGlobalRef;
}

/** (§10.2.2) The object, made once its arguments are `given`. `readPrototype` is the [[Get]] of the function's prototype. */
export function constructGeneral(
  builder: IrFunctionBuilder,
  { body, prototypeHome }: GeneralConstructionSite,
  given: readonly IrValueId[],
  readPrototype: () => IrValueId,
): IrValueId {
  const prototype = builder.emitCoerceToExternref(kept(builder, prototypeHome, readPrototype));
  const create = irIntrinsicFuncRef("js.object.create-with-prototype");
  const instance = builder.made(builder.emitCall(create, [prototype], irDynamic())!);
  runBody(builder, body, instance, given);
  return instance;
}
