// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Searches over a syntax tree. */
import { ts } from "../ts-api.js";

/** The nodes of `root` that `is` answers for, in source order, but none behind a node that `isApart`. */
export function nodesOf<T extends ts.Node>(
  root: ts.Node,
  is: (node: ts.Node) => node is T,
  isApart?: Test,
): readonly T[];
export function nodesOf(root: ts.Node, is: Test, isApart?: Test): readonly ts.Node[];
export function nodesOf(root: ts.Node, is: Test, isApart: Test = () => false): readonly ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (is(node)) found.push(node);
    if (!isApart(node)) ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

type Test = (node: ts.Node) => boolean;
