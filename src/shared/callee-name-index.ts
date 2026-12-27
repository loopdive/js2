// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forEachChild, ts } from "../ts-api.js";
import { isNonReferenceName } from "./binding-writes.js";

const identifierIndexBySourceFile = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly ts.Identifier[]>>();

/** Every identifier occurrence in the file, bucketed by name in document order, built once per source file. */
export function identifierIndex(sourceFile: ts.SourceFile): ReadonlyMap<string, readonly ts.Identifier[]> {
  const cached = identifierIndexBySourceFile.get(sourceFile);
  if (cached) return cached;
  const index = new Map<string, ts.Identifier[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const bucket = index.get(node.text);
      if (bucket) bucket.push(node);
      else index.set(node.text, [node]);
    }
    forEachChild(node, visit);
  };
  forEachChild(sourceFile, visit);
  identifierIndexBySourceFile.set(sourceFile, index);
  return index;
}

/** The identifiers of `file` spelled `name` that refer to a binding, in document order. */
export function referencesTo(name: string, file: ts.SourceFile): readonly ts.Identifier[] {
  return (identifierIndex(file).get(name) ?? []).filter((identifier) => !isNonReferenceName(identifier));
}
