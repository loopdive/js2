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
const SYNTAX_ERROR = `${WRITTEN_NAME_PREFIX}SyntaxError`;
const CALLEE = `${WRITTEN_NAME_PREFIX}callee`;

/** A string that reaches the realm's `eval` as a value has no source there. */
export const ABORT = `${BUILT_IN}("")`;

/**
 * `inlined`, or the call of what the callee is instead. Where the text `declaresInCaller`, the caller has the `var`s of
 * the text whatever runs. Then the other call has no right scope, and the program aborts, as at every string that
 * reaches the realm's `eval` as a value.
 */
export function guardedEvalCall(call: ts.CallExpression, inlined: string, declaresInCaller: boolean): string {
  const args = call.arguments.map((argument) => argument.getText()).join(", ");
  const other = declaresInCaller ? ABORT : `${CALLEE}(${args})`;
  return `((${CALLEE}) => ${CALLEE} === ${BUILT_IN} ? ${inlined} : ${other})(${call.expression.getText()})`;
}

/** What runs in place of a text that `eval` or `Function` rejects (§19.2.1.1 step 11, §20.2.1.1.1), whatever it is. */
export const THROWN_SYNTAX_ERROR = `(() => { throw new ${SYNTAX_ERROR}("Invalid text of dynamic code"); })()`;

/** What gives the first script to run the realm's own functions that the `written` code names. */
export const builtInCaptures = (written: readonly string[]): string =>
  Object.entries({ [BUILT_IN]: "eval", [SYNTAX_ERROR]: "SyntaxError" })
    .filter(([name]) => written.some((code) => code.includes(name)))
    .map(([name, builtIn]) => `const ${name} = ${builtIn}; `)
    .join("");

/** `text`, a call expression, in place of `call`. */
export function callReplacement(call: ts.CallExpression | ts.NewExpression, text: string): TextEdit {
  const pos = call.getStart();
  // A `new` around a `new` would take the arguments of a bare call as its own.
  const written = ts.isNewExpression(call) ? `(${text})` : text;
  return { pos, end: call.end, text: inPlaceOfName(call, written) };
}

/**
 * The expression `text` in place of `node`, which starts with a name. Where a statement starts with that name, a line
 * break before it may end the last one, and a parenthesis would continue it.
 */
export const inPlaceOfName = (node: ts.Node, text: string): string =>
  ts.findAncestor(node, ts.isExpressionStatement)?.getStart() === node.getStart() ? `0, ${text}` : text;
