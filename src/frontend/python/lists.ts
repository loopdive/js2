// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a list is made, and its elements at places that exist. */
import { IN_BOUNDS, type IrValueId } from "../../ir/core/nodes.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { elementStorage, INTEGER, isList, type ListType } from "./types.js";

export const isListValue = (value: PythonValue): value is ListValue => isList(value.type);

export function newList(body: PythonBody, type: ListType, values: readonly PythonValue[]): PythonValue {
  const storage = elementStorage(type.element);
  const ids = values.map((value) => body.intoStorage(value, storage));
  return { type, id: body.builder.emitVecNewFixed(ids, storage, type.irType) };
}

/** A long integer has a reference of its own, since the program can put another value in its place before its use. */
export function itemAt(body: PythonBody, list: ListValue, place: IrValueId): PythonValue {
  const { element } = list.type;
  const id = itemOf(body, list, place);
  return element === INTEGER ? body.ownership.retained(id, element) : body.fromStorage(element, id);
}

export function setItemAt(body: PythonBody, list: ListValue, place: IrValueId, value: PythonValue): void {
  const { element } = list.type;
  const id = body.intoStorage(value, elementStorage(element));
  const before = element === INTEGER && itemOf(body, list, place);
  body.builder.emitVecSet(list.id, place, id, IN_BOUNDS);
  if (before) body.ownership.release(before);
}

const itemOf = ({ builder }: PythonBody, { type, id }: ListValue, place: IrValueId): IrValueId =>
  builder.emitVecGet(id, place, elementStorage(type.element), IN_BOUNDS);
