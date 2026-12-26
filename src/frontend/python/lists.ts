// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a list is made, and its elements at places that exist. */
import { IN_BOUNDS, type IrValueId } from "../../ir/core/nodes.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { elementStorage, isList, type ListType } from "./types.js";

export const isListValue = (value: PythonValue): value is ListValue => isList(value.type);

export function newList(body: PythonBody, type: ListType, values: readonly PythonValue[]): PythonValue {
  const storage = elementStorage(type.element);
  const ids = values.map((value) => body.intoStorage(value, storage));
  return { type, id: body.builder.emitVecNewFixed(ids, storage, type.irType) };
}

export function itemAt(body: PythonBody, { type, id }: ListValue, place: IrValueId): PythonValue {
  const { element } = type;
  return body.fromStorage(element, body.builder.emitVecGet(id, place, elementStorage(element), IN_BOUNDS));
}

export function setItemAt(body: PythonBody, { type, id }: ListValue, place: IrValueId, value: PythonValue): void {
  body.builder.emitVecSet(id, place, body.intoStorage(value, elementStorage(type.element)), IN_BOUNDS);
}
