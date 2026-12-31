// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) What the proof of an index (`analysis/index-bounds/`) knows about the variables and vectors of a function. */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  type IdentifierWrite,
  isPlainAssignmentTarget,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { Change } from "../analysis/index-bounds/changes.js";
import { GREATEST_LENGTH, type Length, type Quantity, ZERO } from "../analysis/index-bounds/claims.js";
import { type IndexProof, indexProof } from "../analysis/index-bounds/proof.js";
import type { IntegerRange } from "../analysis/integer-range.js";
import { isNumberCompoundAssignOperator } from "../analysis/operand-admissibility.js";
import { staticIntegerRange, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";
import { leastPushes } from "../arrays/array-length-proof.js";
import { stepOf } from "../analysis/update-step.js";
import { isSizedArray } from "../../shared/sized-arrays.js";
import { sameVector, vectorMethodCall } from "../arrays/vector-methods.js";
import { type CallsInSight, passedArguments } from "../functions/calls-in-sight.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";

/** The variable that is initialized with a new vector, or with one that a function answers, or (#9302) a parameter. */
export type VectorOrigin = Length["declaration"];

export interface VectorIndexProgram {
  readonly oracle: Pick<TypeOracle, "valueDeclarationOf" | "variableDeclarationOf">;
  readonly ranges: StaticIntegerRangeContext;
  /** The declaration that the vector comes from, if there is one. */
  readonly allocationOf: (vector: ts.Expression) => VectorOrigin | undefined;
  /** (#9302) Another function, or another name in this one, may lengthen the vector. None shortens it. */
  readonly isShared: (vector: ts.Expression) => boolean;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** (#9562) The range of an integer that is an element of a vector. */
  readonly elementRange: (read: ts.Expression) => IntegerRange | undefined;
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
  /** The functions all of whose calls the source spells. */
  readonly calls: () => CallsInSight;
}

export interface VectorIndexProof {
  /** The index of `access` is an integer, not negative and at most the vector's length and `slack` more. */
  readonly isWithin: (access: ts.ElementAccessExpression, slack: number) => boolean;
  /** (#9562) The value, computed where `vector` is in scope, is an integer and not negative. */
  readonly isNatural: (value: ts.Expression, vector: ts.Expression) => boolean;
  /** It is an integer from 0 to `most`. */
  readonly isUpTo: (access: ts.ElementAccessExpression, most: number) => boolean;
  /**
   * (#9393) Whenever `code` has completed normally, the vector that `allocation` declares has at most `slack` elements
   * more than the number in `counter`, or than none.
   */
  readonly isShortAfter: (
    code: ts.Node,
    allocation: ts.VariableDeclaration,
    counter: ts.VariableDeclaration | undefined,
    slack: number,
  ) => boolean;
}

export function vectorIndexProof(program: VectorIndexProgram): VectorIndexProof {
  const { oracle, ranges, allocationOf, isShared, isNumber, otherWrites, isPristineGlobal, calls, elementRange } =
    program;
  const variables = new Map<ts.Declaration, Quantity>();
  const lengths = new Map<ts.Declaration, Length>();
  const changes = new Map<Quantity, readonly Change[] | undefined>();

  const variable = (declaration: ts.Declaration): Quantity => {
    if (!variables.has(declaration)) variables.set(declaration, { kind: "variable", declaration });
    return variables.get(declaration)!;
  };
  const quantityOf = (node: ts.Expression): Quantity | undefined => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "length") {
      return lengthOf(node.expression);
    }
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = oracle.variableDeclarationOf(node) ?? oracle.valueDeclarationOf(node);
    const isVariable = declaration && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration));
    return isVariable && isNumber(node) ? variable(declaration) : undefined;
  };

  const changesOfVariable = (declaration: ts.Declaration): readonly Change[] | undefined => {
    const { name } = declaration as ts.VariableDeclaration | ts.ParameterDeclaration;
    const writes = ts.isIdentifier(name) ? otherWrites(name) : undefined;
    const home = enclosingFunction(declaration);
    if (!writes || writes.some(({ target }) => enclosingFunction(target) !== home)) return undefined;
    const written = writes.map(changeOfWrite);
    return ts.isVariableDeclaration(declaration) ? [changeOfDeclaration(declaration), ...written] : written;
  };
  const changesOfLength = (allocation: VectorOrigin): readonly Change[] | undefined => {
    const found: Change[] = ts.isParameter(allocation)
      ? []
      : [{ node: allocation, ...sizeOf(allocation.initializer!) }];
    const growsElsewhere = isShared(allocation.name as ts.Identifier);
    const isVector = (vector: ts.Expression): boolean => allocationOf(vector) === allocation;
    const visit = (node: ts.Node): void => {
      if (ts.isElementAccessExpression(node) && isStoreTarget(node)) {
        const store = outermostParenthesized(node).parent;
        if (isVector(node.expression)) found.push({ node: store, kind: "stores", index: node.argumentExpression });
        else if (growsElsewhere) found.push({ node: store, ...GROWS });
      }
      const called = vectorMethodCall(node);
      if (called && RESIZES.has(called.method.effect) && isVector(called.receiver))
        found.push({ node, ...RESIZES.get(called.method.effect)! });
      else if (growsElsewhere && ts.isCallOrNewExpression(node)) found.push({ node, ...GROWS });
      forEachChild(node, visit);
    };
    visit(enclosingFunction(allocation)!);
    return found;
  };

  const leastGrowth = (loop: ts.IterationStatement, { declaration: allocation }: Length): number => {
    const isReceiver = (vector: ts.Expression): boolean => allocationOf(vector) === allocation;
    return leastPushes(ranges, { isReceiver }, [loop]);
  };

  const proof: IndexProof = indexProof({
    leastGrowth,
    quantityOf: (expression) => quantityOf(skipOuterExpressions(expression)),
    rangeOf: (expression) => staticIntegerRange(ranges, expression) ?? elementRange(expression),
    mathMethodOf: ({ expression }) => {
      if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)) return undefined;
      return expression.expression.text === "Math" && isPristineGlobal(expression.expression)
        ? expression.name.text
        : undefined;
    },
    argumentsOf: (declaration) => (ts.isParameter(declaration) ? passedArguments(declaration, calls()) : undefined),
    usesOf: ({ declaration }) => enclosingFunction(declaration)!,
    changesOf: (changed) => {
      if (!("declaration" in changed)) return [];
      if (!changes.has(changed))
        changes.set(
          changed,
          changed.kind === "length" ? changesOfLength(changed.declaration) : changesOfVariable(changed.declaration),
        );
      return changes.get(changed);
    },
  });
  const lengthOf = (array: ts.Expression): Length | undefined => {
    const allocation = allocationOf(array);
    return allocation && lengthBehind(allocation);
  };
  const lengthBehind = (declaration: Length["declaration"]): Length => {
    if (!lengths.has(declaration)) lengths.set(declaration, { kind: "length", declaration });
    return lengths.get(declaration)!;
  };
  return {
    isWithin: (access, slack) => {
      const length = lengthOf(access.expression);
      return length !== undefined && proof.isWithin(access, length, length, slack);
    },
    isUpTo: (access, most) => {
      const length = lengthOf(access.expression);
      return length !== undefined && proof.isWithin(access, length, ZERO, most);
    },
    isNatural: (value, vector) => {
      const length = lengthOf(vector);
      return length !== undefined && proof.isNatural(value, length);
    },
    isShortAfter: (code, allocation, counter, slack) =>
      proof.isShortAfter(code, lengthBehind(allocation), counter ? variable(counter) : ZERO, slack),
  };
}

