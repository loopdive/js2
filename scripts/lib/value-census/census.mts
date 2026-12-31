// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The census of one compile: for each operation of the program that needs a type, what the finished code does
// there, what the answers of the analysis alone say, and whether today's facts state anything.
import { keyOfOperation, typedOperations } from "../../../src/compiler/typed-operations.ts";
import type { SealedFacts, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { ProgramObjects } from "../../../src/ir/classes/sealed-program.ts";
import { isAssignmentOperator, skipOuterExpressions } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";
import { type CodeProof, codeProofs, placeKey } from "./code-proofs.mts";
import type { ObservedCompile } from "./observe.mts";
import { placeAnswers, type Verdict } from "./place-answers.mts";

export interface CensusRow {
  /** File, line, column from 0, and end. */
  readonly place: string;
  readonly text: string;
  readonly kind: string;
  /** As the performance report counts today, and with its two counting errors mended (`code-proofs.mts`). */
  readonly reported: CodeProof;
  readonly code: CodeProof;
  readonly answer: Verdict;
  readonly why: string;
  /** Whether today's facts state something at the place: for all its runs, or only in a body for some calls. */
  readonly facts: "all" | "body" | "none";
}

export interface Census {
  readonly rows: readonly CensusRow[];
  /** How many constructors today's facts hold as structs, and whether the compile used the facts at all. */
  readonly structs?: number;
  readonly usesFacts?: boolean;
}

const { SyntaxKind } = ts;
const COMPARISONS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.InKeyword,
]);
const LOGICAL: ReadonlySet<ts.SyntaxKind> = new Set([SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken]);

const memberKind = (node: ts.Expression, what: string): string | undefined => {
  const inner = skipOuterExpressions(node);
  if (ts.isPropertyAccessExpression(inner)) return `property ${what}`;
  return ts.isElementAccessExpression(inner) ? `element ${what}` : undefined;
};

function binaryKind({ left, operatorToken: { kind } }: ts.BinaryExpression): string {
  if (isAssignmentOperator(kind)) return memberKind(left, "store") ?? "arithmetic";
  if (LOGICAL.has(kind)) return "condition";
  return COMPARISONS.has(kind) ? "comparison" : "arithmetic";
}

/** What the table groups the operations by. */
function kindOf(node: ts.Node): string {
  if (ts.isCallExpression(node)) return memberKind(node.expression, "call") ?? "call";
  if (ts.isNewExpression(node)) return "new";
  if (ts.isBinaryExpression(node)) return binaryKind(node);
  if (ts.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) return "condition";
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return "arithmetic";
  if (ts.isIfStatement(node) || ts.isIterationStatement(node, false) || ts.isConditionalExpression(node))
    return ts.isForOfStatement(node) || ts.isForInStatement(node) ? "iteration" : "condition";
  return (ts.isExpression(node) && memberKind(node, "read")) || "other";
}

/** The nodes that the facts of a view are keyed by, for an operation: itself, its target and its callee. */
function placesOf(node: ts.Node): readonly ts.Node[] {
  const target = ts.isBinaryExpression(node) ? node.left : ts.isCallExpression(node) ? node.expression : undefined;
  return target ? [node, target, skipOuterExpressions(target)] : [node];
}

const statesAt = (view: SealedView, node: ts.Node): boolean =>
  placesOf(node).some(
    (place) =>
      view.accesses.has(place) ||
      view.choices.has(place) ||
      view.indexed.has(place) ||
      view.constructions.has(place) ||
      view.keptReads.has(place) ||
      (ts.isCallExpression(place) && (view.calls.has(place) || view.mixedCalls.has(place))),
  );

function factsAt(facts: SealedFacts | undefined, node: ts.Node): CensusRow["facts"] {
  if (!facts) return "none";
  if (statesAt(facts, node)) return "all";
  return [...facts.bodies.values()].some((view) => statesAt(view, node)) ? "body" : "none";
}

/** `answers`: those of the analysis of the compile. */
export function censusOf(
  { types, facts }: ProgramObjects,
  program: ObservedCompile["program"],
  answers: Answers,
): Census {
  const operations = [...types.sources].flatMap((file) =>
    typedOperations(file).map((operation) => ({ ...operation, file, key: keyOfOperation(file, operation.node) })),
  );
  const places = new Set(operations.map(({ file, key }) => placeKey(file.fileName, key)));
  const proofAt = codeProofs(program, (file, key) => places.has(placeKey(file, key)));
  const answerAt = placeAnswers(types, answers);
  const rows = operations.map(({ node, operands, file, key }): CensusRow => {
    const place = placeKey(file.fileName, key);
    const { verdict, why } = answerAt(node, operands);
    const text = node.getText(file).replace(/\s+/g, " ").slice(0, 70);
    return { place, text, kind: kindOf(node), ...proofAt(place), answer: verdict, why, facts: factsAt(facts, node) };
  });
  return { rows, structs: facts?.constructors.length, usesFacts: facts?.areWorthStructs };
}
