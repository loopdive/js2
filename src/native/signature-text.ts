// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A function's type in LLVM's text.

import type { Signature, ValueType } from "./decode-module.js";
import { LLVM_TYPES } from "./llvm-constants.js";

export function resultType({ results }: Signature): string {
  if (results.length === 0) return "void";
  return results.length === 1 ? LLVM_TYPES[results[0]!] : `{ ${results.map((type) => LLVM_TYPES[type]).join(", ")} }`;
}

export function parameters({ params }: Signature): string {
  return params.map((type, i) => `${LLVM_TYPES[type]} %p${i}`).join(", ");
}

/** Values of these types, as a call gives them. */
export function typed(types: readonly ValueType[], values: readonly string[]): string {
  return types.map((type, i) => `${LLVM_TYPES[type]} ${values[i]}`).join(", ");
}
