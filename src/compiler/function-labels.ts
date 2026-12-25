// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Labels of a sloppy Script's functions (Annex B.3.1): `a: b: function f() {}`. Such a function is one of the Script's
 * top-level functions (§8.2.10), and no code can jump to its labels, so it is the same Script without them.
 */
import { isStrictContext } from "../shared/is-strict-function.js";
import { ts } from "../ts-api.js";
import { TRIVIA } from "./for-head-parser-compat.js";

const LABELLED_FUNCTION = new RegExp(`:${TRIVIA}function\\b`);

/** `source`, a Script, with spaces in place of the labels of its top-level functions: every offset stays. */
export function maskFunctionLabels(source: string): string {
  if (!LABELLED_FUNCTION.test(source)) return source;
  const file = ts.createSourceFile("function-labels.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (isStrictContext(file, false)) return source;
  let masked = source;
  for (const statement of file.statements) {
    const start = statement.getStart();
    const end = labelledFunctionStart(statement);
    if (end !== undefined) masked = masked.slice(0, start) + blank(source.slice(start, end)) + masked.slice(end);
  }
  return masked;
}

const blank = (text: string): string => text.replace(/[^\r\n\u2028\u2029]/g, " ");

/** Where the function that `statement` labels starts; undefined where it labels none or is an early error. */
function labelledFunctionStart(statement: ts.Statement): number | undefined {
  const labels = new Set<string>();
  let labelled = statement;
  for (; ts.isLabeledStatement(labelled); labelled = labelled.statement) {
    // An escape may spell a reserved word.
    if (labels.has(labelled.label.text) || labelled.label.getText().includes("\\")) return undefined;
    labels.add(labelled.label.text);
  }
  const isPlainFunction = ts.isFunctionDeclaration(labelled) && !labelled.asteriskToken && !labelled.modifiers;
  return labels.size > 0 && isPlainFunction ? labelled.getStart() : undefined;
}
