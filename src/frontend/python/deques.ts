// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `deque` of `collections`: what its types are and how it is made. What it does is Python code (`deque-code.ts`). */
import type { PythonBody, PythonValue } from "./body.js";
import { CollectionType, collectionCalls, type CollectionValue } from "./collection-type.js";
import { newParts } from "./dictionaries.js";
import type { IteratorValue } from "./iterators.js";
import { DEQUES_MODULE, internalCalls } from "./library.js";
import type { PythonModule } from "./module.js";
import type { Node } from "./syntax.js";
import type { TupleType } from "./tuples.js";
import { keyOf, listOf, unique, type ValueType } from "./types.js";

export class DequeType extends CollectionType {
  override containing(module: PythonModule, [element]: readonly ValueType[]): DequeType {
    return module.dequeOf(element!);
  }
}

export type DequeValue = CollectionValue<DequeType>;
export const isDeque = (type: ValueType): type is DequeType => type instanceof DequeType;
export const isDequeValue = (value: PythonValue): value is DequeValue => isDeque(value.type);

/** The deque types of a program, each of which exists once. */
export class DequeTypes {
  private readonly known = new Map<string, DequeType>();

  constructor(private readonly tupleOf: (elements: readonly ValueType[]) => TupleType) {}

  of(element: ValueType): DequeType {
    return unique(
      this.known,
      keyOf(element),
      () => new DequeType("deque", element, this.tupleOf([listOf(element), listOf("int")])),
    );
  }
}

export const newDeque = (body: PythonBody, type: DequeType): DequeValue => ({
  type,
  id: newParts(body, type.parts, [[], [0, 0, -1, 0]]),
});

/** Call the function `name` of `deque-code.ts`; undefined if it returns nothing. */
export const runDeque = (
  body: PythonBody,
  name: string,
  args: readonly PythonValue[],
  at: Node,
): PythonValue | undefined => body.callLibrary(DEQUES_MODULE, name, args, at);

/** The same for one that returns a value. */
export const askDeque = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue =>
  runDeque(body, name, args, at)!;

/** An iterator over a deque, from its end if `isReversed`; undefined for any other value. */
export const dequeIterator = (
  body: PythonBody,
  value: PythonValue,
  at: Node,
  isReversed = false,
): IteratorValue | undefined =>
  isDequeValue(value)
    ? (askDeque(body, isReversed ? "_reverse" : "_iterate", [value], at) as IteratorValue)
    : undefined;

/** What only the code of `deque-code.ts` can call. */
export const internalDequeCall = internalCalls(DEQUES_MODULE, collectionCalls(newDeque));
