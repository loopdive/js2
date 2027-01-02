// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Types that `objects/knowledge.ts` keeps from one translation of the program to the next. */
import { isInstance } from "./classes.js";
import { commonType } from "./common-types.js";
import type { PythonModule } from "./module.js";
import { isOpen, lengthened } from "./open-types.js";
import { isOptional, NONE } from "./optionals.js";
import type { Node } from "./syntax.js";
import { isCounted, OBJECT, partsOf, type ValueType } from "./types.js";
import { isAny, isUnion } from "./unions.js";

/** `type`, which can be from an earlier translation, in this one, with what is known about the open types in it. */
export function currentType(module: PythonModule, type: ValueType, at: Node): ValueType {
  const current = (part: ValueType): ValueType => currentType(module, part, at);
  if (typeof type === "string" || isCounted(type)) return type;
  if (isOpen(type)) {
    const { knowledge } = module.objects!;
    const found = knowledge.typeFor(type);
    if (found) return current(found);
    knowledge.miss(type);
    return type;
  }
  if (isAny(type)) return isOptional(type) ? module.any : OBJECT;
  if (type.containing) return lengthened(module, type.containing(module, partsOf(type).map(current), at), at);
  if (isUnion(type)) return commonType(module, type.arms.map(current), false)!;
  if (isOptional(type) && type.nothing === NONE) return commonType(module, [current(type.element)], true)!;
  return (isInstance(type) && type.module.origin === "program" && module.class(type.definition.name)) || OBJECT;
}
