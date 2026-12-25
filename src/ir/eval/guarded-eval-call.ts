// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A literal eval written into its caller where the callee may be another function: the program may replace the global
 * `eval`, or calls it under another name. The call reads its callee once (§13.3.6.1): where that is the realm's `eval`
 * the text runs, and otherwise the call is that of any other function (step 6.a), with the call's own arguments. The
 * realm's function is the value the global held before the program's first statement.
 */
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import type { TextEdit } from "../../shared/written-over-source.js";
import { isInWith } from "./literal-eval-site.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const BUILT_IN = `${WRITTEN_NAME_PREFIX}eval`;
const CALLEE = `${WRITTEN_NAME_PREFIX}callee`;

/**
 * `inlined`, or the call of what the callee is instead. Where the text `declaresInCaller`, the caller has the `var`s of
 * the text whatever runs. Then the other call has no right scope, and the program aborts, as at every string that
 * reaches the realm's `eval` as a value. The same where the object of a `with` may hold the callee, which its call then
 * gets as `this`.
 */
export function guardedEvalCall(call: ts.CallExpression, inlined: string, declaresInCaller: boolean): string {
  const args = call.arguments.map((argument) => argument.getText()).join(", ");
  const other = declaresInCaller || isInWith(call) ? `${BUILT_IN}("")` : `${CALLEE}(${args})`;
  return `((${CALLEE}) => ${CALLEE} === ${BUILT_IN} ? ${inlined} : ${other})(${call.expression.getText()})`;
}

/** Whether `name` is the callee that {@link guardedEvalCall} reads: it evaluates nothing, for its text is written. */
export function isGuardedCallee(name: ts.Identifier): boolean {
  const call = name.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== name) return false;
  const guard = skipOuterExpressions(call.expression);
  return ts.isArrowFunction(guard) && guard.parameters[0]?.name.getText() === CALLEE;
}

/** Whether the written `code` compares a callee with the realm's `eval`. */
export const asksForBuiltInEval = (code: string): boolean => code.includes(BUILT_IN);

/** What gives the first script to run the realm's `eval`. */
export const BUILT_IN_EVAL_CAPTURE = `const ${BUILT_IN} = eval; `;

/** `text`, a call expression, in place of `call`. */
export function callReplacement(call: ts.CallExpression | ts.NewExpression, text: string): TextEdit {
  const pos = call.getStart();
  // A `new` around a `new` would take the arguments of a bare call as its own.
  const written = ts.isNewExpression(call) ? `(${text})` : text;
  // The call starts with a name, so a line break before it may end a statement. A parenthesis would continue it.
  const starts = ts.findAncestor(call, ts.isExpressionStatement)?.getStart() === pos;
  return { pos, end: call.end, text: starts ? `0, ${written}` : written };
}
