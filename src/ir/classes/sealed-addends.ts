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
import type { SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { type CodeFacts, hasPlainBody, type SealedCallable } from "./sealed-callables.js";
import { isOneOf, runBody, type SealedBodies } from "./sealed-calls.js";
import { keepsInherited, valueWhenBorn } from "./sealed-constructors.js";
import type { SealedTarget } from "./sealed-invocations.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

const VALUE_OF = "Object.prototype.valueOf";
const TO_STRING = "Object.prototype.toString";
/** What that gives where no `Symbol.toStringTag` says otherwise. */
const PLAIN_TEXT = "[object Object]";

/** The function that `+` runs for some of the instances that reach an operand, or none for {@link PLAIN_TEXT}. */
export type SealedAddend = Pick<SealedTarget, "receivers"> & Partial<Pick<SealedTarget, "callable">>;

const isOnlyAt = ({ types, open }: Known, path: string): boolean =>
  !open && [...types].every((type) => typeof type === "object" && type.origin.at === path);

/** Whether the instance finds the `toString` of every object. */
export const hasPlainText = (instance: AbstractObject, { flow }: KnownTypes): boolean =>
  isOnlyAt(flow.read(only(instance), "toString", instance.origin.at as ts.Node), TO_STRING);

/** Whether the text of the instance for `+` is known, or the one function that gives it: with a body for direct calls. */
export function hasDirectText(
  instance: AbstractObject,
  known: KnownTypes,
  { functionOf }: Pick<SealedLayouts, "functionOf">,
  code: CodeFacts,
): boolean {
  const { flow } = known;
  const converter = flow.read(only(instance), "valueOf", instance.origin.at as ts.Node);
  const isPlain =
    isOnlyAt(converter, VALUE_OF) && [...instance.chain()].every((above) => above.names()?.includes(SYMBOL) === false);
  if (isPlain && hasPlainText(instance, known)) return true;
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
  addends: ReadonlyMap<ts.Expression, readonly SealedAddend[]>,
  shapes: SealedShapes,
  bodies: SealedBodies,
): SealedAddendLowering {
  const textOf = (callable: SealedCallable | undefined, builder: IrFunctionBuilder, value: IrValueId): IrValueId =>
    callable ? runBody(builder, bodies.get(callable)!, value, []) : builder.emitStringConst(PLAIN_TEXT);
  return (operand, builder, value) => {
    const targets = addends.get(operand) ?? [];
    const from = (index: number): IrValueId => {
      const target = targets[index];
      if (!target) return value;
      return builder.emitIfElseValue(
        isOneOf(builder, value, target.receivers, shapes),
        () => boxed(builder, textOf(target.callable, builder, value)),
        () => from(index + 1),
        irDynamic(),
      );
    };
    return from(0);
  };
}
