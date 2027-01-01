// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168, #9177, #9298) What a name in the source stands for, for names whose value the host may have. */
import { isModuleObject } from "../node/commonjs/cjs-module-loader.js";
import { asksOnlyTruth } from "../ir/analysis/condition-position.js";
import { foldAmbientTypeofComparison } from "../ir/realm/ambient-typeof.js";
import { globalMember } from "../node/library/global-object.js";
import { hasFallback } from "../node/library/module-names.js";
import { outermostParenthesized, skipOuterExpressions } from "../shared/binding-writes.js";
import { isLabelName, isPropertyKeyName } from "../shared/identifier-positions.js";
import { ts } from "../ts-api.js";

/** Whether `name` stands in a type such as `typeof fetch`. */
function isInTypeQuery(name: ts.Identifier): boolean {
  let { parent }: ts.Node = name;
  while (ts.isQualifiedName(parent)) parent = parent.parent;
  return ts.isTypeQueryNode(parent);
}

/** What the identifier reads, or nothing where it only names a type, a member or a declaration. */
export function valueSymbol(name: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | "none" | undefined {
  const { parent } = name;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  if (ts.isPropertyAccessExpression(parent) && parent.name === name) {
    const object = skipOuterExpressions(parent.expression);
    return ts.isIdentifier(object) && object.text === "globalThis" ? undefined : "none";
  }
  if ((parent as Partial<ts.NamedDeclaration>).name === name || ts.isPartOfTypeNode(name) || isInTypeQuery(name))
    return "none";
  // (#9770) Of the key in `({ top: p }) => p` the checker answers the variable of that name.
  if (isPropertyKeyName(name) || isLabelName(name)) return "none";
  const symbol = checker.getSymbolAtLocation(name);
  // A function may bear the name of an imported type: then the name is the function.
  const isAlias = symbol && symbol.flags & ts.SymbolFlags.Alias && !(symbol.flags & ts.SymbolFlags.Value);
  return isAlias ? checker.getAliasedSymbol(symbol) : symbol;
}

const SHORT_CIRCUITS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
]);

const GLOBAL_OBJECT: ReadonlySet<string> = new Set(["globalThis"]);

/** `typeof Deno`, or `globalThis.Deno`, which is undefined where there is none. */
const asksFor = (node: ts.Node, name: string): boolean =>
  (ts.isTypeOfExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) ||
  globalMember(node, GLOBAL_OBJECT) === name ||
  ts.forEachChild(node, (child) => asksFor(child, name)) === true;

/** The answer of `typeof name` that every run has: `name` is the global object or what a CommonJS module gets. */
const typeofInEveryRun = (name: ts.Identifier, checker: ts.TypeChecker): string | undefined =>
  (name.text === "globalThis" && !checker.getSymbolAtLocation(name)?.declarations?.length) ||
  isModuleObject(name, checker)
    ? "object"
    : undefined;

/** Whether a question such as `typeof exports === "object"` has the answer yes in every run. */
function alwaysHolds(question: ts.Expression, checker: ts.TypeChecker): boolean {
  const asked = skipOuterExpressions(question);
  return ts.isBinaryExpression(asked) && asked.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ? alwaysHolds(asked.left, checker) && alwaysHolds(asked.right, checker)
    : foldAmbientTypeofComparison(asked, (name) => typeofInEveryRun(name, checker)) === true;
}

/** Whether no run gets to `node`: the last part of a bundle's `typeof exports === "object" ? … : factory(self)`. */
const isNeverReached = (node: ts.Node, checker: ts.TypeChecker): boolean =>
  ts.isConditionalExpression(node.parent) &&
  node.parent.whenFalse === node &&
  alwaysHolds(node.parent.condition, checker);

/** Whether an `if` in front of the statement asks for `name` and leaves. */
function followsGuard(statement: ts.Node, name: string): boolean {
  const { parent } = statement;
  if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) return false;
  const leaves = (branch: ts.Statement): boolean => {
    const last = ts.isBlock(branch) ? branch.statements.at(-1) : branch;
    return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last));
  };
  return parent.statements
    .slice(0, parent.statements.indexOf(statement as ts.Statement))
    .some((before) => ts.isIfStatement(before) && leaves(before.thenStatement) && asksFor(before.expression, name));
}

/**
 * (#9699) `try { return localStorage; } catch …` asks for the global as `typeof` does: the program has an answer for the
 * case that there is none, and nothing in the `try` uses it.
 */
const isTried = ({ parent: statement }: ts.Identifier): boolean =>
  ts.isReturnStatement(statement) &&
  ts.isTryStatement(statement.parent.parent) &&
  statement.parent.parent.tryBlock === statement.parent &&
  statement.parent.parent.catchClause !== undefined;

/**
 * (#10057) Whether `name` stands in `globalThis.Buffer = globalThis.Buffer || Own`, as the global that is written or as the
 * one that is asked for: the program has an answer for the case that there is none.
 */
function hasOwnAnswer({ parent: access, text }: ts.Identifier): boolean {
  const { parent } = access;
  const assignment = hasFallback(parent) && parent.left === access ? parent.parent : parent;
  return (
    ts.isBinaryExpression(assignment) &&
    assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    hasFallback(assignment.right) &&
    [assignment.left, assignment.right.left].every((side) => globalMember(side, GLOBAL_OBJECT) === text)
  );
}

/** The expression that decides whether `parent` gets to its other parts, or nothing where all of them run. */
const questionOf = (parent: ts.Node): ts.Expression | undefined => {
  if (ts.isIfStatement(parent)) return parent.expression;
  if (ts.isConditionalExpression(parent)) return parent.condition;
  return ts.isBinaryExpression(parent) && SHORT_CIRCUITS.has(parent.operatorToken.kind) ? parent.left : undefined;
};

/** (#10188) Whether `name` stands in `globalThis.Deno ? … : …`, `!globalThis.Deno`, `globalThis.Deno || …` or `globalThis.Deno?.args`. */
function isQuestion({ parent: access, text }: ts.Identifier): boolean {
  if (globalMember(access, GLOBAL_OBJECT) !== text) return false;
  const question = outermostParenthesized(access as ts.Expression);
  const { parent } = question;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))
    return parent.expression === question && parent.questionDotToken !== undefined;
  return asksOnlyTruth(question) || questionOf(parent) === question;
}

/** Whether `name` is only asked for, read where a question decided, or never read: the program runs without it. */
export function isGuarded(name: ts.Identifier, checker: ts.TypeChecker): boolean {
  if (ts.isTypeOfExpression(name.parent) || isTried(name) || hasOwnAnswer(name) || isQuestion(name)) return true;
  for (let node: ts.Node = name; node.parent; node = node.parent) {
    const { parent } = node;
    const question = questionOf(parent);
    if (question && question !== node && asksFor(question, name.text)) return true;
    if (isNeverReached(node, checker) || followsGuard(node, name.text)) return true;
  }
  return false;
}

/** Whether every global object has `name` from `Object.prototype`, as `toString`, which the DOM's types declare too. */
export const isInheritedGlobal = (name: string): boolean => name in Object.prototype;
