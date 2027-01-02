// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What sets and deques have in common: elements of one type, held by the lists of a struct that Python code works on. */
import type { IrType } from "@loopdive/js2-core/ir/core/types.js";
import type { PythonBody, PythonValue } from "./body.js";
import { truthConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import type { InternalCall } from "./library.js";
import type { Node } from "./syntax.js";
import type { TupleType } from "./tuples.js";
import { irTypeOf, keyOf, ReferenceType, type ValueType } from "./types.js";
import { shortInteger } from "./objects/integer-values.js";
import { plain } from "./mixed-members.js";
import { adapted, heldBy } from "./unions.js";

export abstract class CollectionType extends ReferenceType {
  constructor(
    readonly name: string,
    readonly element: ValueType,
    /** The struct with the parts. */
    readonly parts: TupleType,
  ) {
    super();
  }

  get irType(): IrType {
    return this.parts.irType;
  }

  override get inside(): readonly ValueType[] {
    return [this.element];
  }

  override get key(): string {
    return `${this.name}[${keyOf(this.element)}]`;
  }

  override toString(): string {
    return `${this.name}[${this.element}]`;
  }
}

export type CollectionValue<T extends CollectionType = CollectionType> = PythonValue & { readonly type: T };
export const isCollection = (type: ValueType): type is ValueType & CollectionType => type instanceof CollectionType;

/** `given` as an element of `collection`. */
export function elementFor(body: PythonBody, { type }: CollectionValue, given: PythonValue, at: Node): PythonValue {
  const element = heldBy(body, type as ValueType, 0, given);
  return element.type === type.element ? element : refuse(`a ${type} cannot hold a value of type ${element.type}`, at);
}

/** `index` for the code that finds the place of an element. */
export function placeIn(body: PythonBody, index: PythonValue, at: Node): PythonValue {
  const place = shortInteger(body, adapted(body, plain(body, index), "int"), "_index_too_long");
  return place.type === "int" ? place : refuse(`an index has to be an int, not ${place.type}`, at);
}

/** What the Python code of every collection can call; `empty` makes one of a type. */
export const collectionCalls = <T extends CollectionType>(
  empty: (body: PythonBody, type: T) => PythonValue,
): Readonly<Record<string, InternalCall>> => ({
  _parts: (_, [of]) => ({ type: (of as CollectionValue<T>).type.parts, id: of!.id }),
  _empty_like: (body, [of]) => empty(body, (of as CollectionValue<T>).type),
  _fit: (body, [of, element], at) => elementFor(body, of as CollectionValue<T>, element!, at),
  _is: (body, [left, right]) =>
    isCollection(right!.type) && (left as CollectionValue<T>).type.parts === right!.type.parts
      ? { type: "bool", id: body.builder.emitBinary("ref.eq", left!.id, right!.id, irTypeOf("bool")) }
      : truthConstant(body, false),
});
