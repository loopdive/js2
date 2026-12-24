// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9099) Whether a local without an initializer always has a store before it is read, so that its `undefined` is
 * never seen. The walk follows the order of evaluation. After a statement that a jump can leave (a loop, `switch`,
 * `try`, a label) only the stores before it count, so what follows a jump inside it needs no care.
 */
import type ts from "typescript";
import { identifierValueSymbol } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";

export function isStoredBeforeRead(declaration: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const { name } = declaration;
  const fn = api.findAncestor(declaration, api.isFunctionLike) as ts.FunctionLikeDeclaration | undefined;
  if (!fn?.body || !api.isIdentifier(name)) return false;
  const symbol = checker.getSymbolAtLocation(name);
  const walk = new FirstStore(
    (node) => api.isIdentifier(node) && node.text === name.text && identifierValueSymbol(checker, node) === symbol,
  );
  walk.after(fn.body, false);
  return !walk.isReadFirst;
}

class FirstStore {
  isReadFirst = false;

  constructor(private readonly isName: (node: ts.Node) => boolean) {}

  /** Whether the name is stored once `node` has run, where `isStored` says so of the time before. */
  after(node: ts.Node, isStored: boolean): boolean {
    if (this.isName(node)) {
      this.isReadFirst ||= !isStored;
      return isStored;
    }
    // A function declaration can be called before the statements above it.
    if (api.isFunctionDeclaration(node)) return this.#apart(node, false) || isStored;
    if (runsInPart(node)) return this.#apart(node, isStored);
    if (api.isVariableDeclaration(node)) return this.#declared(node, isStored);
    if (api.isBinaryExpression(node)) return this.#operator(node, isStored);
    if (api.isIfStatement(node)) return this.#either(node.expression, node.thenStatement, node.elseStatement, isStored);
    if (api.isConditionalExpression(node)) return this.#either(node.condition, node.whenTrue, node.whenFalse, isStored);
    if (api.isForStatement(node)) return this.#for(node, isStored);
    return this.#inOrder(node, isStored) || isJump(node);
  }

  #inOrder(node: ts.Node, isStored: boolean): boolean {
    let isStoredNow = isStored;
    api.forEachChild(node, (child) => {
      isStoredNow = this.after(child, isStoredNow);
    });
    return isStoredNow;
  }

  /** No part of `node` relies on another, nor does what follows it. */
  #apart(node: ts.Node, isStored: boolean): boolean {
    api.forEachChild(node, (child) => {
      this.after(child, isStored);
    });
    return isStored;
  }

  #declared({ name, initializer }: ts.VariableDeclaration, isStored: boolean): boolean {
    const isStoredFirst = initializer ? this.after(initializer, isStored) : isStored;
    return this.isName(name) ? isStoredFirst || initializer !== undefined : this.after(name, isStoredFirst);
  }

  #operator({ left, operatorToken: { kind }, right }: ts.BinaryExpression, isStored: boolean): boolean {
    const isAssignment = kind === api.SyntaxKind.EqualsToken;
    if (isAssignment && this.isName(left)) {
      this.after(right, isStored);
      return true;
    }
    // A pattern stores in part, and so does the right side of an operator that may skip it.
    if (isAssignment && isPattern(left)) return this.after(right, this.#apart(left, isStored));
    const isStoredByLeft = this.after(left, isStored);
    const isStoredByRight = this.after(right, isStoredByLeft);
    return SKIPS_THE_RIGHT.has(kind) ? isStoredByLeft : isStoredByRight;
  }

  #either(condition: ts.Node, first: ts.Node, second: ts.Node | undefined, isStored: boolean): boolean {
    const isStoredBefore = this.after(condition, isStored);
    const isStoredByFirst = this.after(first, isStoredBefore);
    return (second ? this.after(second, isStoredBefore) : isStoredBefore) && isStoredByFirst;
  }

  #for({ initializer, condition, statement, incrementor }: ts.ForStatement, isStored: boolean): boolean {
    let isStoredBefore = initializer ? this.after(initializer, isStored) : isStored;
    if (condition) isStoredBefore = this.after(condition, isStoredBefore);
    this.after(statement, isStoredBefore);
    if (incrementor) this.after(incrementor, isStoredBefore);
    return isStoredBefore;
  }
}

const isPattern = (node: ts.Node): boolean => api.isArrayLiteralExpression(node) || api.isObjectLiteralExpression(node);

const isJump = (node: ts.Node): boolean =>
  api.isReturnStatement(node) || api.isThrowStatement(node) || api.isBreakOrContinueStatement(node);

/** What can run later, end early or run in part. */
const runsInPart = (node: ts.Node): boolean =>
  api.isFunctionLike(node) ||
  api.isClassLike(node) ||
  (api.isIterationStatement(node, false) && !api.isForStatement(node)) ||
  api.isSwitchStatement(node) ||
  api.isCaseBlock(node) ||
  api.isTryStatement(node) ||
  api.isLabeledStatement(node) ||
  api.isBindingElement(node) ||
  api.isOptionalChain(node);

const SKIPS_THE_RIGHT: ReadonlySet<ts.SyntaxKind> = new Set([
  api.SyntaxKind.AmpersandAmpersandToken,
  api.SyntaxKind.BarBarToken,
  api.SyntaxKind.QuestionQuestionToken,
  api.SyntaxKind.AmpersandAmpersandEqualsToken,
  api.SyntaxKind.BarBarEqualsToken,
  api.SyntaxKind.QuestionQuestionEqualsToken,
]);
