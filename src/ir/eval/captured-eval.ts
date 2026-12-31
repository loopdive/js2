// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The name under which a program keeps the realm's `eval`, where the rewrite of a literal eval needs it. */
import { nodesOf } from "../../shared/syntax-nodes.js";
import { ts } from "../../ts-api.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** The name that holds the realm's `eval`. */
export const BUILT_IN_EVAL = `${WRITTEN_NAME_PREFIX}eval`;

/** What gives the first script to run the realm's `eval`. */
export const BUILT_IN_EVAL_CAPTURE = `const ${BUILT_IN_EVAL} = eval; `;

/** Whether the written `code` uses the realm's `eval`. */
export const asksForBuiltInEval = (code: string): boolean => code.includes(BUILT_IN_EVAL);

/** Whether `reference` is the `eval` that {@link BUILT_IN_EVAL_CAPTURE} reads. */
export const isBuiltInEvalCapture = ({ parent }: ts.Node): boolean =>
  ts.isVariableDeclaration(parent) && parent.name.getText() === BUILT_IN_EVAL;

/** The places in `source` that use the captured `eval` for more than to compare a callee with it. */
export const builtInEvalRuns = (source: ts.SourceFile): readonly ts.Node[] =>
  asksForBuiltInEval(source.text) ? nodesOf(source, isRun) : [];

function isRun(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) || node.text !== BUILT_IN_EVAL) return false;
  const { parent } = node;
  if (ts.isVariableDeclaration(parent)) return parent.name !== node;
  return !ts.isBinaryExpression(parent) || parent.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken;
}
