// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9495) What an object pattern that declares names reads, and of which value. Each part is the access `value.key`. */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { join, type Known } from "../analysis/object-flow/known.js";
import { canNameSlot } from "../analysis/object-flow/objects.js";

/** The key that a part of an object pattern spells; none for a rest, an index, a computed key or `__proto__`. */
export function partKey({ dotDotDotToken, propertyName, name }: ts.BindingElement): string | undefined {
  const key = propertyName ?? name;
  const isSpelled = !dotDotDotToken && (api.isIdentifier(key) || api.isStringLiteral(key));
  return isSpelled && canNameSlot(key.text) ? key.text : undefined;
}

/** The value that the pattern takes apart, or undefined where no declaration gives it, as in the head of a `for-of`. */
export function takenApart({ parent }: ts.BindingPattern, known: KnownTypes): Known | undefined {
  const given = parent.initializer && known.expression(parent.initializer);
  if (api.isVariableDeclaration(parent)) return given;
  const value = api.isParameter(parent) ? passedAs(parent, known) : partOf(parent, known);
  return value && given ? join(value, given) : value;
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
