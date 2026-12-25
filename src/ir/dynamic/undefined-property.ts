// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) The property "undefined" of a number buffer (`source-number-buffers.ts`): a store under a key that is a missing
 * element creates it, and a read under such a key finds it. Another buffer holds it.
 */
import { isStoreTarget, storedValue } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import type { MissingNumbers } from "./missing-numbers.js";

/** Memory of numbers with the users of what may name it. */
interface AccessedMemory {
  readonly accesses: () => readonly ts.Node[];
}

export interface UndefinedPropertyProgram<M extends AccessedMemory> extends MissingNumbers {
  readonly solved: FixpointQuestions;
  /** The memory `array` stands for. */
  readonly memoryOf: (array: ts.Expression) => M | undefined;
}

export interface UndefinedProperties<M> {
  /** The key may be missing, and a store under such a key may have made the property it names. */
  readonly isNamedBy: (access: ts.ElementAccessExpression) => boolean;
  /** The property may be NaN, and not for a missing element stored into it. */
  readonly mayBeNaN: (memory: M) => boolean;
}

export function undefinedProperties<M extends AccessedMemory>(
  program: UndefinedPropertyProgram<M>,
): UndefinedProperties<M> {
  const { solved, memoryOf, mayBeMissing, mayBeNaN } = program;
  const storesOf = (memory: M): readonly ts.ElementAccessExpression[] =>
    memory
      .accesses()
      .filter(ts.isElementAccessExpression)
      .filter((access) => memoryOf(access.expression) === memory && isStoreTarget(access));
  const isStored = solved((memory: M): boolean =>
    storesOf(memory).some(({ argumentExpression }) => mayBeMissing(argumentExpression)),
  );
  return {
    isNamedBy: ({ expression, argumentExpression }) => {
      const memory = memoryOf(expression);
      return memory !== undefined && mayBeMissing(argumentExpression) && isStored(memory);
    },
    mayBeNaN: solved((memory: M): boolean =>
      storesOf(memory).some((store) => {
        const value = storedValue(store);
        return mayBeMissing(store.argumentExpression) && (value === undefined || mayBeNaN(value));
      }),
    ),
  };
}

/** Where the buffer of a property holds the number, NaN for `undefined`, and whether it is `undefined` (1 or 0). */
export const PROPERTY_PLACES = { number: 0, isUndefined: 1 } as const;

/** Holds the property of `buffer`, which reads `undefined` until a store creates it. */
export const propertyBuffer = ({ id, name }: IrNumberBuffer): IrNumberBuffer => ({
  id: `${id}:undefined`,
  name: `${name}.undefined`,
  element: "float64",
  length: 2,
  contents: [NaN, 1],
});
