// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9495) What a pattern that declares names reads, and of which value. A part of an object pattern is the access
 * `value.key`. One of an array pattern is what an iteration gives, for the arrays of `proven-arrays.ts` `value[index]`.
 */
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import { join, type Known, orDefault, UNDEFINED } from "./known.js";
import { canNameSlot } from "./objects.js";

/** The key that `node`, the name of a property, spells; none for an index, a private name, a computed key or `__proto__`. */
export const spelledName = (node: ts.Node): string | undefined =>
  (api.isIdentifier(node) || api.isStringLiteralLike(node)) && canNameSlot(node.text) ? node.text : undefined;

/** The key of a part of an object pattern; a rest has none, and neither has a part of an array pattern. */
export const partKey = ({ parent, dotDotDotToken, propertyName, name }: ts.BindingElement): string | undefined =>
  dotDotDotToken || !api.isObjectBindingPattern(parent) ? undefined : spelledName(propertyName ?? name);

/** Whether the pattern does nothing but give names to properties or to what it iterates. */
export const onlyNamesParts = ({ elements }: ts.BindingPattern): boolean =>
  elements.every(
    (part: ts.ArrayBindingElement) =>
      api.isOmittedExpression(part) ||
      (!part.dotDotDotToken &&
        !part.initializer &&
        (api.isArrayBindingPattern(part.parent) || partKey(part) !== undefined) &&
        (api.isIdentifier(part.name) || onlyNamesParts(part.name))),
  );

/** Whether the pattern only gives names to elements of an array, so that no code runs between its reads. */
export const onlyNamesElements = (pattern: ts.BindingPattern): boolean =>
  api.isArrayBindingPattern(pattern) &&
  pattern.elements.some(api.isBindingElement) &&
  pattern.elements.every(
    (part) =>
      api.isOmittedExpression(part) || (!part.dotDotDotToken && !part.initializer && api.isIdentifier(part.name)),
  );

/** The value that the pattern takes apart, or undefined where no expression gives it, as in the head of a `for-await`. */
export function takenApart({ parent }: ts.BindingPattern, known: KnownTypes): Known | undefined {
  const { initializer } = parent;
  const given = (): Known => known.expression(initializer!);
  if (api.isVariableDeclaration(parent)) return initializer ? given() : turnOf(parent.parent.parent, known);
  const value = api.isParameter(parent) ? passedAs(parent, known) : partOf(parent, known);
  return value && initializer ? orDefault(value, given) : value;
}

/** What each turn of a `for-of` gives its head. */
const turnOf = (loop: ts.Node, known: KnownTypes): Known | undefined =>
  api.isForOfStatement(loop) && !loop.awaitModifier
    ? known.flow.iterate(known.expression(loop.expression), loop)
    : undefined;

/** What the calls give the parameter, before its default is taken. */
export function passedAs(parameter: ts.ParameterDeclaration, { flow }: KnownTypes): Known {
  const fn = parameter.parent;
  const index = fn.parameters.indexOf(parameter);
  return join(...flow.contexts.each(fn, () => flow.functions.activation(fn).parameters[index]!));
}

function partOf(part: ts.BindingElement, known: KnownTypes): Known | undefined {
  const key = partKey(part);
  const isElement = api.isArrayBindingPattern(part.parent) && !part.dotDotDotToken;
  const whole = isElement || key !== undefined ? takenApart(part.parent, known) : undefined;
  if (!whole) return undefined;
  return key === undefined ? join(known.flow.iterate(whole, part), UNDEFINED) : known.flow.read(whole, key, part);
}
