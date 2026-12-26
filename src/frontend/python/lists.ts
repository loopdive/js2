// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a list is made. */
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { elementStorage, isList, type ListType } from "./types.js";

export const isListValue = (value: PythonValue): value is ListValue => isList(value.type);

export function newList(body: PythonBody, type: ListType, values: readonly PythonValue[]): PythonValue {
  const storage = elementStorage(type.element);
  const ids = values.map((value) => body.intoStorage(value, storage));
  return { type, id: body.builder.emitVecNewFixed(ids, storage, type.irType) };
}
