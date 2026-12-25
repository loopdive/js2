// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

/** (#9554) A primitive type that the compiler's own type flow finds. */
export type FoundType = "number" | "string" | "boolean" | "bigint" | "undefined" | "null";

/** What the flow finds in one file; `undefined` where it finds several types, an object, or nothing for certain. */
export interface FoundTypes {
  readonly ofValue: (expression: ts.Expression) => FoundType | undefined;
  /** What the variable holds from its initializer on: a read before that is another question. */
  readonly ofVariable: (declaration: ts.VariableDeclaration) => FoundType | undefined;
  readonly ofParameter: (declaration: ts.ParameterDeclaration) => FoundType | undefined;
  readonly ofResult: (fn: ts.SignatureDeclaration) => FoundType | undefined;
}
