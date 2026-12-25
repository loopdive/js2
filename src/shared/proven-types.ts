// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

/** (#9065) A type the compiler proves for a declaration that has no annotation; (#9173) `any` says that it may vary. */
export type ProvenType = "number" | "string" | "number[]" | "any" | ProvenTypedArray;

/** (#9091) The typed array with this constructor, which the realm has under that name. */
export interface ProvenTypedArray {
  readonly typedArray: string;
}

export interface ProvenDeclaration {
  /** A parameter, or a function for its result. */
  readonly declaration: ts.ParameterDeclaration | ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
  readonly type: ProvenType;
}
