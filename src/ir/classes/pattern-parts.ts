// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9495) What an object pattern that declares names reads, and of which value. Each part is the access `value.key`. */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { join, type Known, orDefault } from "../analysis/object-flow/known.js";
import { canNameSlot } from "../analysis/object-flow/objects.js";

/** The key that `node`, the name of a property, spells; none for an index, a private name, a computed key or `__proto__`. */
export const spelledName = (node: ts.Node): string | undefined =>
  (api.isIdentifier(node) || api.isStringLiteralLike(node)) && canNameSlot(node.text) ? node.text : undefined;

/** The key of a part of an object pattern; a rest has none. */
export const partKey = ({ dotDotDotToken, propertyName, name }: ts.BindingElement): string | undefined =>
  dotDotDotToken ? undefined : spelledName(propertyName ?? name);

/** Whether the pattern does nothing but give names to properties. */
export const onlyNamesParts = (pattern: ts.BindingPattern): boolean =>
  api.isObjectBindingPattern(pattern) &&
  pattern.elements.every(
    (part) =>
      partKey(part) !== undefined && !part.initializer && (api.isIdentifier(part.name) || onlyNamesParts(part.name)),
  );

/** The value that the pattern takes apart, or undefined where no declaration gives it, as in the head of a `for-of`. */
export function takenApart({ parent }: ts.BindingPattern, known: KnownTypes): Known | undefined {
  const { initializer } = parent;
  const given = (): Known => known.expression(initializer!);
  if (api.isVariableDeclaration(parent)) return initializer && given();
  const value = api.isParameter(parent) ? passedAs(parent, known) : partOf(parent, known);
  return value && initializer ? orDefault(value, given) : value;
}

function passedAs(parameter: ts.ParameterDeclaration, { flow }: KnownTypes): Known {
  const fn = parameter.parent;
  const index = fn.parameters.indexOf(parameter);
  return join(...flow.contexts.each(fn, () => flow.functions.activation(fn).parameters[index]!));
}

function partOf(part: ts.BindingElement, known: KnownTypes): Known | undefined {
  const key = api.isObjectBindingPattern(part.parent) ? partKey(part) : undefined;
  const whole = key === undefined ? undefined : takenApart(part.parent, known);
  return whole && known.flow.read(whole, key!, part);
}
