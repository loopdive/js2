// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Who reads `new.target`, and who can receive one: the walk the legacy codegen and (#7844) the IR share, and which
 * source functions have [[Construct]].
 */
import { forEachChild, ts } from "../ts-api.js";
import { forEachOwnScopeUse } from "./body-references-own-this.js";
import { isClassConstructor } from "./class-syntax.js";

/** (#7844) The scope binding of a function's `new.target`, which an arrow inside it captures. */
export const NEW_TARGET = "new.target";

/**
 * The name of a meta property (`new.target`'s `target`): no read of a binding, though the checker may resolve it to
 * the enclosing function or class.
 */
export function isMetaPropertyName(identifier: ts.Identifier): boolean {
  return ts.isMetaProperty(identifier.parent);
}

/** A `new.target` meta property. */
export function isNewTargetMeta(node: ts.Node): boolean {
  return ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.NewKeyword && node.name.text === "target";
}

/** An `import.meta` meta property. */
export function isImportMeta(node: ts.Node): node is ts.MetaProperty {
  return ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword && node.name.text === "meta";
}

/** The same guest URL is used for static request discovery and the runtime meta object. */
export function importMetaURL(filename: string, evalModule = false): string {
  // Node appends the eval label to a directory URL, without encoding its brackets.
  if (evalModule) {
    const start = filename.lastIndexOf("/") + 1;
    return importMetaURL(filename.slice(0, start)) + filename.slice(start);
  }
  return "file://" + encodeURI(filename).replaceAll("#", "%23").replaceAll("?", "%3F");
}

const ownNewTargetCache = new WeakMap<ts.Node, boolean>();

/**
 * Whether `node` reads `new.target` in its own activation: arrows included (an arrow's `new.target` is its enclosing
 * function's), other functions and classes not, save the parts its code evaluates (computed names, heritage), the
 * boundary `this` has (`forEachOwnScopeUse`). Memoised: an arrow asks once per enclosing function.
 */
export function referencesOwnNewTarget(node: ts.Node): boolean {
  const cached = ownNewTargetCache.get(node);
  if (cached !== undefined) return cached;
  const children: ts.Node[] = [];
  forEachChild(node, (child) => void children.push(child));
  const found = forEachOwnScopeUse(children, isNewTargetMeta, () => true) === true;
  ownNewTargetCache.set(node, found);
  return found;
}

/**
 * (#7354 O2) A function declaration or expression with [[Construct]] (MakeConstructor in §10.2.9's callers): neither a
 * generator nor async.
 */
export function isFunctionConstructor(fn: ts.Node): fn is ts.FunctionDeclaration | ts.FunctionExpression {
  return (
    (ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) &&
    fn.asteriskToken === undefined &&
    !fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
  );
}

/**
 * (#7844) A function that observes `new.target`: it has [[Construct]] (a constructor function or a class constructor)
 * and reads `new.target` in its own activation. Any other function's `new.target` is `undefined` (§9.1.1.3: only
 * [[Construct]] binds one).
 */
export function isNewTargetObserver(
  fn: ts.Node,
): fn is ts.FunctionDeclaration | ts.FunctionExpression | ts.ConstructorDeclaration {
  return (isFunctionConstructor(fn) || isClassConstructor(fn)) && referencesOwnNewTarget(fn);
}