type Resize = Pick<Change & { kind: "resizes" }, "kind" | "least" | "most">;

/** Code out of sight adds any number of elements. */
const GROWS: Resize = { kind: "resizes", least: 0, most: GREATEST_LENGTH };

const RESIZES: ReadonlyMap<string, Resize> = new Map([
  ["appends", { kind: "resizes", least: 1, most: 1 }],
  ["shrinks", { kind: "resizes", least: -1, most: 0 }],
]);

/** How many elements the array has that `value`, a literal or a call, makes. */
function sizeOf(
  value: ts.Expression,
):
  | Pick<Change & { kind: "allocates" }, "kind" | "least" | "most">
  | Pick<Change & { kind: "measures" }, "kind" | "size"> {
  const node = sameVector(value);
  if (isSizedArray(node)) return { kind: "measures", size: node.arguments![0]! };
  const count = ts.isArrayLiteralExpression(node) ? node.elements.length : undefined;
  return { kind: "allocates", least: count ?? 0, most: count ?? GREATEST_LENGTH };
}

function changeOfDeclaration(node: ts.VariableDeclaration): Change {
  return node.initializer ? { node, kind: "value", value: node.initializer } : { node, kind: "unknown" };
}

function changeOfWrite({ target }: IdentifierWrite): Change {
  const user = outermostParenthesized(target).parent;
  const step = stepOf(user);
  if (step !== undefined) return { node: user, kind: "step", by: step };
  if (ts.isVariableDeclaration(user)) return changeOfDeclaration(user);
  if (ts.isBinaryExpression(user) && isPlainAssignmentTarget(target))
    return { node: user, kind: "value", value: user.right };
  if (ts.isBinaryExpression(user) && isNumberCompoundAssignOperator(user.operatorToken.kind))
    return { node: user, kind: "value", value: user };
  return { node: target, kind: "unknown" };
}
