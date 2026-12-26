// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9117) Instances of sealed constructors as operands of `+` or (#9646) `<` and the like, which turn an object into text or a number first. For
 * an instance that is a direct call of the `toString` that its class keeps, where nothing comes before it: no
 * `Symbol.toPrimitive`, and no `valueOf` but the one of every object, which gives the object itself.
 */
import type { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type Known, objectsOf, only } from "../analysis/object-flow/known.js";
import { type AbstractObject, hasNoSymbols } from "../analysis/object-flow/objects.js";
import type { SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { hasPlainBody } from "./sealed-callables.js";
import { isOneOf, runBody, type SealedBodies } from "./sealed-calls.js";
import { keepsInherited, valueWhenBorn } from "./sealed-constructors.js";
import type { SealedTarget } from "./sealed-invocations.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

const VALUE_OF = "Object.prototype.valueOf";
const TO_STRING = "Object.prototype.toString";

/** The text of the instances of some constructors: what a function gives, or that of every object. */
export interface SealedAddend extends Pick<SealedTarget, "receivers"> {
  readonly callable: SealedTarget["callable"] | undefined;
}

/** Whether it is the `toString` of every object, which gives "[object Object]" for an instance without a tag. */
export const isObjectText = ({ types, open }: Known): boolean =>
  !open && types.size === 1 && [...types].every((type) => typeof type === "object" && type.origin.at === TO_STRING);

/**
 * Whether `+` on the instance runs the `toString` of every object, or one known function that has a body for direct
 * calls and gives a primitive.
 */
export function hasDirectText(
  instance: AbstractObject,
  known: KnownTypes,
  { functionOf }: Pick<SealedLayouts, "functionOf">,
  receivesObject: (fn: ts.Node) => boolean,
): boolean {
  const { flow } = known;
  const { types: numbers, open: other } = flow.read(only(instance), "valueOf", instance.origin.at as ts.Node);
  const isPlain =
    !other &&
    [...numbers].every((type) => typeof type === "object" && type.origin.at === VALUE_OF) &&
    hasNoSymbols(instance);
  if (!isPlain || !keepsInherited(instance, "toString")) return false;
  const converter = valueWhenBorn(instance, "toString", known);
  if (isObjectText(converter)) return true;
  const text = functionOf(converter);
  if (!text) return false;
  const { at, context } = text.origin;
  const result = (): Known => known.declared(at as ts.FunctionExpression);
  const { types, open } = flow.contexts.within(context, result);
  return !open && objectsOf({ types }).length === 0 && hasPlainBody(text, known, receivesObject);
}

/** What `+` adds for `value`: the text of an instance, and any other value as it is. */
export type SealedAddendLowering = (operand: ts.Expression, builder: IrFunctionBuilder, value: IrValueId) => IrValueId;

export function sealedAddendLowering(
  addends: ReadonlyMap<ts.Expression, readonly SealedAddend[]>,
  shapes: SealedShapes,
  bodies: SealedBodies,
): SealedAddendLowering {
  const textOf = (builder: IrFunctionBuilder, { callable }: SealedAddend, instance: IrValueId): IrValueId =>
    callable ? runBody(builder, bodies.get(callable)!, instance, []) : builder.emitStringConst("[object Object]");
  return (operand, builder, value) => {
    const targets = addends.get(operand) ?? [];
    const from = (index: number): IrValueId => {
      const target = targets[index];
      if (!target) return value;
      return builder.emitIfElseValue(
        isOneOf(builder, value, target.receivers, shapes),
        () => boxed(builder, textOf(builder, target, value)),
        () => from(index + 1),
        irDynamic(),
      );
    };
    return from(0);
  };
}
