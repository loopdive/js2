// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A function's type in LLVM's text.

import type { Signature, ValueType } from "./decode-module.js";
import { LLVM_TYPES } from "./llvm-constants.js";

export function resultType({ results }: Signature): string {
  if (results.length === 0) return "void";
  return results.length === 1 ? LLVM_TYPES[results[0]!] : `{ ${results.map((type) => LLVM_TYPES[type]).join(", ")} }`;
}

export const parameters = ({ params }: Signature): string =>
  params.map((type, i) => `${LLVM_TYPES[type]} %p${i}`).join(", ");

/** A function that LLVM's text calls and does not define. */
export const declaration = (convention: string, result: string, name: string, signature: Signature): string =>
  `declare ${convention} ${result} ${name}(${parameters(signature)}) nounwind`;

/** Values of these types, as a call gives them. */
export const typed = (types: readonly ValueType[], values: readonly string[]): string =>
  types.map((type, i) => `${LLVM_TYPES[type]} ${values[i]}`).join(", ");
