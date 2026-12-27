// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Labels, and those of a sloppy Script's functions (Annex B.3.1): `a: b: function f() {}`. Such a function is declared by the list
 * its labels stand in (§8.2.10), and no code can jump to its labels, so it is the same Script without them.
 */
import { blankText } from "./blank-text.js";
import { isStrictContext } from "./is-strict-function.js";
import { ts } from "../ts-api.js";
import { TRIVIA } from "./trivia-pattern.js";

/** The statement that the labels of `statement`, if it has any, stand before. */
export function unlabelled(statement: ts.Statement): ts.Statement {
  while (ts.isLabeledStatement(statement)) statement = statement.statement;
  return statement;
}

const LABELLED_FUNCTION = new RegExp(`:${TRIVIA}function\\b`);

/**
 * `source`, a Script, with spaces in place of the labels of its functions: every offset stays. The functions inside
 * others keep theirs where the texts of those have to stay (`keepsFunctionTexts`).
 */
export function maskFunctionLabels(source: string, keepsFunctionTexts: boolean): string {
  if (!LABELLED_FUNCTION.test(source)) return source;
  const file = ts.createSourceFile("function-labels.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let masked = source;
  const visit = (node: ts.Node): void => {
    const end = ts.isLabeledStatement(node) && isListed(node) ? labelledFunctionStart(node) : undefined;
    if (end !== undefined && !isStrictContext(node, false)) {
      const start = node.getStart();
      masked = masked.slice(0, start) + blankText(source.slice(start, end)) + masked.slice(end);
    }
    if (!keepsFunctionTexts || !ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  visit(file);
  return masked;
}

/** Whether `statement` stands in a list, where a function may be labelled: not as the body of a loop or an `if` arm. */
const isListed = ({ parent }: ts.Statement): boolean =>
  ts.isSourceFile(parent) || ts.isBlock(parent) || ts.isCaseOrDefaultClause(parent);

/** Where the function that `statement` labels starts; undefined where it labels none or is an early error. */
function labelledFunctionStart(statement: ts.Statement): number | undefined {
  const labels = new Set<string>();
  for (let outer = statement.parent; !ts.isFunctionLike(outer) && !ts.isSourceFile(outer); outer = outer.parent)
    if (ts.isLabeledStatement(outer)) labels.add(outer.label.text);
  let labelled = statement;
  for (; ts.isLabeledStatement(labelled); labelled = labelled.statement) {
    // An escape may spell a reserved word.
    if (labels.has(labelled.label.text) || labelled.label.getText().includes("\\")) return undefined;
    labels.add(labelled.label.text);
  }
  const isPlainFunction = ts.isFunctionDeclaration(labelled) && !labelled.asteriskToken && !labelled.modifiers;
  return labelled !== statement && isPlainFunction ? labelled.getStart() : undefined;
}
