// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Who reads `new.target`, and who can receive one: the walk the legacy codegen and (#7844) the IR share, and which
 * source functions have [[Construct]].
 */
import { forEachChild, ts } from "../ts-api.js";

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

/**
 * Whether `node` reads `new.target` in its own activation: arrows included (an arrow's `new.target` is its enclosing
 * function's), other functions and classes not.
 */
export function referencesOwnNewTarget(node: ts.Node): boolean {
  const known = ownNewTargetReads.get(node);
  if (known !== undefined) return known;
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (isNewTargetMeta(n)) {
      found = true;
      return;
    }
    if ((ts.isFunctionLike(n) && !ts.isArrowFunction(n)) || ts.isClassLike(n)) return;
    forEachChild(n, visit);
  };
  forEachChild(node, visit);
  ownNewTargetReads.set(node, found);
  return found;
}

/** Each node's {@link referencesOwnNewTarget} answer: a program asks it of a function from several places. */
const ownNewTargetReads = new WeakMap<ts.Node, boolean>();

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
  return (isFunctionConstructor(fn) || ts.isConstructorDeclaration(fn)) && referencesOwnNewTarget(fn);
}
