// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { objectLiteralDataPropertyName } from "../../shared/property-key-fold.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import {
  KEY_FUNCTION_NAME_HELPER,
  LITERAL_PROTOTYPE_HELPER,
  PROPERTY_KEY_HELPER,
} from "../program/dynamic-realm-calls.js";

interface ElementKeyHost {
  readonly builder: IrFunctionBuilder;
  lowerDynamic(expression: ts.Expression): IrValueId;
}

/** Convert the key before evaluating the member. Reuse that exact string or symbol for NamedEvaluation. */
export function emitComputedElementKey(cx: ElementKeyHost, computed: ts.Expression, needsName: boolean) {
  const b = cx.builder;
  const key = b.emitCall(irRuntimeFuncRef(PROPERTY_KEY_HELPER), [cx.lowerDynamic(computed)], irDynamic())!;
  return {
    value: b.emitCoerceToExternref(key),
    functionName: needsName
      ? b.emitCall(irRuntimeFuncRef(KEY_FUNCTION_NAME_HELPER), [key], { kind: "string" })!
      : undefined,
  };
}

/**
 * The value of a non-computed `__proto__: value`, which sets the literal's prototype (§13.2.5.5). A shorthand, a method
 * and a computed key of that name define an ordinary property.
 */
export const literalPrototype = (property: ts.ObjectLiteralElementLike): ts.Expression | undefined =>
  ts.isPropertyAssignment(property) &&
  !ts.isComputedPropertyName(property.name) &&
  objectLiteralDataPropertyName(property.name) === "__proto__"
    ? property.initializer
    : undefined;

/** Whether `property` sets the prototype of the literal's `object`, which it then does. */
export function lowerLiteralPrototype(
  property: ts.ObjectLiteralElementLike,
  object: IrValueId,
  cx: ElementKeyHost,
): boolean {
  const value = literalPrototype(property);
  if (value === undefined) return false;
  cx.builder.emitCall(irRuntimeFuncRef(LITERAL_PROTOTYPE_HELPER), [object, cx.lowerDynamic(value)], irDynamic());
  return true;
}

/** The key a member defines. Off the Prepared lane a colon definition of `__proto__` has no plan, a computed one neither. */
export function ordinaryElementKey(
  property: Exclude<ts.ObjectLiteralElementLike, ts.SpreadAssignment>,
  cx: ElementKeyHost,
  prepared: boolean,
): { value: IrValueId; functionName?: IrValueId } {
  const name = property.name;
  const text = objectLiteralDataPropertyName(name);
  if (text === null && ts.isComputedPropertyName(name) && prepared) {
    const needsName = !ts.isPropertyAssignment(property) || isAnonymousFunctionDefinition(property.initializer);
    return emitComputedElementKey(cx, name.expression, needsName);
  }
  if (text === null || (text === "__proto__" && ts.isPropertyAssignment(property) && !prepared)) {
    demoteToLegacy("body-shape-rejected", "ordinary descriptor key/prototype requires an explicit evaluated plan");
  }
  return { value: cx.builder.emitCoerceToExternref(cx.builder.emitStringConst(text)) };
}
