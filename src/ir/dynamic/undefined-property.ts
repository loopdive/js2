// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) The property "undefined" of a number buffer (`source-number-buffers.ts`): a store under a key that is a missing
 * element creates it, and a read under such a key finds it. Another buffer, of one element, holds it.
 */
import { isStoreTarget, storedValue } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import type { MissingNumbers } from "./missing-numbers.js";

export interface UndefinedPropertyProgram extends MissingNumbers {
  readonly solved: FixpointQuestions;
  /** The declaration `array` names, if it allocates a buffer. */
  readonly declarationOf: (array: ts.Expression) => ts.VariableDeclaration | undefined;
  /** The identifiers that may name the array. */
  readonly usesOf: (declaration: ts.VariableDeclaration) => readonly ts.Identifier[];
}

export interface UndefinedProperties {
  /** The key may be missing, and a store under such a key may have made the property it names. */
  readonly isNamedBy: (access: ts.ElementAccessExpression) => boolean;
  /** The property may be NaN, and not for a missing element stored into it. */
  readonly mayBeNaN: (array: ts.VariableDeclaration) => boolean;
}

export function undefinedProperties(program: UndefinedPropertyProgram): UndefinedProperties {
  const { solved, declarationOf, usesOf, mayBeMissing, mayBeNaN } = program;
  const storesOf = (array: ts.VariableDeclaration): readonly ts.ElementAccessExpression[] =>
    usesOf(array).flatMap(({ parent }) =>
      ts.isElementAccessExpression(parent) && declarationOf(parent.expression) === array && isStoreTarget(parent)
        ? [parent]
        : [],
    );
  const isStored = solved((array: ts.VariableDeclaration): boolean =>
    storesOf(array).some(({ argumentExpression }) => mayBeMissing(argumentExpression)),
  );
  return {
    isNamedBy: ({ expression, argumentExpression }) => {
      const array = declarationOf(expression);
      return array !== undefined && mayBeMissing(argumentExpression) && isStored(array);
    },
    mayBeNaN: solved((array: ts.VariableDeclaration): boolean =>
      storesOf(array).some((store) => {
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
