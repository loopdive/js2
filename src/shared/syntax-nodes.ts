// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Searches over a syntax tree. */
import { ts } from "../ts-api.js";

/** The nodes of `root` that `is` answers for, in source order, but none behind a node that `isApart`. */
export function nodesOf<T extends ts.Node = ts.Node>(
  root: ts.Node,
  is: ((node: ts.Node) => node is T) | ((node: ts.Node) => boolean),
  isApart: (node: ts.Node) => boolean = () => false,
): readonly T[] {
  const found: T[] = [];
  const visit = (node: ts.Node): void => {
    if (is(node)) found.push(node as T);
    if (!isApart(node)) ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}
