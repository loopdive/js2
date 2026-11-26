// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7455) Every place a source file spells a name, indexed once per file: the identifiers and string literals
 * spelled `text`. The name-based binding questions in `binding-writes.ts` (binding sites, one binding site and no
 * write) read this index instead of each walking the file.
 */
import { forEachChild, ts } from "../ts-api.js";

const spellingIndexes = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly ts.Node[]>>();

/** Every identifier and string literal of `sourceFile` spelled `text`, in source order. */
export function nameSpellings(sourceFile: ts.SourceFile, text: string): readonly ts.Node[] {
  let index = spellingIndexes.get(sourceFile);
  if (index === undefined) {
    const built = new Map<string, ts.Node[]>();
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
        const found = built.get(node.text);
        if (found) found.push(node);
        else built.set(node.text, [node]);
      }
      forEachChild(node, visit);
    };
    forEachChild(sourceFile, visit);
    spellingIndexes.set(sourceFile, (index = built));
  }
  return index.get(text) ?? [];
}
