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
import { isOptionalValue, mapped } from "./optionals.js";
import { isSet } from "./sets.js";
import type { Node } from "./syntax.js";
import { isTuple } from "./tuples.js";
import { isList, type ValueType } from "./types.js";
import { eachArm, isUnionValue } from "./unions.js";
import { isLongTuple } from "./long-tuples.js";

/** `type(value).__name__` */
export function nameOfType(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  const { type } = value;
  const ofNone = (): IrValueId => textConstant(body, "NoneType").id;
  const ofInside = (inside: PythonValue): IrValueId => nameOfType(body, inside, at).id;
  if (isOptionalValue(value)) return mapped(body, value, "str", ofInside, ofNone);
  if (isUnionValue(value)) return eachArm(body, value, "str", ofInside);
  if (isInstanceValue(value) && !isPresent(body, value))
    return body.choose("str", isNotNone(body, value), () => ofInside(present(body, value)), ofNone);
  // All exceptions are of one class here.
  if (isInstance(type) && type.module.isPrelude)
    return body.call(type.method("_get_short_name")!, [value], type.definition)!;
  if (isIterator(type)) refuse("the name of the type of an iterator is not supported", at);
  return textConstant(body, nameOf(type));
}

/** The name of `type` without those of its elements. */
export const nameOf = (type: ValueType): string =>
  isTuple(type) || isLongTuple(type)
    ? "tuple"
    : isList(type)
      ? "list"
      : isDict(type)
        ? "dict"
        : isSet(type)
          ? type.name
          : isLambda(type)
            ? "function"
            : `${type}`;
