// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9237) Locals that hold elements of an array the program fills with numbers computed from them:
 *
 *     const a = [];              const t = a[i];
 *     for (…) a.push(i);         a[i] = t + 1;
 *
 * TypeScript finds the type of `a`, which `a.length` asks for too, in what the function stores into it, and so asks for
 * the type of `t` while it looks for that of `a[i]`. It then gives up and answers `any` for both, where
 * `a[i] = a[i] + 1` has the type `number`. So a local that starts with something read out of such an array is declared to
 * be a number if every value it takes is one, computed from literals and from locals and arrays that hold nothing else.
 *
 * (#9377) `new Array(n).fill(0)` has the type `any[]`, whatever is stored into it, so the same proof declares the local
 * that holds it.
 */
import { bindingOf, namesakesOf } from "../ir/analysis/ast-scope.js";
import { isSizedArray } from "../shared/sized-arrays.js";
import { yieldsOperandOrSum, yieldsRight } from "../ir/analysis/carrier-expression.js";
import {
  isBitwiseOperator,
  isNumericArithmeticOperator,
  numberCompoundBinaryOperator,
} from "../ir/analysis/operand-admissibility.js";
import {
  hasDynamicScope,
  isNonReferenceName,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
  storedValue,
} from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";
import { declareType, isParsedAsJs } from "./js-variable-split.js";

/** Methods that store all of their arguments into the array, and hand it to no other code. */
const STORING_METHODS: ReadonlySet<string> = new Set(["push", "unshift", "fill"]);
/** Methods that store nothing new into it, and hand it to no other code. */
const READING_METHODS: ReadonlySet<string> = new Set([
  "includes",
  "indexOf",
  "join",
  "pop",
  "reverse",
  "shift",
  "slice",
  "sort",
]);

/** Methods that answer the array itself, under which other code may store into it. */
const ANSWERS_ITSELF: ReadonlySet<string> = new Set(["fill", "reverse", "sort"]);

/** A variable without a type of its own, and its first value. */
type Untyped = ts.VariableDeclaration & { readonly name: ts.Identifier; readonly initializer: ts.Expression };

/**
 * Declare the locals of the unchecked `file` whose type TypeScript would not find: in a JavaScript file only, where the
 * native lane does not hold a program to a declared type (`syntacticAnnotation`).
 */
export function declareElementLocals(file: ts.SourceFile): void {
  if (!isParsedAsJs(file)) return;
  const locals: Untyped[] = [];
  const visit = (node: ts.Node): void => {
    if (isUntyped(node) && (isAnyArray(node) || readsArray(node.initializer))) locals.push(node);
    forEachChild(node, visit);
  };
  visit(file);
  if (locals.length === 0 || hasDynamicScope(file)) return;
  const others = new Set<Untyped>();
  for (const local of locals.filter((candidate) => holdsNumbers(candidate, others)))
    declareType(local, elementsOf(local) ? "number[]" : "number");
}

/** TypeScript finds the type of an array literal's elements, but not of those a call stores. */
const isAnyArray = (variable: Untyped): boolean =>
  elementsOf(variable) !== undefined && !ts.isArrayLiteralExpression(skipOuterExpressions(variable.initializer));

function isUntyped(node: ts.Node | undefined): node is Untyped {
  return (
    node !== undefined &&
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.initializer !== undefined &&
    node.type === undefined
  );
}

/** Whether a local array may be asked for an element or its length. */
function readsArray(value: ts.Node): boolean {
  if (ts.isFunctionLike(value)) return false;
  if (ts.isIdentifier(value) && !isNonReferenceName(value)) return arrayOf(value) !== undefined;
  return forEachChild(value, readsArray) === true;
}

/** The local variable `value` names, if it starts as an array whose elements are in sight. */
function arrayOf(value: ts.Expression): Untyped | undefined {
  const name = skipOuterExpressions(value);
  const binding = ts.isIdentifier(name) ? bindingOf(name) : undefined;
  return isUntyped(binding) && elementsOf(binding) ? binding : undefined;
}

/** What the elements of an array are at first, and what the methods called on it right away store into it. */
const elementsOf = ({ initializer }: Untyped): readonly ts.Expression[] | undefined => elementsIn(initializer);

function elementsIn(value: ts.Expression): readonly ts.Expression[] | undefined {
  const node = skipOuterExpressions(value);
  if (ts.isArrayLiteralExpression(node)) return node.elements;
  if (isSizedArray(node)) return bindingOf(node.expression) === undefined ? [] : undefined;
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || ts.isOptionalChain(node))
    return undefined;
  const { name, expression: array } = node.expression;
  // `fill()` stores `undefined`.
  const isKnown = ANSWERS_ITSELF.has(name.text) && (name.text !== "fill" || node.arguments.length > 0);
  const elements = isKnown ? elementsIn(array) : undefined;
  return elements && [...elements, ...(name.text === "fill" ? node.arguments : [])];
}

