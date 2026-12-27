// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9117) Instances of sealed constructors as operands of `+`, which turns an object into text or a number first. For
 * an instance that is a direct call of the `toString` that its class keeps, where nothing comes before it: no
 * `Symbol.toPrimitive`, and no `valueOf` but the one of every object, which gives the object itself.
 */
import type { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type Known, objectsOf, only } from "../analysis/object-flow/known.js";
import { type AbstractObject, SYMBOL } from "../analysis/object-flow/objects.js";
import { isBesideFields, type SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { type CodeFacts, hasPlainBody } from "./sealed-callables.js";
import { isOneOf, runBody, type SealedBodies } from "./sealed-calls.js";
import { keepsInherited, valueWhenBorn } from "./sealed-constructors.js";
import type { SealedTarget } from "./sealed-invocations.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

const VALUE_OF = "Object.prototype.valueOf";
/** The conversion methods that do not look into the object they get. */
const BUILT_IN: ReadonlySet<unknown> = new Set([VALUE_OF, "Object.prototype.toString"]);

/** Whether neither the instance nor a prototype can have a `Symbol.toPrimitive`. */
const hasNoSymbol = (instance: AbstractObject): boolean =>
  [...instance.chain()].every((above) => above.namesBesideElements()?.includes(SYMBOL) === false);

/**
 * (#10199) Whether a conversion finds its methods from the prototype on (`program/sealed-method-holder.ts`): the
 * instance has none of its own, and no built-in one reads the properties of the instance.
 */
export function convertsByPrototype(instance: AbstractObject, { flow }: KnownTypes): boolean {
  const own = instance.names();
  const isInherited = (name: string): boolean => {
    const { types, open } = flow.read(only(instance), name, instance.origin.at as ts.Node);
    const isKnown = [...types].every(
      (type) => typeof type === "string" || !type.isBuiltIn || BUILT_IN.has(type.origin.at),
    );
    return isKnown && !open && !own?.includes(name) && !isBesideFields(instance, name);
  };
  return hasNoSymbol(instance) && ["toString", "valueOf"].every(isInherited);
}

/** Whether `+` on the instance runs one known function, which has a body for direct calls and gives a primitive. */
export function hasDirectText(
  instance: AbstractObject,
  known: KnownTypes,
  { functionOf }: Pick<SealedLayouts, "functionOf">,
  code: CodeFacts,
): boolean {
  const { flow } = known;
  const converter = flow.read(only(instance), "valueOf", instance.origin.at as ts.Node);
  const isPlain =
    !converter.open &&
    [...converter.types].every((type) => typeof type === "object" && type.origin.at === VALUE_OF) &&
    hasNoSymbol(instance);
  const text =
    isPlain && keepsInherited(instance, "toString") && functionOf(valueWhenBorn(instance, "toString", known));
  if (!text) return false;
  const { at, context } = text.origin;
  const result = (): Known => known.declared(at as ts.FunctionExpression);
  const { types, open } = flow.contexts.within(context, result);
  return !open && objectsOf({ types }).length === 0 && hasPlainBody(text, known, code);
}

/** What `+` adds for `value`: the text of an instance, and any other value as it is. */
export type SealedAddendLowering = (operand: ts.Expression, builder: IrFunctionBuilder, value: IrValueId) => IrValueId;

export function sealedAddendLowering(
  addends: ReadonlyMap<ts.Expression, readonly SealedTarget[]>,
  shapes: SealedShapes,
  bodies: SealedBodies,
): SealedAddendLowering {
  return (operand, builder, value) => {
    const targets = addends.get(operand) ?? [];
    const from = (index: number): IrValueId => {
      const target = targets[index];
      if (!target) return value;
      return builder.emitIfElseValue(
        isOneOf(builder, value, target.receivers, shapes),
        () => boxed(builder, runBody(builder, bodies.get(target.callable)!, value, [])),
        () => from(index + 1),
        irDynamic(),
      );
    };
    return from(0);
  };
}
