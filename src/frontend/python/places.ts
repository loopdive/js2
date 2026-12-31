// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The places for which the program writes no type and that have one for the whole program: what everything has in common
 * that comes there. These are the parameters of `__init__` and the fields, since all instances of a class have one layout
 * and so no versions as functions have (`versions.ts`), and where `None` comes first, a variable or a parameter.
 */
import type { PythonBody, PythonValue } from "./body.js";
import { commonType } from "./common-types.js";
import { currentType } from "./current-types.js";
import type { PythonModule } from "./module.js";
import { isLiteral } from "./literals.js";
import { boxed } from "./objects/conversions.js";
import { isOpen, type OpenType } from "./open-types.js";
import { withoutNothing } from "./optionals.js";
import type { Expression, Node } from "./syntax.js";
import { OBJECT, type ValueType } from "./types.js";
import { adapted, isAny } from "./unions.js";

/** The code of `module` can have places whose types the program tells. */
export const hasOpenPlaces = ({ origin, objects }: PythonModule): boolean => origin === "program" && !!objects;

const openAt = (module: PythonModule, at: Node): OpenType => module.objects!.knowledge.openTypeOf(at);

/** The type of the place `at` for code that uses its value: an `OpenType` as long as nothing tells it. */
export const typeOfPlace = (module: PythonModule, at: Node): ValueType => currentType(module, openAt(module, at), at);

/** The type of the place `at` for code that stores a value there, which tells the type where this is undefined. */
export const foundAt = (module: PythonModule, at: Node): ValueType | undefined =>
  module.objects!.knowledge.typeFor(openAt(module, at)) && typeOfPlace(module, at);

/**
 * What `lowerExpression` should expect of `value` for a place of `type`, if that is known. A `None` that comes first says
 * nothing about the other values, so what it stands beside is a type of its own, at `at`, that one of these tells.
 */
export function expectedFor(
  body: PythonBody,
  value: Expression,
  type: ValueType | undefined,
  at: Node = value,
): ValueType | undefined {
  const { module } = body;
  if (value.kind === "none") return commonType(module, [type && !isOpen(type) ? type : typeOfPlace(module, at)], true);
  // An expected type narrows an `Any`, but nothing is declared here.
  return isLiteral(body, value) ? type : undefined;
}

/** `value` as the place `at` of `type` holds it. Where it cannot, the place has another type in the next translation. */
export function placed(body: PythonBody, value: PythonValue, type: ValueType, at: Node): PythonValue {
  if (type === OBJECT) return boxed(body, value, at);
  // Not `match`, which can let a `None` that comes first be what the place is, and that is not known yet.
  if (isOpen(type) && value.type !== type)
    return openAt(body.module, at).decide(withoutNothing(value.type) === type ? OBJECT : value.type);
  const held = isAny(value.type) ? value : adapted(body, value, type);
  if (held.type === type) return held;
  return openAt(body.module, at).decide(commonType(body.module, [type, value.type], false)!);
}
