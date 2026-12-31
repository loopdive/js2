// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The types of lists, dictionaries and sets that start empty. What the program puts into one says which type its
 * elements have, and the program is translated again with that knowledge (`objects/knowledge.ts`). Until then an
 * element is of an `OpenType`, which stands for the type of the first value that comes there.
 */
import type { PythonModule } from "./module.js";
import type { ObjectKnowledge } from "./objects/knowledge.js";
import { isOptional, withoutNothing } from "./optionals.js";
import type { Node } from "./syntax.js";
import { isTuple } from "./tuples.js";
import { F64, INTEGER, isInt, keyOf, OBJECT, partsOf, ReferenceType, type ValueType } from "./types.js";
import { isLongTuple } from "./long-tuples.js";
import { canHold } from "./unions.js";

export class OpenType extends ReferenceType {
  readonly irType = F64;

  constructor(
    /** Those of literals that the translation meets later have a higher one. */
    readonly order: number,
    /** Let the type be `type` in the next translation. */
    readonly decide: (type: ValueType) => never,
  ) {
    super();
  }

  get key(): string {
    return `?${this.order}`;
  }

  override get canBeKey(): boolean {
    return true;
  }

  override toString(): string {
    return "unknown";
  }
}

const isContainer = (type: ValueType): boolean => typeof type !== "string" && type.containing !== undefined;
export const isOpen = (type: ValueType): type is OpenType => type instanceof OpenType;
const holds = (type: ValueType, inside: ValueType): boolean =>
  type === inside || partsOf(type).some((part) => holds(part, inside));

/**
 * Both are the types of one value, so what is open in one of them is what the other one has there. If only one has
 * integers of any length inside, the program makes the other one for these, too, from the next translation on.
 */
export function match(knowledge: ObjectKnowledge | undefined, one: ValueType, other: ValueType): void {
  const [inOne, inOther] = [withoutNothing(one), withoutNothing(other)];
  if (!knowledge || inOne === inOther) return;
  // The older one can be an argument of the function with the newer one, which gets a new copy whenever an argument changes.
  if (isOpen(inOne) && isOpen(inOther) && inOne.order < inOther.order) match(knowledge, other, one);
  if (isOpen(inOne)) inOne.decide(holds(inOther, inOne) ? OBJECT : one === inOne ? other : inOther);
  if (isOpen(inOther)) inOther.decide(holds(inOne, inOther) ? OBJECT : other === inOther ? one : inOne);
  if (isContainer(inOne) && inOne.constructor === inOther.constructor) {
    const [parts, others] = [partsOf(inOne), partsOf(inOther)];
    if (parts.length !== others.length) return;
    parts.forEach((part, index) => {
      if (part === "int" && others[index] === INTEGER) knowledge.lengthen(keyOf(inOne), index);
      else if (part === INTEGER && others[index] === "int") knowledge.lengthen(keyOf(inOther), index);
      else match(knowledge, part, others[index]!);
    });
  }
}

/** `type`, of a container of the program, with integers of any length where the program puts such in one of that type. */
export function lengthened<T extends ValueType>(module: PythonModule, type: T, at: Node): T {
  if (typeof type === "string" || !type.containing || module.isRewritten) return type;
  const long = module.runtime?.knowledge.longParts(keyOf(type));
  const parts = partsOf(type);
  const inside = parts.map((part, index) => (long?.has(index) ? INTEGER : lengthened(module, part, at)));
  const isSame = inside.every((part, index) => part === parts[index]);
  return isSame ? type : lengthened(module, type.containing(module, inside, at) as T, at);
}

/** The type for an integer or a tuple of the type `one` or `other`, where one can be longer than the other; else undefined. */
export function widest(module: PythonModule, one: ValueType, other: ValueType): ValueType | undefined {
  if (one === other) return one;
  if (isInt(one) && isInt(other)) return INTEGER;
  if (isLongTuple(one) && canHold(one, other)) return one;
  if (isLongTuple(other) && canHold(other, one)) return other;
  if (!isTuple(one) || !isTuple(other) || one.elements.length !== other.elements.length) return undefined;
  const elements = one.elements.map((element, index) => widest(module, element, other.elements[index]!));
  return elements.every((element) => element !== undefined) ? module.tupleOf(elements) : undefined;
}
