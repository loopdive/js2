// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { objectLiteralDataPropertyName, setsLiteralPrototype } from "../../shared/property-key-fold.js";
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
 * (#8462) Evaluate a literal's `__proto__: value` and set the [[Prototype]] of `object`, the literal's
 * (`dynamic-literal-prototype.ts`). `false` for any other element, which defines a property.
 */
export function setLiteralPrototype(
  property: ts.ObjectLiteralElementLike,
  object: IrValueId,
  cx: ElementKeyHost,
): boolean {
  if (!setsLiteralPrototype(property)) return false;
  const value = cx.lowerDynamic(property.initializer);
  cx.builder.emitCall(irRuntimeFuncRef(LITERAL_PROTOTYPE_HELPER), [value, object], irDynamic());
  return true;
}

/**
 * The key of a literal's property. A non-computed `__proto__: value` is no property (#8462): the Prepared lane has
 * lowered it before it asks ({@link setLiteralPrototype}), the ordinary pipeline refuses it here.
 */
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
