// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

/** (#9554) What the compiler's own type flow finds a value to be: one primitive type, a function, or some other object. */
export type FoundType = "number" | "string" | "boolean" | "bigint" | "undefined" | "null" | "function" | "object";

/**
 * What the flow finds in one file; `undefined` where a value has several of these types, or nothing is certain. An
 * element, a variable that starts with a value or an element, and what a function answers of them may also turn out
 * `undefined`: who relies on them asks for that.
 */
export interface FoundTypes {
  readonly ofValue: (expression: ts.Expression) => FoundType | undefined;
  readonly ofDeclaration: (declaration: ts.VariableDeclaration | ts.ParameterDeclaration) => FoundType | undefined;
  readonly ofResult: (fn: ts.SignatureDeclaration) => FoundType | undefined;
}
