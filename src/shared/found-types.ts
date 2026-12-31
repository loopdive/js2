// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

/** (#9554) What the compiler's own type flow finds a value to be: one primitive type, a function, or some other object. */
export type FoundType = "number" | "string" | "boolean" | "bigint" | "undefined" | "null" | "function" | "object";

/**
 * What the flow finds in one file; `undefined` where a value has several of these types, or nothing is certain. An
 * element, a variable that starts with a value, and a call or function that returns one of them may also turn out
 * `undefined`: who relies on them asks for that. (#9946) What a numeric operator gives for values of any type is a number
 * here, and so is a variable that holds only that: who builds the operator asks whether it may be a BigInt.
 */
export interface FoundTypes {
  readonly ofValue: (expression: ts.Expression) => FoundType | undefined;
  readonly ofDeclaration: (declaration: ts.VariableDeclaration | ts.ParameterDeclaration) => FoundType | undefined;
  readonly ofResult: (fn: ts.SignatureDeclaration) => FoundType | undefined;
  /** The built-in object, by name, that `node` reads a member of: `Array` for `[1].map` and `[1].length`. */
  readonly holderOf: (node: ts.PropertyAccessExpression) => string | undefined;
  /** The members `key` of the program's classes that `receiver` can have; `undefined` where it may have others too. */
  readonly membersOf: (receiver: ts.Expression, key: string) => readonly ts.ClassElement[] | undefined;
}

/**
 * (#10704) A checker whose types the flow finds. The flow of a large program can hold a gigabyte, and hardly anybody asks
 * for types once the program is lowered. Who does after `forgetTypes` waits for another flow, which may know less.
 */
export interface ForgetsTypes {
  readonly forgetTypes: () => void;
}