/** Every value `local` ever holds is a number. `others` are the variables known to hold something else. */
function holdsNumbers(local: Untyped, others: Set<Untyped>): boolean {
  // What is asked about once more holds numbers, unless something else enters the cycle.
  const asked = new Set<Untyped>();
  const onlyHoldsNumbers = (variable: Untyped): boolean => {
    if (asked.has(variable)) return true;
    asked.add(variable);
    if (!others.has(variable) && storedIn(variable)?.every(isNumber) !== true) others.add(variable);
    return !others.has(variable);
  };
  const isNumber = (value: ts.Expression): boolean => {
    const node = skipOuterExpressions(value);
    if (ts.isNumericLiteral(node)) return true;
    if (ts.isIdentifier(node)) {
      const binding = bindingOf(node);
      return isUntyped(binding) ? !elementsOf(binding) && onlyHoldsNumbers(binding) : isDeclaredNumber(binding);
    }
    if (ts.isElementAccessExpression(node)) {
      const array = arrayOf(node.expression);
      return array !== undefined && onlyHoldsNumbers(array);
    }
    // (#9562) The last element or, like an element that is missing, none.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.arguments.length === 0) {
      const array = node.expression.name.text === "pop" ? arrayOf(node.expression.expression) : undefined;
      return array !== undefined && onlyHoldsNumbers(array);
    }
    if (ts.isPropertyAccessExpression(node))
      return node.name.text === "length" && arrayOf(node.expression) !== undefined;
    if (ts.isConditionalExpression(node)) return isNumber(node.whenTrue) && isNumber(node.whenFalse);
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      return node.operator !== ts.SyntaxKind.ExclamationToken && isNumber(node.operand);
    if (yieldsRight(node)) return isNumber(node.right);
    if (yieldsOperandOrSum(node)) return isNumber(node.left) && isNumber(node.right);
    // One number among the operands is enough: the operator converts the other one, or throws if that is a BigInt.
    return isArithmetic(node) && (isNumber(node.left) || isNumber(node.right));
  };
  return onlyHoldsNumbers(local);
}

function isDeclaredNumber(binding: ts.Node | undefined): boolean {
  if (!binding || !(ts.isParameter(binding) || ts.isVariableDeclaration(binding))) return false;
  const isOptional = ts.isParameter(binding) && binding.questionToken !== undefined;
  return binding.type?.kind === ts.SyntaxKind.NumberKeyword && !isOptional;
}

function isArithmetic(node: ts.Expression): node is ts.BinaryExpression {
  if (!ts.isBinaryExpression(node)) return false;
  const operator = numberCompoundBinaryOperator(node.operatorToken.kind) ?? node.operatorToken.kind;
  return isNumericArithmeticOperator(operator) || isBitwiseOperator(operator);
}

/** Every value `variable`, or the array that is its only value, is given; `undefined` if one is not in sight. */
function storedIn(variable: Untyped): readonly ts.Expression[] | undefined {
  const uses = namesakesOf(variable.name)?.filter(
    (use) => use !== variable.name && !isNonReferenceName(use) && bindingOf(use) === variable,
  );
  const elements = elementsOf(variable);
  const stored = uses?.map(elements ? storedByMember : storedByName);
  if (!stored || stored.includes(undefined)) return undefined;
  return [...(elements ?? [variable.initializer]), ...stored.flatMap((values) => values!)];
}

/** What a use of a variable stores into it. */
function storedByName(use: ts.Identifier): readonly ts.Expression[] | undefined {
  if (ts.isVariableDeclaration(use.parent) && use.parent.name === use) return undefined;
  return storedAt(use);
}

/** What a use of an array stores into it. */
function storedByMember(use: ts.Identifier): readonly ts.Expression[] | undefined {
  const array = outermostParenthesized(use);
  const member = array.parent;
  if (ts.isElementAccessExpression(member) && member.expression === array) {
    if (ts.isCallExpression(member.parent) && member.parent.expression === member) return undefined;
    return storedAt(member);
  }
  // (#9562) A loop over the elements.
  if (ts.isForOfStatement(member) && member.expression === array) return [];
  if (!ts.isPropertyAccessExpression(member)) return undefined;
  const method = member.name.text;
  if (method === "length") return [];
  const call = member.parent;
  if (!ts.isCallExpression(call) || call.expression !== member) return undefined;
  if (ANSWERS_ITSELF.has(method) && !ts.isExpressionStatement(call.parent)) return undefined;
  if (STORING_METHODS.has(method)) return call.arguments;
  return READING_METHODS.has(method) ? [] : undefined;
}

function storedAt(target: ts.Expression): readonly ts.Expression[] | undefined {
  if (!isStoreTarget(target)) return [];
  const value = storedValue(target);
  return value && [value];
}
