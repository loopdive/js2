// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A literal eval written into its caller where the callee may be another function: the program may replace the global
 * `eval`, or calls it under another name. The call reads its callee once (§13.3.6.1): where that is the realm's `eval`
 * the text runs, and otherwise the call is that of any other function (step 6.a), with the call's own arguments. The
 * realm's function is the value the global held before the program's first statement.
 */
import { ts } from "../../ts-api.js";
import type { TextEdit } from "../../shared/written-over-source.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const BUILT_IN = `${WRITTEN_NAME_PREFIX}eval`;
const CALLEE = `${WRITTEN_NAME_PREFIX}callee`;

/** `inlined`, or the call of what the callee is instead. */
export const guardedEvalCall = ({ expression, arguments: passed }: ts.CallExpression, inlined: string): string =>
  `((${CALLEE}) => ${CALLEE} === ${BUILT_IN} ? ${inlined} : ${CALLEE}(${passed
    .map((argument) => argument.getText())
    .join(", ")}))(${expression.getText()})`;

/** Whether the written `code` compares a callee with the realm's `eval`. */
export const asksForBuiltInEval = (code: string): boolean => code.includes(BUILT_IN);

/** What gives the first script to run the realm's `eval`. */
export const BUILT_IN_EVAL_CAPTURE = `const ${BUILT_IN} = eval; `;

/** `text`, a call expression, in place of `call`. */
export function callReplacement(call: ts.CallExpression | ts.NewExpression, text: string): TextEdit {
  const pos = call.getStart();
  // The call starts with a name, so a line break before it may end a statement. A parenthesis would continue it.
  const starts = ts.findAncestor(call, ts.isExpressionStatement)?.getStart() === pos;
  return { pos, end: call.end, text: starts ? `0, ${text}` : text };
}
