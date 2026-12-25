// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { STANDALONE_ABSENT_GLOBAL_NAMES } from "../../shared/contracts/provided-global-name.js";
import { ts } from "../../ts-api.js";
import { holdsGlobalObject, isGlobalObject } from "./demand.js";

/** `window.k`, `typeof window`: nothing that could give the program a variable or a property of the name. */
const onlyReads = (node: ts.Identifier): boolean =>
  (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) || ts.isTypeOfExpression(node.parent);

/**
 * (#9312) The global names a standalone realm lacks that `files` read a member of and never make: what they name on such
 * an object is nothing. Code that holds `globalThis` as a value may make a global of any name; the `this` of a sloppy
 * function, which most methods hold, counts only with the names the code spells.
 */
export function absentGlobals(files: readonly ts.SourceFile[]): ReadonlySet<string> {
  const absent = new Set(
    [...STANDALONE_ABSENT_GLOBAL_NAMES].filter((name) => files.some(({ text }) => text.includes(name))),
  );
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || (ts.isIdentifier(node) && !onlyReads(node))) absent.delete(node.text);
    if (absent.size > 0) ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return absent.size > 0 && files.some((file) => holdsGlobalObject(file, isGlobalObject)) ? new Set() : absent;
}
