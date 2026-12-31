// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names of types in the messages of a running program. */
import { isLambda } from "./lambda-type.js";
import type { IrValueId } from "../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { textConstant } from "./constants.js";
import { isDict } from "./dictionaries.js";
import { refuse } from "./diagnostics.js";
import { isInstanceValue, isNotNone, isPresent, present } from "./instances.js";
import { isIterator } from "./iterators.js";
import { isAnyTuple } from "./long-tuples.js";
import { isOptionalValue, mapped } from "./optionals.js";
import { isCollection } from "./collection-type.js";
import type { Node } from "./syntax.js";
import { isList, type ValueType } from "./types.js";
import { eachArm, isUnionValue } from "./unions.js";

/** `type(value).__name__`, or what `name` says about a type instead */
export function nameOfType(body: PythonBody, value: PythonValue, at: Node, name = nameOf): PythonValue {
  const { type } = value;
  const ofNone = (): IrValueId => textConstant(body, "NoneType").id;
  const ofInside = (inside: PythonValue): IrValueId => nameOfType(body, inside, at, name).id;
  if (isOptionalValue(value)) return mapped(body, value, "str", ofInside, ofNone);
  if (isUnionValue(value)) return eachArm(body, value, "str", ofInside);
  if (isInstanceValue(value) && !isPresent(body, value))
    return body.choose("str", isNotNone(body, value), () => ofInside(present(body, value)), ofNone);
  // All exceptions are of one class here.
  if (isInstance(type) && type.module.isPrelude)
    return body.call(type.method("_get_short_name")!, [value], type.definition)!;
  if (isIterator(type)) refuse("the name of the type of an iterator is not supported", at);
  return textConstant(body, name(type));
}

/** The name of `type` without those of its elements. */
export const nameOf = (type: ValueType): string =>
  isAnyTuple(type)
    ? "tuple"
    : isList(type)
      ? "list"
      : isDict(type)
        ? type.name
        : isCollection(type)
          ? type.name
          : isLambda(type)
            ? type.partial
              ? "partial"
              : "function"
            : `${type}`;

/** The name in the messages of Python itself, which has the module for these two classes. */
export const fullNameOf = (type: ValueType): string => {
  const name = nameOf(type);
  return name === "deque" || name === "defaultdict" ? `collections.${name}` : name;
};
