// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The types of the parts of `[]`, `{}` and `set()`, as far as the rest of the program has told them (`open-types.ts`). */
import type { PythonBody } from "./body.js";
import { currentType } from "./current-types.js";
import { refuse } from "./diagnostics.js";
import type { DequeType } from "./deques.js";
import type { DictName, DictType } from "./dictionaries.js";
import { lengthened } from "./open-types.js";
import type { SetName, SetType } from "./sets.js";
import type { Node } from "./syntax.js";
import { canBeKey, holdsObjects, listOf, type ListType, type ValueType } from "./types.js";

/**
 * The types of the `count` parts of the empty literal `at`, as far as the program tells; undefined where they need a
 * declaration or the literal has to be an object.
 */
function typesInside(body: PythonBody, at: Node, count: number): readonly ValueType[] | undefined {
  const { objects, module } = body;
  if (!objects || module.origin !== "program") return undefined;
  const types = objects.knowledge.openTypes(at, count)?.map((type) => currentType(module, type, at));
  if (!types) return undefined;
  return types.some(holdsObjects) || (count > 1 && !canBeKey(types[0]!)) ? undefined : types;
}

export function emptyListType(body: PythonBody, at: Node): ListType {
  const [element] = typesInside(body, at, 1) ?? refuse("an empty list needs a type: name: list[int] = []", at);
  return lengthened(body.module, listOf(element!), at);
}

export function emptyDictType(body: PythonBody, at: Node): DictType {
  const [key, value] =
    typesInside(body, at, 2) ?? refuse("an empty dictionary needs a type: name: dict[str, int] = {}", at);
  return lengthened(body.module, body.module.dictOf(key!, value!, at), at);
}

/** The type of the empty `defaultdict` or `Counter` that `at` makes, whose values are of the type `value`. */
export function emptyTypeOf(body: PythonBody, name: DictName, value: ValueType, at: Node): DictType {
  const type = name === "Counter" ? "Counter[str]" : `${name}[str, ${value}]`;
  const [key] = typesInside(body, at, 1) ?? refuse(`an empty ${name} needs a type: name: ${type} = ${name}(…)`, at);
  return lengthened(body.module, body.module.dictOf(key!, value, at, name), at);
}

export function emptySetType(body: PythonBody, name: SetName, at: Node): SetType {
  const [element] = typesInside(body, at, 1) ?? refuse(`an empty set needs a type: name: ${name}[int] = ${name}()`, at);
  return lengthened(body.module, body.module.setOf(name, element!, at), at);
}

export function emptyDequeType(body: PythonBody, at: Node): DequeType {
  const [element] = typesInside(body, at, 1) ?? refuse("an empty deque needs a type: name: deque[int] = deque()", at);
  return lengthened(body.module, body.module.dequeOf(element!), at);
}
