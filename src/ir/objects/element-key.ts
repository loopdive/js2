// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { objectLiteralDataPropertyName } from "../../shared/property-key-fold.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import {
  KEY_FUNCTION_NAME_HELPER,
  HOME_PROTOTYPE_HELPER,
  LITERAL_PROTOTYPE_HELPER,
  PROPERTY_KEY_HELPER,
} from "../program/dynamic-realm-calls.js";

interface ElementKeyHost {
  readonly builder: IrFunctionBuilder;
  lowerDynamic(expression: ts.Expression): IrValueId;
}

/** The computed key's value, converted once (§13.2.5.4 ComputedPropertyName: ToPropertyKey). */
export const emitPropertyKey = (cx: ElementKeyHost, computed: ts.Expression): IrValueId =>
  cx.builder.emitCall(irRuntimeFuncRef(PROPERTY_KEY_HELPER), [cx.lowerDynamic(computed)], irDynamic())!;

/** The part of a function's name the property key `key` gives it (§10.2.9 SetFunctionName). */
export const elementKeyFunctionName = (b: IrFunctionBuilder, key: IrValueId): IrValueId =>
  b.emitCall(irRuntimeFuncRef(KEY_FUNCTION_NAME_HELPER), [key], { kind: "string" })!;

/** Convert the key before evaluating the member. Reuse that exact string or symbol for NamedEvaluation. */
export function emitComputedElementKey(cx: ElementKeyHost, computed: ts.Expression, needsName: boolean) {
  const key = emitPropertyKey(cx, computed);
  return {
    value: cx.builder.emitCoerceToExternref(key),
    functionName: needsName ? elementKeyFunctionName(cx.builder, key) : undefined,
  };
}

/**
 * (#8462) Evaluate a literal's `__proto__: value`, the [[Prototype]] of `object`, the literal's so far. The answer is the
 * literal's value (`dynamic-literal-prototype.ts`): (#9741) one that holds `object` where the prototype is a function or
 * a proxy. No method may have `object` as its home object then (`isHome`): it has no prototype itself.
 */
export function setLiteralPrototype(
  property: ts.PropertyAssignment,
  object: IrValueId,
  isHome: boolean,
  cx: ElementKeyHost,
): IrValueId {
  const value = cx.lowerDynamic(property.initializer);
  const helper = isHome ? HOME_PROTOTYPE_HELPER : LITERAL_PROTOTYPE_HELPER;
  return cx.builder.emitCall(irRuntimeFuncRef(helper), [value, object], irVal({ kind: "externref" }))!;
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
