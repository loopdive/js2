// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9664) `Object.defineProperty(this, …)` in a constructor (`analysis/object-flow/own-definitions.ts`), whose fields have
 * slots.
 */
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { objectStaticHelper } from "../program/dynamic-object-statics.js";
import { isOneOf, type SealedCallSource } from "./sealed-calls.js";
import type { SealedDefinitions } from "./sealed-facts.js";
import type { MemberSite } from "./sealed-members.js";
import type { SealedShapes } from "./sealed-shapes.js";

/** Stores the values in the slots, or calls the function of the language where the object is no struct. Gives the object. */
export function lowerDefinitions(
  known: SealedDefinitions | undefined,
  builder: IrFunctionBuilder,
  shapes: SealedShapes,
  member: (definition: ts.Node) => MemberSite | undefined,
  { value }: Pick<SealedCallSource, "value">,
): IrValueId | undefined {
  if (!known) return undefined;
  const { each, method, receivers, hasOtherReceivers } = known;
  const self = value(known.self);
  const store = (): IrValueId => {
    // Each value is there before the first define.
    const values = each.map((definition) => value(definition.value.initializer));
    each.forEach((definition, index) => member(definition.value)!.write(builder, self, values[index]!, false));
    return self;
  };
  if (!hasOtherReceivers) return store();
  const define = (): IrValueId => {
    const args = [self, ...known.args.map(value)];
    return builder.emitCall(irRuntimeFuncRef(objectStaticHelper(method)), args, irDynamic())!;
  };
  return builder.emitIfElseValue(isOneOf(builder, self, receivers, shapes), store, define, irDynamic());
}
