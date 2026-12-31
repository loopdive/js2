// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Parts of a program that the translation makes out of others. */

const DERIVED = new WeakMap<object, object>();

/**
 * What `make` answers for `node`, which has only one such part. It is the same one in every translation of the program:
 * what these find out about a program is kept by its parts.
 */
export function derived<From extends object, To extends object>(node: From, make: (node: From) => To): To {
  const found = DERIVED.get(node) ?? make(node);
  DERIVED.set(node, found);
  return found as To;
}
