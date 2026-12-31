// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9660) The functions that only calculate: given Numbers they answer a Number, and no one can tell that they ran.
 *
 *     function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
 *
 * A loop on Numbers may call them without giving up what it knows about its arrays (`analysis/number-loops.ts`). The
 * rule names what such a function is written in; anything else makes it another function. What it calls has to be such a
 * function too, itself included: a call that never comes back answers nothing wrong, and neither does one that throws,
 * for a constant that is not there yet, since no loop with a handler around it is copied.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  assignedIdentifier,
  bindingIsUniqueAndNeverWritten,
  hasDynamicScope,
  isCommaExpression,
  skipOuterExpressions,
  updatedIdentifier,
} from "../../shared/binding-writes.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { ts } from "../../ts-api.js";
import { leastFixpoint } from "../analysis/least-fixpoint.js";
import type { AnswersNumber } from "../analysis/number-loops.js";
import {
  isEqualityOperator,
  isNumberBinaryOperator,
  isRelationalOperator,
  numberCompoundBinaryOperator,
} from "../analysis/operand-admissibility.js";
import { hasAsyncModifier } from "../async/promise-delay.js";
import { alwaysEndsIn } from "../control-flow/jumps.js";
import { realmMathPlan } from "../realm/realm-static-call.js";

type Kind = "number" | "boolean";

export interface NumberFunctionSources {
  readonly oracle: Pick<TypeOracle, "aliasedValueDeclarationOf">;
  /** A member of the global of this name is still the built-in one (`builtin-global-binding.ts`). */
  readonly foldsBuiltinMember: (name: ts.Identifier) => boolean;
}

/** Of a declaration called with `count` arguments. */
export type IsNumberFunction = (declaration: ts.Node, count: number) => boolean;

export function numberFunctions(sources: NumberFunctionSources): IsNumberFunction {
  const doesMore = leastFixpoint(
    (fn: ts.FunctionDeclaration) => !new FunctionBody(sources, isNumberFunction).answersNumber(fn),
  );
  const isNumberFunction: IsNumberFunction = (node, count) =>
    ts.isFunctionDeclaration(node) && node.parameters.length === count && !doesMore(node);
  return isNumberFunction;
}

/** `isNumberFunction` of the unit that a source function was lowered to. */
export const byUnit =
  (
    isNumberFunction: IsNumberFunction,
    { declarationOf }: { readonly declarationOf: (unit: IrUnitId) => ts.Node | undefined },
  ): AnswersNumber =>
  (unit, count) => {
    const declaration = declarationOf(unit);
    return declaration !== undefined && isNumberFunction(declaration, count);
  };

/** One function, read in the order it runs in. */
class FunctionBody {
  /** What the variables hold that are surely stored where the walk stands. */
  private variables = new Map<ts.Declaration, Kind>();

  constructor(
    private readonly sources: NumberFunctionSources,
    private readonly isNumberFunction: IsNumberFunction,
  ) {}

