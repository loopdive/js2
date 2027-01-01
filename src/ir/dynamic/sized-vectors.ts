// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9393) `const a = new Array(n)`. As a vector it takes the memory of `n` numbers at once, which the realm's array does
 * not, and its holes are NaN. So the program has to go through all `n` places anyway, and it depends on the loop that
 * does whether a hole is left.
 */
import { isStoreTarget, outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { isFilledAtOnce, type SizedArray } from "../../shared/sized-arrays.js";
import { forEachChild, ts } from "../../ts-api.js";
import { staticIntegerRange, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";
import { stepOf } from "../analysis/update-step.js";
import { codeBehind } from "../arrays/array-length-proof.js";
import { jumpsTo } from "../control-flow/jumps.js";
import type { VectorIndexProgram, VectorIndexProof } from "./vector-index-proof.js";

export interface SizedVectorProgram
  extends Pick<VectorIndexProgram, "oracle" | "otherWrites">, Pick<VectorIndexProof, "isShortAfter"> {
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
  readonly ranges: StaticIntegerRangeContext;
  /** For how many elements the program has not stored yet a vector may take memory. */
  readonly mostAhead: number;
}

export interface SizedVectors {
  /** The array is short, or a loop stores under each of its places, up to a call that throws. */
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

/** `array[index] = value` */
interface Store {
  readonly statement: ts.Statement;
  readonly index: ts.Expression;
  readonly value: ts.Expression;
}

export function sizedVectors(program: SizedVectorProgram): SizedVectors {
  const { oracle, ranges, otherWrites, isShortAfter, mayBeMissing, mostAhead } = program;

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
    const start = staticIntegerRange(ranges, counter.initializer);
    return start && { loop, counter, start: start.max };
  };

  /** `counter`, `counter + 1`, `counter - 1`: another place each time. */
  const isNextTo = (index: ts.Expression, counter: ts.VariableDeclaration): boolean => {
    if (!ts.isBinaryExpression(index)) return names(index, counter);
    const { left, operatorToken, right } = index;
    const isSum = [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(operatorToken.kind);
    return isSum && names(left, counter) && ts.isNumericLiteral(right);
  };
  /** `node` does more with the array than ask for its length. */
  const usesElements = (node: ts.Node, array: ts.VariableDeclaration): boolean => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "length" && names(node.expression, array))
      return isStoreTarget(node);
    return names(node, array) || forEachChild(node, (part) => usesElements(part, array)) === true;
  };
  /** The statements that store into the array each time the loop goes round. */
  const storesOf = ({ loop }: CountingLoop, array: ts.VariableDeclaration): readonly Store[] => {
    if (jumpsTo(loop, ts.SyntaxKind.ContinueStatement).length > 0) return [];
    return statementsOf(loop).flatMap((statement) => {
      if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return [];
      const { left: target, operatorToken, right: value } = statement.expression;
      const isStore = operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isElementAccessExpression(target);
      return isStore && names(target.expression, array) ? [{ statement, index: target.argumentExpression, value }] : [];
    });
  };
  /** The loop stores a number into the element of its counter each time, and nothing else in it uses an element. */
  const fills = (counted: CountingLoop, array: ts.VariableDeclaration): boolean => {
    const { loop, counter } = counted;
    const fill = storesOf(counted, array).find(({ index }) => names(index, counter));
    if (!fill || usesElements(fill.value, array) || mayBeMissing(fill.value)) return false;
    const others = [loop.initializer!, loop.condition, ...statementsOf(loop)].filter((part) => part !== fill.statement);
    return !others.some((part) => part !== undefined && usesElements(part, array));
  };

  /** The variable that starts as `array`, and that no code before it or outside its block sees. */
  const variableOf = (array: SizedArray): ts.VariableDeclaration | undefined => {
    const { parent } = outermostParenthesized(array);
    return ts.isVariableDeclaration(parent) && parent.parent.flags & ts.NodeFlags.BlockScoped ? parent : undefined;
  };
  const isFilledByLoop = (array: ts.VariableDeclaration): boolean => {
    const first = codeBehind(array).find((code) => mentions(code, array));
    const counted = first && countingLoop(first);
    if (!counted || counted.start > 0 || !fills(counted, array)) return false;
    return isShortAfter(counted.loop, array, counted.counter, 0);
  };
  const isCountedThrough = (array: ts.VariableDeclaration): boolean => {
    const behind = codeBehind(array);
    const end = behind.findIndex(leavesFunction);
    return (end < 0 ? behind : behind.slice(0, end)).some((code) => {
      const counted = countingLoop(code);
      if (!counted || counted.start > mostAhead) return false;
      const { loop, counter } = counted;
      return (
        storesOf(counted, array).some(({ index }) => isNextTo(index, counter)) &&
        isShortAfter(loop, array, counter, mostAhead)
      );
    });
  };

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

const statementsOf = ({ statement }: ts.ForStatement): readonly ts.Statement[] =>
  ts.isBlock(statement) ? statement.statements : [statement];

/** A statement in `node` may end the function, or go on behind a block around it. */
function leavesFunction(node: ts.Node): boolean {
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isBreakOrContinueStatement(node) && node.label) return true;
  return !ts.isFunctionLike(node) && forEachChild(node, leavesFunction) === true;
}
