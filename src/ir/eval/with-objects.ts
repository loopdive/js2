// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Whether the objects of the `with` statements around a reference may give its name a binding (§9.1.1.2.1), so that
 * the name means a member of one of them and a call through it gets that object as `this` (§9.1.1.2.10).
 */
import {
  sourceMayWriteUnspelledOrdinaryMember,
  sourceWritesMemberNamed,
} from "../../shared/intrinsic-prototype-writes.js";
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { phase1PropertyName, setsLiteralPrototype } from "../../shared/property-key-fold.js";
import { enclosingWithStatements } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { bindingOf, resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { OBJECT_PROTOTYPE_KEYS } from "../program/builtin-prototype-keys.js";
import { stringsMayName, textMayName } from "./run-texts.js";

/**
 * Whether `name` at `node` means a binding past every `with` around it: the object of each is a plain one, made by an
 * object literal or `new Object()` (in place, or in a variable that nothing else stores into), whose prototype stays
 * `Object.prototype`, and neither has a member of that name.
 */
export function resolvesPastWiths(node: ts.Node, name: string): boolean {
  const withs = enclosingWithStatements(node);
  if (withs.length === 0) return true;
  const file = node.getSourceFile();
  return !mayBeMember(file, name) && !mayChangePrototype(file) && withs.every(isPlainObjectOf);
}

/**
 * Whether the object of `statement` is a plain one in place, or a variable that holds one: declared before the
 * statement (each question then stands earlier in the file than the last), and no code but its declaration stores into
 * a name of it.
 */
function isPlainObjectOf({ expression, pos }: ts.WithStatement): boolean {
  if (!ts.isIdentifier(expression)) return isPlainValue(expression);
  const binding = bindingOf(expression);
  if (!binding || !ts.isVariableDeclaration(binding) || !binding.initializer || binding.end > pos) return false;
  const file = expression.getSourceFile();
  return (
    isPlainValue(binding.initializer) &&
    resolvesPastWiths(expression, expression.text) &&
    !storesElsewhere(file, expression.text, binding) &&
    !stringsMayName(file, expression.text)
  );
}

/** Whether code of `node` other than `declaration` stores into a variable `name`, whichever one it means. */
const storesElsewhere = (node: ts.Node, name: string, declaration: ts.Node): boolean =>
  (node !== declaration && identifierWritesOf(node).some(({ target }) => target.text === name)) ||
  ts.forEachChild(node, (child) => storesElsewhere(child, name, declaration)) === true;

/** An object literal that sets no prototype, or `new Object()` of the realm's `Object`. */
function isPlainValue(expression: ts.Expression): boolean {
  if (ts.isObjectLiteralExpression(expression)) return !expression.properties.some(setsLiteralPrototype);
  if (!ts.isNewExpression(expression) || expression.arguments?.length) return false;
  const callee = expression.expression;
  return ts.isIdentifier(callee) && callee.text === "Object" && isRealmGlobal(callee);
}

/** Whether `name` means the global of the realm: the program declares, writes and runs no text of that name. */
const isRealmGlobal = (name: ts.Identifier): boolean =>
  !resolvesToSourceBinding(name) &&
  resolvesPastWiths(name, name.text) &&
  !sourceWritesMemberNamed(name.getSourceFile(), name.text) &&
  !stringsMayName(name.getSourceFile(), name.text);

/**
 * Whether a plain object may have a member `name`: `Object.prototype` has one, or the program gives some object one,
 * by a write, a definition, a literal or class member or a text it runs, or one under a name it does not spell.
 */
function mayBeMember(file: ts.SourceFile, name: string): boolean {
  const isMemberNamed = (node: ts.Node): boolean =>
    ((ts.isObjectLiteralElementLike(node) || ts.isClassElement(node)) &&
      node.name !== undefined &&
      phase1PropertyName(node.name) === name) ||
    ts.forEachChild(node, isMemberNamed) === true;
  return (
    OBJECT_PROTOTYPE_KEYS.has(name) ||
    sourceWritesMemberNamed(file, name) ||
    sourceMayWriteUnspelledOrdinaryMember(file) ||
    stringsMayName(file, name) ||
    isMemberNamed(file)
  );
}

/** Whether the program may give an object another prototype (`Object.setPrototypeOf`, `o.__proto__ = p`). */
const mayChangePrototype = (file: ts.SourceFile): boolean =>
  sourceWritesMemberNamed(file, "__proto__") || textMayName(file.text, "setPrototypeOf");
