// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8496) Which operands of the String methods that construct a RegExp from an argument that is none (§22.1.3.13,
 * .19) are RegExps the source spells. Only a program with another operand needs the run-time pattern compiler there.
 */
import { isBindingSiteName, isNonReferenceName, stripParens } from "../../shared/binding-writes.js";
import {
  DESCRIPTOR_READ,
  DESCRIPTORS_READ,
  DYNAMIC_CODE_NAMES,
  isObservedConstructor,
} from "../../shared/intrinsic-prototype-writes.js";
import { ts } from "../../ts-api.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";

/** The String methods that construct a RegExp from an argument that is none. */
export const REGEXP_STRING_METHODS: ReadonlySet<string> = new Set(["match", "search", "matchAll"]);

/** The initializer of the `const` an identifier names, `undefined` for any other binding (`TypeOracle`). */
export type ConstInitializerOf = (id: ts.Identifier) => ts.Expression | undefined;

/** Whether `operand` is a RegExp literal, or a `const` that holds one: its read before the literal's throws. */
function isRegExpOperand(operand: ts.Expression | undefined, constInitializerOf: ConstInitializerOf): boolean {
  if (operand === undefined) return false;
  const value = stripParens(operand);
  const literal = ts.isIdentifier(value) ? constInitializerOf(value) : value;
  return literal !== undefined && ts.isRegularExpressionLiteral(stripParens(literal));
}

/**
 * Names under which a program reaches a method that no text of it spells: code from text, also through a function's
 * `constructor`, and reads by reflection.
 */
const UNSPELLED_READS: ReadonlySet<string> = new Set([
  ...DYNAMIC_CODE_NAMES,
  "Reflect",
  DESCRIPTOR_READ,
  DESCRIPTORS_READ,
  "constructor",
]);

/** What the question asks of the program beside its text. */
export interface ProgramReads {
  readonly constInitializerOf: ConstInitializerOf;
  /** Whether a read by a key that is no literal may evaluate it to `name`. */
  readonly mayReadComputedKey: (name: string) => boolean;
}

/** Whether `id` is the key a pattern or an object literal reads or writes in the form `{ x }`, or `x` in `{ x: y }`. */
function isPropertyKey(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === id;
  if (!ts.isBindingElement(parent)) return false;
  return (
    parent.propertyName === id ||
    (!parent.propertyName && ts.isObjectBindingPattern(parent.parent) && parent.name === id)
  );
}

/** Whether `node` names a variable the source declares, at its declaration or where it is read, and no member. */
const namesVariable = (node: ts.Node): boolean =>
  ts.isIdentifier(node) &&
  !isPropertyKey(node) &&
  (isBindingSiteName(node) || (!isNonReferenceName(node) && resolvesToSourceBinding(node)));

/**
 * Whether every occurrence of {@link REGEXP_STRING_METHODS}' names in the program is the callee of a call `s.match(re)`
 * or `s["match"](re)` whose first argument is a RegExp ({@link isRegExpOperand}), or the name of a variable, and the
 * program shows none of the other ways to them: {@link UNSPELLED_READS}, spelled or as a computed key, a computed key
 * of their own names, or `with`. It is no proof. A way this scan does not see, such as `Object.values` of a
 * String.prototype whose methods were made enumerable, hands a pattern to a call without the compiler, which stops
 * there by name (`regexpMatchOrSearch`).
 */
export function onlyRegExpPatterns(
  sourceFiles: readonly ts.SourceFile[],
  { constInitializerOf, mayReadComputedKey }: ProgramReads,
): boolean {
  const callsWithRegExp = (name: ts.Node): boolean => {
    const access = name.parent;
    const callee =
      (ts.isPropertyAccessExpression(access) && access.name === name) ||
      (ts.isElementAccessExpression(access) && access.argumentExpression === name);
    const call = access.parent;
    return (
      callee &&
      ts.isCallExpression(call) &&
      call.expression === access &&
      isRegExpOperand(call.arguments[0], constInitializerOf)
    );
  };
  const admitted = (node: ts.Node): boolean => {
    if (ts.isWithStatement(node)) return false;
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
      if (UNSPELLED_READS.has(node.text)) return isObservedConstructor(node);
      if (REGEXP_STRING_METHODS.has(node.text)) return callsWithRegExp(node) || namesVariable(node);
    }
    return !ts.forEachChild(node, (child) => !admitted(child));
  };
  return ![...REGEXP_STRING_METHODS, ...UNSPELLED_READS].some(mayReadComputedKey) && sourceFiles.every(admitted);
}
