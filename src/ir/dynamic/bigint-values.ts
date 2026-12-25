// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9179) Which values are no BigInt, and no object that may convert to one, whatever the program does elsewhere: the
 * syntax that makes them shows it, or they are read from a variable that only ever holds such values. A flag like
 * `const ASYNC = 4` is one, so `flags & ASYNC` answers a Number or throws, although `flags` may be anything.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { isAmbientDeclaration } from "../../shared/ambient-declarations.js";
import { annexBBlockFunctions, enclosingVarScope } from "../../shared/annexb-block-functions.js";
import { type IdentifierWrite, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { yieldsEitherOperand, yieldsRight } from "../analysis/carrier-expression.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import {
  appliedOperator,
  isNumberBinaryOperator,
  isToNumericPrefixOperator,
} from "../analysis/operand-admissibility.js";
import type { NamedVariableDeclaration } from "../modules/module-binding-script-var.js";

export interface BigIntSources {
  readonly oracle: TypeOracle;
  /** The stores into a variable other than its declaration's, or `undefined` when they are unknown. */
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  readonly solved: FixpointQuestions;
}

/** Expressions that give a primitive value which is no BigInt. */
const NO_BIGINT: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.DeleteExpression,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.TemplateExpression,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.TypeOfExpression,
  ts.SyntaxKind.VoidExpression,
]);

/** Whether a value may be a BigInt, or an object that converts to one. */
export function bigIntValues({ oracle, otherWrites, solved }: BigIntSources): (value: ts.Expression) => boolean {
  const mayBeBigInt = (value: ts.Expression): boolean => {
    const node = skipOuterExpressions(value);
    if (ts.isIdentifier(node)) {
      const declaration = oracle.aliasedValueDeclarationOf(node);
      return !declaration || !isNamedVariable(declaration) || takesFunctionOfBlock(node) || holdsBigInt(declaration);
    }
    if (yieldsRight(node)) return mayBeBigInt(node.right);
    if (yieldsEitherOperand(node)) return mayBeBigInt(node.right) || mayBeBigInt(node.left);
    if (ts.isConditionalExpression(node)) return mayBeBigInt(node.whenTrue) || mayBeBigInt(node.whenFalse);
    // `+`, `-` and the like answer a BigInt only for two of them, and any other operator answers a Boolean.
    if (ts.isBinaryExpression(node))
      return (
        isNumberBinaryOperator(appliedOperator(node.operatorToken.kind)) &&
        mayBeBigInt(node.right) &&
        mayBeBigInt(node.left)
      );
    if (ts.isPostfixUnaryExpression(node)) return mayBeBigInt(node.operand);
    if (ts.isPrefixUnaryExpression(node)) return isToNumericPrefixOperator(node.operator) && mayBeBigInt(node.operand);
    return !NO_BIGINT.has(node.kind);
  };
  /** A Number stays one in `++` and the like. */
  const storesBigInt = (write: IdentifierWrite): boolean =>
    write.kind === "value" ? mayBeBigInt(write.expr) : write.kind !== "numeric" && write.kind !== "key";
  const holdsBigInt = solved(
    (variable: NamedVariableDeclaration): boolean =>
      !storesAreSeen(variable) ||
      (variable.initializer !== undefined && mayBeBigInt(variable.initializer)) ||
      otherWrites(variable.name)?.some(storesBigInt) !== false,
  );
  return mayBeBigInt;
}

const isNamedVariable = (declaration: ts.Declaration): declaration is NamedVariableDeclaration =>
  ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name);

/**
 * Whether a function in a block is stored into a `var` of this name, in a scope around the read. The checker knows
 * neither the store nor, where the scope has no other declaration of the name, the variable: it finds an outer one.
 */
function takesFunctionOfBlock(name: ts.Identifier): boolean {
  for (let scope = enclosingVarScope(name); scope; scope = enclosingVarScope(scope))
    if (annexBBlockFunctions(scope).some((fn) => fn.writesVar && fn.declaration.name.text === name.text)) return true;
  return false;
}

/** Whether every value of the variable comes from its initializer, or from a write to its name in its own file. */
function storesAreSeen(variable: NamedVariableDeclaration): boolean {
  const { name, parent } = variable;
  if (isAmbientDeclaration(variable) || ts.isCatchClause(parent) || ts.isForOfStatement(parent.parent)) return false;
  if (parent.flags & ts.NodeFlags.Const) return true;
  const scope = enclosingVarScope(variable)!;
  // Other code stores into the variables that a script declares or a namespace exports, and `var arguments;` has the
  // object.
  return (ts.isSourceFile(scope) ? ts.isExternalModule(scope) : !ts.isModuleBlock(scope)) && name.text !== "arguments";
}
