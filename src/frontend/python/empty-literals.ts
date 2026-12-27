// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The types of the parts of `[]`, `{}` and `set()`, as far as the rest of the program has told them (`open-types.ts`). */
import type { PythonBody } from "./body.js";
import { isInstance } from "./classes.js";
import { isOpen, lengthened } from "./open-types.js";
import { isOptional, NONE } from "./optionals.js";
import type { Node } from "./syntax.js";
import { canBeKey, holdsObjects, isCounted, OBJECT, partsOf, type ValueType } from "./types.js";
import { isAny, isUnion } from "./unions.js";

/**
 * The types of the `count` parts of the empty literal `at`, as far as the program tells; undefined where they need a
 * declaration or the literal has to be an object.
 */
export function typesInside(body: PythonBody, at: Node, count: number): readonly ValueType[] | undefined {
  const { objects, module } = body;
  if (!objects || module.origin !== "program") return undefined;
  const { knowledge } = objects;
  /** `type`, which can be from an earlier translation, with what is known about the open types in it. */
  const current = (type: ValueType): ValueType => {
    if (typeof type === "string" || isCounted(type)) return type;
    if (isOpen(type)) {
      const found = knowledge.typeFor(type);
      return found ? current(found) : type;
    }
    if (isAny(type)) return isOptional(type) ? module.any : OBJECT;
    if (type.containing) return lengthened(module, type.containing(module, partsOf(type).map(current), at), at);
    if (isUnion(type)) return module.unionOf(type.arms.map(current));
    if (isOptional(type) && type.nothing === NONE) return module.optionalOf(current(type.element));
    const { name } = isInstance(type) ? type.definition : { name: "" };
    return (isInstance(type) && type.module.origin === "program" && module.class(name)) || OBJECT;
  };
  const types = knowledge.openTypes(at, count).map(current);
  return types.some(holdsObjects) || (count > 1 && !canBeKey(types[0]!)) ? undefined : types;
}
