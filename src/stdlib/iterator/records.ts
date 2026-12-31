// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9628) The operations of the specification on iterators that a library steps and closes itself (§7.4). */
import { isObject } from "../shared/get-option.js";
import { call, ITERATOR, typeError } from "../shared/intrinsics.js";

/** An Iterator Record. It is open until it is done, throws or is closed. */
export interface OpenableIterator {
  readonly iterator: object;
  readonly next: Function;
  isOpen: boolean;
}

/** What {@link stepValue} answers for an iterator that has no further value. */
export const DONE: { readonly done: true; readonly value?: undefined } = { done: true };

function getMethod(object: object, key: PropertyKey): Function | undefined {
  const method = (object as Record<PropertyKey, unknown>)[key];
  if (method === undefined || method === null) return undefined;
  if (typeof method === "function") return method;
  throw typeError("an iterator's method is not a function");
}

/** GetIteratorDirect. */
function openRecord(iterator: unknown): OpenableIterator {
  if (!isObject(iterator)) throw typeError("an iterator must be an object");
  return { iterator, next: iterator.next as Function, isOpen: true };
}

/** GetIterator of kind sync. */
export function getIterator(iterable: object): OpenableIterator {
  const method = getMethod(iterable, ITERATOR);
  if (method === undefined) throw typeError("the value is not iterable");
  return openRecord(call(method, iterable, []));
}

/** GetIteratorFlattenable that rejects primitives. */
export function getIteratorFlattenable(value: unknown): OpenableIterator {
  if (!isObject(value)) throw typeError("an iterable must be an object");
  const method = getMethod(value, ITERATOR);
  return openRecord(method === undefined ? value : call(method, value, []));
}

/** IteratorStep: the iterator result, or {@link DONE}. */
export function step(record: OpenableIterator): { readonly value?: unknown } {
  record.isOpen = false;
  const result = call(record.next, record.iterator, []);
  if (!isObject(result)) throw typeError("an iterator result must be an object");
  if (result.done) return DONE;
  record.isOpen = true;
  return result;
}

/** IteratorStepValue: the value, or {@link DONE}, also of an iterator that is no longer open. */
export function stepValue(record: OpenableIterator): unknown {
  if (!record.isOpen) return DONE;
  const result = step(record);
  if (result === DONE) return DONE;
  record.isOpen = false;
  const { value } = result;
  record.isOpen = true;
  return value;
}

/** A throw completion. */
interface Thrown {
  readonly error: unknown;
}

/** IteratorClose, of which the first error counts. */
function close(record: OpenableIterator, thrown: Thrown | undefined): Thrown | undefined {
  record.isOpen = false;
  try {
    const method = getMethod(record.iterator, "return");
    if (method === undefined || isObject(call(method, record.iterator, []))) return thrown;
    throw typeError("an iterator's return must answer an object");
  } catch (error) {
    return thrown ?? { error };
  }
}

/** IteratorCloseAll: closes those of `records` that are open, from the last to the first, and throws the first error. */
export function closeAll(records: readonly OpenableIterator[], thrown: Thrown): never;
export function closeAll(records: readonly OpenableIterator[]): void;
export function closeAll(records: readonly OpenableIterator[], thrown?: Thrown): void {
  let completion = thrown;
  for (let index = records.length - 1; index >= 0; index--) {
    if (records[index]!.isOpen) completion = close(records[index]!, completion);
  }
  if (completion !== undefined) throw completion.error;
}

/** IfAbruptCloseIterators: what `action` answers, or its error after `records` are closed. */
export function closingOnError<Result>(records: readonly OpenableIterator[], action: () => Result): Result {
  try {
    return action();
  } catch (error) {
    return closeAll(records, { error });
  }
}
