// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8666) Which code surely completes normally: it leaves no block and throws nothing, so that what stands behind it
 * runs as well. The rule names what does, since most of the language may not: a call and a getter run any code, an
 * operator asks an object for its value (`valueOf`), `in` wants an object, a pattern and a spread want an iterator.
 *
 * `isPureNonAliasingPushValue` and `isPureDenseFillRhs` answer something else about the one value of a loop: whether it
 * may see the array while it fills. They let pass what throws: an operand that only claims to be a number, a name that
 * holds no value yet.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { isConstantDeclarationList, isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import {
  isEqualityOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import { isPrimitiveLiteral } from "../objects/descriptor-literal.js";
import { isMemberRead } from "./proven-numbers.js";

export interface ProvenValues {
  readonly oracle: Pick<TypeOracle, "valueDeclarationOf">;
  /** A number vector, whose elements and `length` no user code sees. */
  readonly isVector: (expression: ts.Expression) => boolean;
  /** The value is a number, whatever its static type claims. */
  readonly isNumber: (value: ts.Expression) => boolean;
  /** The fixpoint that answers both. */
  readonly solved: FixpointQuestions;
}

/** The rule, which reads each statement of a block or of the module once, however many vectors and names ask for it. */
export function normalCompletion({ oracle, isVector, isNumber, solved }: ProvenValues): (code: ts.Node) => boolean {
  const completes = (node: ts.Node): boolean => {
    if (ts.isExpression(node)) return evaluates(skipOuterExpressions(node));
    if (ts.isVariableStatement(node)) return completes(node.declarationList);
    if (ts.isVariableDeclaration(node))
      return ts.isIdentifier(node.name) && (node.initializer === undefined || completes(node.initializer));
    if (RUNS_NOTHING.has(node.kind)) return true;
    return (
      RUNS_ITS_PARTS.has(node.kind) && !isResource(node) && forEachChild(node, (part) => !completes(part)) !== true
    );
  };
  const evaluates = (node: ts.Expression): boolean => {
    if (isPrimitiveLiteral(node) || ts.isFunctionLike(node)) return true;
    if (ts.isIdentifier(node)) return isReadable(node);
    if (isMemberRead(node))
      return (
        isSureVector(node.expression) && (ts.isPropertyAccessExpression(node) || completes(node.argumentExpression))
      );
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(completes);
    if (ts.isConditionalExpression(node)) return [node.condition, node.whenTrue, node.whenFalse].every(completes);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
      return completes(node.operand);
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      return isOperand(node.operand) && (!isStoreTarget(node.operand) || isWritable(node.operand));
    if (ts.isBinaryExpression(node)) return combines(node);
    const called = vectorMethodCall(node);
    return (
      called?.method.effect === "appends" && isSureVector(called.receiver) && called.call.arguments.every(completes)
    );
  };
  const combines = ({ left, operatorToken: { kind: operator }, right }: ts.BinaryExpression): boolean => {
    if (isStoreTarget(left) && !isWritable(left)) return false;
    if (TAKES_ANY_VALUE.has(operator)) return completes(left) && completes(right);
    const takesNumbers =
      operator === ts.SyntaxKind.PlusToken ||
      isEqualityOperator(operator) ||
      isNumericReaderOperator(operator) ||
      isNumberCompoundAssignOperator(operator);
    return takesNumbers && isOperand(left) && isOperand(right);
  };
  /** The vector is there, and not made by a callback that may throw (`b.map(f)`). */
  const isSureVector = (receiver: ts.Expression): boolean => isVector(receiver) && completes(receiver);
  /** A store into it is allowed: an element of a vector, a parameter or a variable that is no `const`. */
  const isWritable = (target: ts.Expression): boolean => {
    const node = skipOuterExpressions(target);
    if (ts.isElementAccessExpression(node)) return true;
    const declaration = ts.isIdentifier(node) ? oracle.valueDeclarationOf(node) : undefined;
    if (declaration === undefined) return false;
    if (ts.isParameter(declaration)) return true;
    const list = declaration.parent;
    return ts.isVariableDeclarationList(list) && !isConstantDeclarationList(list);
  };
  /** An operator converts it to a number without asking it. */
  const isOperand = (value: ts.Expression): boolean => isNumber(value) && completes(value);
  /**
   * The name is declared in this file and holds a value. from-ast refuses a function that reads a function's `let` too
   * early. A module's holds one unless code before the end of its declaration calls the function that reads it; where
   * that code itself reads it too early, the program ends.
   */
  const isReadable = (name: ts.Identifier): boolean => {
    const declaration = oracle.valueDeclarationOf(name);
    const source = name.getSourceFile();
    if (declaration?.getSourceFile() !== source || ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient)
      return false;
    if (enclosingFunction(declaration) || !enclosingFunction(name) || isVarName(declaration)) return true;
    return !mayEndBehind(ts.findAncestor(declaration, (node) => node.parent === source) as ts.Statement);
  };
  const mayNotComplete = solved((code: ts.Node): boolean => !completes(code));
  /** The module may end before the code behind its `statement` runs. */
  const mayEndBehind = solved((statement: ts.Statement): boolean => {
    const { statements } = statement.getSourceFile();
    const before = statements[statements.indexOf(statement) - 1];
    return mayNotComplete(statement) || (before !== undefined && mayEndBehind(before));
  });
  return (code) => !mayNotComplete(code);
}

const RUNS_NOTHING: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EmptyStatement,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
]);

const RUNS_ITS_PARTS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.Block,
  ts.SyntaxKind.ExpressionStatement,
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.VariableDeclarationList,
]);

/** The operators that convert no operand, or only to its truth. */
const TAKES_ANY_VALUE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.CommaToken,
]);

/** `using x = v` wants a value that can be disposed of, and calls it at the end of the block. */
function isResource(node: ts.Node): boolean {
  return ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) !== 0;
}

function isVarName({ parent }: ts.Declaration): boolean {
  return ts.isVariableDeclarationList(parent) && isVarDeclarationList(parent);
}
