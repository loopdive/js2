// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9628) `Iterator.zip` and `Iterator.zipKeyed` (ES2027, joint iteration). What they answer is the helper object that the
 * realm's own `map` makes over the rows: it has the prototype, the states and the errors of every iterator helper.
 */
import { defineMember } from "../shared/define-member.js";
import { getOptionsObject, isObject, type PropertyBag } from "../shared/get-option.js";
import { append, call, createDataProperty, createObject, typeError } from "../shared/intrinsics.js";
import {
  closeAll,
  closingOnError,
  DONE,
  getIterator,
  getIteratorFlattenable,
  type OpenableIterator,
  step,
  stepValue,
} from "./records.js";

declare const Iterator: { readonly prototype: { readonly map: Function } };

const iteratorMap = Iterator.prototype.map;
const { ownKeys, getOwnPropertyDescriptor } = Reflect;

type Mode = "shortest" | "longest" | "strict";

interface ZipOptions {
  readonly mode: Mode;
  readonly padding: PropertyBag | undefined;
}

function readOptions(value: unknown): ZipOptions {
  const options = getOptionsObject(value);
  const { mode = "shortest" } = options;
  if (mode !== "shortest" && mode !== "longest" && mode !== "strict")
    throw typeError('mode must be "shortest", "longest" or "strict"');
  const padding = mode === "longest" ? options.padding : undefined;
  if (padding !== undefined && !isObject(padding)) throw typeError("padding must be an object");
  return { mode, padding };
}

/** The first `count` values of `padding`, and `undefined` for those it lacks. */
function takePadding(padding: object, count: number): unknown[] {
  const record = getIterator(padding);
  const values: unknown[] = [];
  while (values.length < count) {
    const value = stepValue(record);
    append(values, value === DONE ? undefined : value);
  }
  closeAll([record]);
  return values;
}

/** The next value of each of `records`, or `undefined` where the iteration ends. */
function nextRow(
  records: readonly OpenableIterator[],
  mode: Mode,
  padding?: readonly unknown[],
): unknown[] | undefined {
  const row: unknown[] = [];
  let isAnyOpen = false;
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    const value = stepValue(record);
    if (value !== DONE) {
      isAnyOpen = true;
      append(row, value);
    } else if (mode === "longest") {
      append(row, padding?.[index]);
    } else {
      if (mode === "strict") requireAllDone(records, index);
      return undefined;
    }
  }
  return isAnyOpen ? row : undefined;
}

/** In strict mode, once the iterator at `ended` is done: it must be the first, and those after it done too. */
function requireAllDone(records: readonly OpenableIterator[], ended: number): void {
  let isLonger = ended !== 0;
  for (let index = 1; !isLonger && index < records.length; index++) isLonger = step(records[index]!) !== DONE;
  if (isLonger) throw typeError("the iterators have different lengths");
}

/** IteratorZip. */
function zipped(
  records: readonly OpenableIterator[],
  mode: Mode,
  padding: readonly unknown[] | undefined,
  finish: (row: unknown[]) => unknown,
): unknown {
  const rows = {
    next() {
      const row = closingOnError(records, () => nextRow(records, mode, padding));
      if (row !== undefined) return { done: false, value: finish(row) };
      closeAll(records);
      return DONE;
    },
    return() {
      closeAll(records);
      return DONE;
    },
  };
  return call(iteratorMap, rows, [(row: unknown) => row]);
}

const statics = {
  zip(iterables: unknown, options: unknown = undefined): unknown {
    if (!isObject(iterables)) throw typeError("the iterables must be an object");
    const { mode, padding } = readOptions(options);
    const input = getIterator(iterables);
    const records: OpenableIterator[] = [];
    const opened = [input];
    closingOnError(opened, () => {
      for (let value = stepValue(input); value !== DONE; value = stepValue(input)) {
        const record = getIteratorFlattenable(value);
        append(records, record);
        append(opened, record);
      }
    });
    const values = padding && closingOnError(records, () => takePadding(padding, records.length));
    return zipped(records, mode, values, (row) => row);
  },

  zipKeyed(iterables: unknown, options: unknown = undefined): unknown {
    if (!isObject(iterables)) throw typeError("the iterables must be an object");
    const { mode, padding } = readOptions(options);
    const keys: PropertyKey[] = [];
    const records: OpenableIterator[] = [];
    const values: unknown[] | undefined = padding && [];
    const candidates = ownKeys(iterables);
    closingOnError(records, () => {
      for (let index = 0; index < candidates.length; index++) {
        const key = candidates[index]!;
        if (!getOwnPropertyDescriptor(iterables, key)?.enumerable) continue;
        const value = iterables[key as string];
        if (value === undefined) continue;
        append(keys, key);
        append(records, getIteratorFlattenable(value));
      }
      for (let index = 0; values && index < keys.length; index++) append(values, padding![keys[index] as string]);
    });
    return zipped(records, mode, values, (row) => {
      const result: object = createObject(null);
      for (let index = 0; index < keys.length; index++) createDataProperty(result, keys[index]!, row[index]);
      return result;
    });
  },
};

defineMember(Iterator, "zip", statics.zip);
defineMember(Iterator, "zipKeyed", statics.zipKeyed);