  answersNumber(fn: ts.FunctionDeclaration): boolean {
    const { parameters, body, asteriskToken } = fn;
    // A name may be a property of a `with` object, or a variable of evaluated code.
    if (hasDynamicScope(fn.getSourceFile())) return false;
    if (!body || asteriskToken || hasAsyncModifier(fn)) return false;
    for (const parameter of parameters) {
      if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken) return false;
      this.variables.set(parameter, "number");
    }
    return this.runs(body) && alwaysEndsIn(body, ts.isReturnStatement);
  }

  /** Whether `statement` only calculates. */
  private runs(statement: ts.Statement): boolean {
    if (ts.isBlock(statement)) return this.scoped(() => statement.statements.every((part) => this.runs(part)));
    if (ts.isReturnStatement(statement)) return this.isNumber(statement.expression);
    if (ts.isExpressionStatement(statement)) return this.kindOf(statement.expression) !== undefined;
    if (ts.isVariableStatement(statement)) return this.declares(statement.declarationList);
    if (ts.isIfStatement(statement))
      return (
        this.kindOf(statement.expression) !== undefined &&
        [statement.thenStatement, statement.elseStatement].every((arm) => !arm || this.scoped(() => this.runs(arm)))
      );
    if (ts.isWhileStatement(statement))
      return this.kindOf(statement.expression) !== undefined && this.scoped(() => this.runs(statement.statement));
    if (ts.isForStatement(statement)) return this.scoped(() => this.runsFor(statement));
    return (ts.isBreakStatement(statement) || ts.isContinueStatement(statement)) && !statement.label;
  }

  private runsFor({ initializer, condition, incrementor, statement }: ts.ForStatement): boolean {
    const starts =
      !initializer ||
      (ts.isVariableDeclarationList(initializer) ? this.declares(initializer) : this.kindOf(initializer) !== undefined);
    return (
      starts &&
      [condition, incrementor].every((part) => !part || this.kindOf(part) !== undefined) &&
      this.scoped(() => this.runs(statement))
    );
  }

  /** `walk`, behind which the variables it declares may not be stored. */
  private scoped(walk: () => boolean): boolean {
    const outer = this.variables;
    this.variables = new Map(outer);
    const answer = walk();
    this.variables = outer;
    return answer;
  }

  private declares({ declarations }: ts.VariableDeclarationList): boolean {
    return declarations.every(({ name, initializer }) => {
      const kind = initializer && this.kindOf(initializer);
      const variable = ts.isIdentifier(name) ? this.declarationOf(name) : undefined;
      if (!kind || !variable || (this.variables.get(variable) ?? kind) !== kind) return false;
      this.variables.set(variable, kind);
      return true;
    });
  }

  private isNumber(expression: ts.Expression | undefined): boolean {
    return expression !== undefined && this.kindOf(expression) === "number";
  }

  /** What `expression` answers, or `undefined` where it may be something else or do more than calculate. */
  private kindOf(expression: ts.Expression): Kind | undefined {
    const node = skipOuterExpressions(expression);
    if (ts.isNumericLiteral(node)) return "number";
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return "boolean";
    if (ts.isIdentifier(node)) return this.kindOfName(node);
    if (ts.isConditionalExpression(node))
      return this.kindOf(node.condition) && this.joined(node.whenTrue, node.whenFalse);
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return this.kindOfUnary(node);
    if (ts.isBinaryExpression(node)) return this.kindOfBinary(node);
    return ts.isCallExpression(node) && this.isNumberCall(node) ? "number" : undefined;
  }

  private kindOfName(name: ts.Identifier): Kind | undefined {
    const declaration = this.declarationOf(name);
    const kind = declaration && this.variables.get(declaration);
    if (kind || !declaration || !ts.isVariableDeclaration(declaration)) return kind;
    // A constant outside the function, once it is there: to read it before throws in every version of the loop.
    const { parent, initializer } = declaration;
    const isConstant = ts.isVariableDeclarationList(parent) && isConstantDeclarationList(parent);
    return isConstant && initializer && ts.isNumericLiteral(initializer) ? "number" : undefined;
  }

  private kindOfUnary(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): Kind | undefined {
    const operand = this.kindOf(node.operand);
    if (node.operator === ts.SyntaxKind.ExclamationToken) return operand && "boolean";
    const updates = node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken;
    if (updates && !(operand === "number" && this.isOwn(updatedIdentifier(node)))) return undefined;
    return operand && "number";
  }

  private kindOfBinary(node: ts.BinaryExpression): Kind | undefined {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken)
      return this.joined(node.left, node.right);
    const [left, right] = [this.kindOf(node.left), this.kindOf(node.right)];
    if (!left || !right) return undefined;
    if (isCommaExpression(node)) return right;
    if (isRelationalOperator(operator) || isEqualityOperator(operator)) return "boolean";
    if (isNumberBinaryOperator(operator)) return "number";
    const stored = numberCompoundBinaryOperator(operator)
      ? "number"
      : operator === ts.SyntaxKind.EqualsToken
        ? right
        : undefined;
    return stored === left && this.isOwn(assignedIdentifier(node)) ? stored : undefined;
  }

  private joined(one: ts.Expression, other: ts.Expression): Kind | undefined {
    const kind = this.kindOf(one);
    return this.kindOf(other) === kind ? kind : undefined;
  }

  private isNumberCall(call: ts.CallExpression): boolean {
    if (call.questionDotToken || !call.arguments.every((argument) => this.isNumber(argument))) return false;
    if (realmMathPlan(call, this.sources.foldsBuiltinMember)) return true;
    const callee = skipOuterExpressions(call.expression);
    const declaration = ts.isIdentifier(callee) ? this.declarationOf(callee) : undefined;
    return (
      declaration !== undefined &&
      isNeverReplaced(declaration) &&
      this.isNumberFunction(declaration, call.arguments.length)
    );
  }

  private isOwn(name: ts.Identifier | undefined): boolean {
    const declaration = name && this.declarationOf(name);
    return declaration !== undefined && this.variables.has(declaration);
  }

  private declarationOf(name: ts.Identifier): ts.Declaration | undefined {
    return this.sources.oracle.aliasedValueDeclarationOf(name);
  }
}

const isNeverReplaced = (fn: ts.Declaration): boolean =>
  ts.isFunctionDeclaration(fn) && fn.name !== undefined && bindingIsUniqueAndNeverWritten(fn.name, fn);
