// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Tuples with any number of elements of one type, `tuple[int, ...]`: lists that nothing changes. */
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { newList } from "./lists.js";
import { keyOf, listOf, type ListType, ReferenceType, type ValueType } from "./types.js";
import type { PythonModule } from "./module.js";
import { elementsOf, isTupleValue } from "./tuples.js";
import { adapted, canHold } from "./unions.js";

export class LongTupleType extends ReferenceType {
  readonly irType: ListType["irType"];

  /** `list`: the type of the list that holds the elements. */
  constructor(readonly list: ListType) {
    super();
    this.irType = list.irType;
  }

  get element(): ValueType {
    return this.list.element;
  }

  override get inside(): readonly ValueType[] {
    return this.list.inside;
  }

  override get canBeKey(): boolean {
    return typeof this.element === "string" || this.element.canBeKey;
  }

  override containing(_: PythonModule, [element]: readonly ValueType[]): LongTupleType {
    return longTupleOf(element!);
  }

  override get key(): string {
    return `tuple[${keyOf(this.element)},...]`;
  }

  override toString(): string {
    return `tuple[${this.element}, ...]`;
  }
}

const known = new WeakMap<ListType, LongTupleType>();

export function longTupleOf(element: ValueType): LongTupleType {
  const list = listOf(element);
  const type = known.get(list) ?? new LongTupleType(list);
  known.set(list, type);
  return type;
}

export type LongTupleValue = PythonValue & { readonly type: LongTupleType };
export const isLongTuple = (type: ValueType): type is LongTupleType => type instanceof LongTupleType;
export const isLongTupleValue = (value: PythonValue): value is LongTupleValue => isLongTuple(value.type);

/** The list with the elements of `tuple`, for code that only reads it. */
export const elementsIn = ({ type, id }: LongTupleValue): ListValue => ({ type: type.list, id });

/** `list`, which nothing else has, as a tuple. */
export const tupleFrom = ({ type, id }: ListValue): LongTupleValue => ({ type: longTupleOf(type.element), id });

/** What `value` is for code that only reads a list. */
export const readable = (value: PythonValue): PythonValue => (isLongTupleValue(value) ? elementsIn(value) : value);

/** `value`, if it is a tuple whose elements have one type, as one of any length; `element`: that type, if it is known. */
export function asLongTuple(body: PythonBody, value: PythonValue, element?: ValueType): LongTupleValue | undefined {
  if (isLongTupleValue(value)) return element === undefined || value.type.element === element ? value : undefined;
  if (!isTupleValue(value)) return undefined;
  const { elements } = value.type;
  const wanted = element ?? elements.find((type) => elements.every((each) => canHold(type, each)));
  if (!wanted || !elements.every((each) => canHold(wanted, each))) return undefined;
  const read = elementsOf(body, value);
  const values = elements.map((_, index) => adapted(body, read(index), wanted));
  return tupleFrom(newList(body, listOf(wanted), values) as ListValue);
}
