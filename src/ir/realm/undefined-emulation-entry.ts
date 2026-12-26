// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9722) Which programs have the Test262 host's object that emulates `undefined`. The host's prelude stands before
 * every test, and its getter makes the object only where `typeof` says that the entry is a function
 * (`scripts/test262-fyi-runtime.js`): in a Script that names `IsHTMLDDA`. Elsewhere the `typeof` folds to
 * "undefined", and the program carries nothing of it.
 */
import { ts } from "../../ts-api.js";
import { EMULATES_UNDEFINED_ENTRY } from "../../shared/contracts/undefined-emulation.js";

/** The property of `$262` that holds the object. */
export const UNDEFINED_EMULATION = "IsHTMLDDA";
const readers = new WeakMap<ts.SourceFile, boolean>();

const isNamed = (node: ts.Node | undefined): boolean =>
  !!node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === UNDEFINED_EMULATION;

/**
 * A name of the property, other than the prelude's two: its getter, and its copy into another realm's `$262`
 * (`IsHTMLDDA: $262.IsHTMLDDA`). A key that the source computes is not seen.
 */
const namesObject = (node: ts.Node): boolean =>
  isNamed(node) &&
  !ts.isGetAccessor(node.parent) &&
  !ts.isPropertyAssignment(node.parent) &&
  !(ts.isPropertyAssignment(node.parent.parent) && isNamed(node.parent.parent.name));

function readsEmulatedUndefined(file: ts.SourceFile): boolean {
  let reads = readers.get(file);
  if (reads === undefined) {
    const visit = (node: ts.Node): boolean => namesObject(node) || (ts.forEachChild(node, visit) ?? false);
    reads = file.text.includes(UNDEFINED_EMULATION) && visit(file);
    readers.set(file, reads);
  }
  return reads;
}

/** Whether the program makes the object: it names the entry and the property. */
export const emulatesUndefined = (identifiers: ReadonlySet<string>, sourceFiles: readonly ts.SourceFile[]): boolean =>
  identifiers.has(EMULATES_UNDEFINED_ENTRY) && sourceFiles.some(readsEmulatedUndefined);

/** The `typeof` of an unbound `id` that names the entry. */
export const undefinedEmulationTypeof = (id: ts.Identifier): "function" | "undefined" | undefined =>
  id.text !== EMULATES_UNDEFINED_ENTRY
    ? undefined
    : readsEmulatedUndefined(id.getSourceFile())
      ? "function"
      : "undefined";
