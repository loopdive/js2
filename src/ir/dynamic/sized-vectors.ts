// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9393) `const a = new Array(n)`. As a vector it takes the memory of `n` numbers at once, which the realm's array does
 * not, and its holes are NaN. So the program has to go through all `n` places anyway, and it depends on the loop that
 * does whether a hole is left.
 */
import { outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { isFilledAtOnce, type SizedArray } from "../../shared/sized-arrays.js";
import { forEachChild, ts } from "../../ts-api.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import { stepOf } from "../analysis/update-step.js";
import { codeBehind } from "../arrays/array-length-proof.js";
import { jumpsTo } from "../control-flow/jumps.js";
import type { VectorIndexProgram, VectorIndexProof } from "./vector-index-proof.js";

export interface SizedVectorProgram
  extends Pick<VectorIndexProgram, "oracle" | "otherWrites">, Pick<VectorIndexProof, "isShortAfter"> {
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
  /** For how many elements the program has not stored yet a vector may take memory. */
  readonly mostAhead: number;
}

export interface SizedVectors {
  /** The array is short, or the program goes through all of its places. */
  readonly isWorthItsMemory: (array: SizedArray) => boolean;
  /** Each element is a number before anything reads one. */
  readonly startsWithoutHole: (array: SizedArray) => boolean;
}

/** `for (let counter = start; …; counter++)`, where nothing else stores into the counter. */
interface CountingLoop {
  readonly loop: ts.ForStatement;
  readonly counter: ts.VariableDeclaration;
  /** The counter starts at no more than that. */
  readonly start: number;
}

export function sizedVectors(program: SizedVectorProgram): SizedVectors {
  const { oracle, otherWrites, isShortAfter, mayBeMissing, mostAhead } = program;

  const names = (node: ts.Node, variable: ts.VariableDeclaration): boolean =>
    ts.isIdentifier(node) && oracle.variableDeclarationOf(node) === variable;
  const mentions = (node: ts.Node, variable: ts.VariableDeclaration): boolean =>
    names(node, variable) || forEachChild(node, (part) => mentions(part, variable)) === true;

  const countingLoop = (loop: ts.Node): CountingLoop | undefined => {
    if (!ts.isForStatement(loop) || !loop.initializer || !loop.incrementor || stepOf(loop.incrementor) !== 1)
      return undefined;
    const { initializer } = loop;
    const counter = ts.isVariableDeclarationList(initializer) ? initializer.declarations[0] : undefined;
    if (!counter?.initializer || !ts.isIdentifier(counter.name)) return undefined;
    const { operand } = loop.incrementor as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression;
    if (!names(skipOuterExpressions(operand), counter) || otherWrites(counter.name)?.length !== 1) return undefined;
    const start = staticIntegerRange({ oracle }, counter.initializer);
    return start && { loop, counter, start: start.max };
  };

  /** The loop stores a number into the element of its counter each time, and does nothing else with the array. */
  const fills = ({ loop, counter }: CountingLoop, array: ts.VariableDeclaration): boolean => {
    const isStore = (statement: ts.Statement): boolean => {
      if (!ts.isExpressionStatement(statement)) return false;
      const { expression } = statement;
      if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
        return false;
      const { left, right } = expression;
      return (
        ts.isElementAccessExpression(left) &&
        names(left.expression, array) &&
        names(left.argumentExpression, counter) &&
        !mentions(right, array) &&
        !mayBeMissing(right)
      );
    };
    const statements = ts.isBlock(loop.statement) ? loop.statement.statements : [loop.statement];
    return (
      statements.some(isStore) &&
      statements.every((statement) => isStore(statement) || !mentions(statement, array)) &&
      jumpsTo(loop, ts.SyntaxKind.ContinueStatement).length === 0
    );
  };

  /** The variable that starts as `array`, and that no code before it or outside its block sees. */
  const variableOf = (array: SizedArray): ts.VariableDeclaration | undefined => {
    const { parent } = outermostParenthesized(array);
    return ts.isVariableDeclaration(parent) && parent.parent.flags & ts.NodeFlags.BlockScoped ? parent : undefined;
  };
  const isFilledByLoop = (array: ts.VariableDeclaration): boolean => {
    const first = codeBehind(array).find((code) => mentions(code, array));
    const counted = first && countingLoop(first);
    return (
      counted !== undefined &&
      counted.start <= 0 &&
      fills(counted, array) &&
      isShortAfter(first!, array, counted.counter, 0)
    );
  };
  const isCountedThrough = (array: ts.VariableDeclaration): boolean =>
    codeBehind(array).some((code) => {
      const counted = countingLoop(code);
      return (
        counted !== undefined && counted.start <= mostAhead && isShortAfter(code, array, counted.counter, mostAhead)
      );
    });

  return {
    isWorthItsMemory: (array) => {
      if (isFilledAtOnce(array)) return true;
      const variable = variableOf(array);
      return (
        variable !== undefined && (isShortAfter(variable, variable, undefined, mostAhead) || isCountedThrough(variable))
      );
    },
    startsWithoutHole: (array) => {
      if (isFilledAtOnce(array)) return true;
      const variable = variableOf(array);
      return variable !== undefined && isFilledByLoop(variable);
    },
  };
}
