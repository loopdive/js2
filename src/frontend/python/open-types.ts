// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The types of lists, dictionaries and sets that start empty. What the program puts into one says which type its
 * elements have, and the program is translated again with that knowledge (`objects/knowledge.ts`). Until then an
 * element is of an `OpenType`, which stands for the type of the first value that comes there.
 */
import type { PythonBody } from "./body.js";
import { isInstance } from "./classes.js";
import { isDict } from "./dictionaries.js";
import { isOptional, NONE } from "./optionals.js";
import { isSet } from "./sets.js";
import type { Node } from "./syntax.js";
import { isTuple } from "./tuples.js";
import { holdsObjects, partsOf } from "./type-parts.js";
import { canBeKey, F64, isList, listOf, OBJECT, ReferenceType, type ValueType } from "./types.js";
import { isAny, isUnion } from "./unions.js";

export class OpenType extends ReferenceType {
  readonly irType = F64;

  constructor(
    readonly key: string,
    /** Let the type be `type` in the next translation. */
    readonly decide: (type: ValueType) => never,
  ) {
    super();
  }

  override get canBeKey(): boolean {
    return true;
  }

  override toString(): string {
    return "unknown";
  }
}

const isOpen = (type: ValueType): type is OpenType => type instanceof OpenType;
const holds = (type: ValueType, inside: ValueType): boolean =>
  type === inside || partsOf(type).some((part) => holds(part, inside));

/** Both are the types of one value, so what is open in one of them is what the other one has there. */
export function match(one: ValueType, other: ValueType): void {
  if (one === other) return;
  if (isOpen(one)) one.decide(holds(other, one) ? OBJECT : other);
  if (isOpen(other)) other.decide(holds(one, other) ? OBJECT : one);
  if (isOptional(one)) match(one.element, isOptional(other) ? other.element : other);
  else if (isOptional(other)) match(one, other.element);
  else if ((isList(one) && isList(other)) || (isSet(one) && isSet(other))) match(one.element, other.element);
  else if (isDict(one) && isDict(other)) {
    match(one.keyType, other.keyType);
    match(one.value, other.value);
  } else if (isTuple(one) && isTuple(other) && one.elements.length === other.elements.length)
    one.elements.forEach((element, index) => match(element, other.elements[index]!));
}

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
    if (typeof type === "string" || type === OBJECT) return type;
    if (isOpen(type)) {
      const found = knowledge.typeFor(type);
      return found ? current(found) : type;
    }
    if (isAny(type)) return isOptional(type) ? module.any : OBJECT;
    if (isList(type)) return listOf(current(type.element));
    if (isDict(type)) return module.dictOf(current(type.keyType), current(type.value), at);
    if (isSet(type)) return module.setOf(type.name, current(type.element), at);
    if (isTuple(type)) return module.tupleOf(type.elements.map(current));
    if (isUnion(type)) return module.unionOf(type.arms.map(current));
    if (isOptional(type) && type.nothing === NONE) return module.optionalOf(current(type.element));
    const { name } = isInstance(type) ? type.definition : { name: "" };
    return (isInstance(type) && type.module.origin === "program" && module.class(name)) || OBJECT;
  };
  const types = knowledge.openTypes(at, count).map(current);
  return types.some(holdsObjects) || (count > 1 && !canBeKey(types[0]!)) ? undefined : types;
}
