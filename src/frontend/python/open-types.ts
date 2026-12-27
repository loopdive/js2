// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The types of lists, dictionaries and sets that start empty. What the program puts into one says which type its
 * elements have, and the program is translated again with that knowledge (`objects/knowledge.ts`). Until then an
 * element is of an `OpenType`, which stands for the type of the first value that comes there.
 */
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { type DictType, isDict } from "./dictionaries.js";
import type { PythonModule } from "./module.js";
import { isOptional, NONE } from "./optionals.js";
import { isSet, type SetType } from "./sets.js";
import type { ObjectKnowledge } from "./objects/knowledge.js";
import type { Node } from "./syntax.js";
import { isTuple, type TupleType } from "./tuples.js";
import { holdsObjects, partsOf } from "./type-parts.js";
import {
  canBeKey,
  F64,
  INTEGER,
  isCounted,
  isInt,
  isList,
  keyOf,
  listOf,
  type ListType,
  OBJECT,
  ReferenceType,
  type ValueType,
} from "./types.js";
import { adapted, isAny, isUnion } from "./unions.js";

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

/**
 * Both are the types of one value, so what is open in one of them is what the other one has there. If only one has
 * integers of any length inside, the program makes the other one for these, too, from the next translation on.
 */
export function match(knowledge: ObjectKnowledge | undefined, one: ValueType, other: ValueType): void {
  if (!knowledge || one === other) return;
  if (isOpen(one)) one.decide(holds(other, one) ? OBJECT : other);
  if (isOpen(other)) other.decide(holds(one, other) ? OBJECT : one);
  if (isOptional(one)) match(knowledge, one.element, isOptional(other) ? other.element : other);
  else if (isOptional(other)) match(knowledge, one, other.element);
  else if (isContainer(one) && isContainer(other) && one.constructor === other.constructor) {
    const [parts, others] = [partsOf(one), partsOf(other)];
    if (parts.length !== others.length) return;
    parts.forEach((part, index) => {
      if (part === "int" && others[index] === INTEGER) knowledge.lengthen(keyOf(one), index);
      else if (part === INTEGER && others[index] === "int") knowledge.lengthen(keyOf(other), index);
      else match(knowledge, part, others[index]!);
    });
  }
}

/** `value` as the part `index` of a container of `type`, as far as that can hold it. */
export function heldBy(body: PythonBody, type: ValueType, index: number, value: PythonValue): PythonValue {
  const part = partsOf(type)[index]!;
  if (value.type === INTEGER && part === "int") body.runtime?.knowledge.lengthen(keyOf(type), index);
  return adapted(body, value, part);
}

type ContainerType = ListType | DictType | SetType | TupleType;
const isContainer = (type: ValueType): type is ContainerType =>
  isList(type) || isDict(type) || isSet(type) || isTuple(type);

/** `type`, of a container of the program, with integers of any length where the program puts such in one of that type. */
export function lengthened<T extends ValueType>(module: PythonModule, type: T, at: Node): T {
  if (!isContainer(type)) return type;
  const long = module.runtime?.knowledge.longParts(keyOf(type));
  const parts = partsOf(type);
  const inside = parts.map((part, index) => (long?.has(index) ? INTEGER : lengthened(module, part, at)));
  const isSame = inside.every((part, index) => part === parts[index]);
  return isSame ? type : lengthened(module, containerOf(module, type, inside, at) as T, at);
}

/** The type for an integer or a tuple of the type `one` or `other`, where one can be longer than the other; else undefined. */
export function widest(module: PythonModule, one: ValueType, other: ValueType): ValueType | undefined {
  if (one === other) return one;
  if (isInt(one) && isInt(other)) return INTEGER;
  if (!isTuple(one) || !isTuple(other) || one.elements.length !== other.elements.length) return undefined;
  const elements = one.elements.map((element, index) => widest(module, element, other.elements[index]!));
  return elements.every((element) => element !== undefined) ? module.tupleOf(elements) : undefined;
}

/** The type of a container like one of `type` with these `parts`. */
function containerOf(module: PythonModule, type: ContainerType, parts: readonly ValueType[], at: Node): ContainerType {
  if (isTuple(type)) return module.tupleOf(parts);
  const [first, second] = parts;
  if (isList(type)) return listOf(first!);
  return isSet(type) ? module.setOf(type.name, first!, at) : module.dictOf(first!, second!, at);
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
    if (typeof type === "string" || isCounted(type)) return type;
    if (isOpen(type)) {
      const found = knowledge.typeFor(type);
      return found ? current(found) : type;
    }
    if (isAny(type)) return isOptional(type) ? module.any : OBJECT;
    if (isContainer(type)) return lengthened(module, containerOf(module, type, partsOf(type).map(current), at), at);
    if (isUnion(type)) return module.unionOf(type.arms.map(current));
    if (isOptional(type) && type.nothing === NONE) return module.optionalOf(current(type.element));
    const { name } = isInstance(type) ? type.definition : { name: "" };
    return (isInstance(type) && type.module.origin === "program" && module.class(name)) || OBJECT;
  };
  const types = knowledge.openTypes(at, count).map(current);
  return types.some(holdsObjects) || (count > 1 && !canBeKey(types[0]!)) ? undefined : types;
}
