// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The completion value of an eval text (§14, UpdateEmpty) as a variable of the function that runs it: each expression
 * statement stores its value, and a statement that never completes empty stores `undefined` before it runs. A `finally`
 * block that completes normally leaves the value its `try` had.
 */
import type { ParsedEvalScript } from "../../frontend/eval/script.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { applyEdits, insertion, type TextEdit } from "../../shared/written-over-source.js";
import type { DeclarationEdits } from "./eval-declaration-edits.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const COMPLETION = `${WRITTEN_NAME_PREFIX}completion`;

/** Whether the text is one or more expression statements. */
export const holdsOnlyExpressions = ({ statements }: ParsedEvalScript): boolean =>
  statements.length > 0 && statements.every(ts.isExpressionStatement);

/**
 * (#8042) Whether a Script of `statements` completes with undefined whatever runs: no expression statement lies
 * outside a nested function, and every other statement's completion is empty or undefined (§14 UpdateEmpty).
 */
export function completesWithUndefined(statements: readonly ts.Statement[]): boolean {
  return !statements.some(holdsExpressionStatement);
}

function holdsExpressionStatement(node: ts.Node): boolean {
  if (ts.isExpressionStatement(node)) return true;
  return !ts.isFunctionLike(node) && ts.forEachChild(node, holdsExpressionStatement) === true;
}

/** The body that runs the text's statements with `declarations` made, returning their completion where it is `used`. */
export function completionEdits(script: ParsedEvalScript, used: boolean, declarations: DeclarationEdits): string {
  const { sourceFile, statements } = script;
  const isDirective = (statement: ts.Statement) =>
    ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
  const first = statements.findIndex((statement) => !isDirective(statement));
  const count = first < 0 ? statements.length : first;
  const start = count > 0 ? statements[count - 1]!.end : (statements[0]?.pos ?? sourceFile.text.length);
  const directives = statements
    .slice(0, count)
    .map((s) => (s as ts.ExpressionStatement).expression.getText(sourceFile));
  const edits = [...declarations.edits];
  if (used) for (const statement of statements.slice(count)) recordCompletion(statement, sourceFile, edits);
  // A hashbang comment is one only at the start of a script.
  const body = applyEdits(sourceFile.text.replace(/^#!/, "//"), edits.concat({ pos: 0, end: start, text: "" }));
  const prologue = directives.map((text) => `${text};`).join(" ") + declarations.hoisted.join(" ");
  return used
    ? `${prologue} let ${COMPLETION} = ${directives.at(-1) ?? "void 0"};${body}\nreturn ${COMPLETION};`
    : `${prologue}${body}`;
}

/** Statements whose completion is never empty: they yield undefined where no statement in them has a value. */
const neverEmpty = (statement: ts.Statement): boolean =>
  ts.isIterationStatement(statement, false) ||
  ts.isIfStatement(statement) ||
  ts.isSwitchStatement(statement) ||
  ts.isTryStatement(statement) ||
  ts.isWithStatement(statement);

function recordCompletion(node: ts.Node, sourceFile: ts.SourceFile, edits: TextEdit[]): void {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
  if (ts.isExpressionStatement(node)) {
    const { expression } = node;
    const inner = skipOuterExpressions(expression);
    // An anonymous function takes the name of the variable it is stored in.
    const named = ts.isFunctionExpression(inner) || ts.isArrowFunction(inner) || ts.isClassExpression(inner);
    edits.push(insertion(expression.getStart(sourceFile), `${COMPLETION} = (${named ? "0, " : ""}`));
    edits.push({ pos: expression.end, end: node.end, text: "\n);" });
    return;
  }
  let labelled = node;
  while (ts.isLabeledStatement(labelled)) labelled = labelled.statement;
  const stored = !ts.isLabeledStatement(node.parent) && neverEmpty(labelled as ts.Statement);
  if (stored) edits.push(insertion(node.getStart(sourceFile), `{ ${COMPLETION} = void 0; `));
  // A `catch` starts anew: the value its `try` had when it threw is gone.
  if (ts.isCatchClause(node)) edits.push(insertion(node.block.getStart(sourceFile) + 1, ` ${COMPLETION} = void 0; `));
  const finallyBlock = ts.isTryStatement(node) ? node.finallyBlock : undefined;
  const open = finallyBlock && finallyBlock.getStart(sourceFile) + 1;
  const saved = `${COMPLETION}_${open}`;
  if (open) edits.push(insertion(open, ` let ${saved} = ${COMPLETION}; ${COMPLETION} = void 0; `));
  ts.forEachChild(node, (child) => recordCompletion(child, sourceFile, edits));
  // The block's last statement may end without a semicolon.
  if (finallyBlock) edits.push(insertion(finallyBlock.end - 1, `; ${COMPLETION} = ${saved}; `));
  if (stored) edits.push(insertion(node.end, " }"));
}
