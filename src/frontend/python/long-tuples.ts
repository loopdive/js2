// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Tuples with any number of elements of one type, `tuple[int, ...]`: lists that nothing changes. */
import type { ListValue, PythonValue } from "./body.js";
import { canBeKey, keyOf, listOf, type ListType, ReferenceType, type ValueType } from "./types.js";
import type { PythonModule } from "./module.js";
import { isTuple, type TupleType } from "./tuples.js";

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
    return canBeKey(this.element);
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

/** Whether each value of `type` is a tuple. */
export const isAnyTuple = (type: ValueType): type is TupleType | LongTupleType => isTuple(type) || isLongTuple(type);
