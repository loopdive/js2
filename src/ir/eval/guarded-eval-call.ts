// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A literal eval written into its caller where the callee may be another function: the program may replace the global
 * `eval`, or calls it under another name. The call reads its callee once (§13.3.6.1): where that is the realm's `eval`
 * the text runs, and otherwise the call is that of any other function (step 6.a), with the call's own arguments. The
 * realm's function is the value the global held before the program's first statement.
 */
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { insertion, type TextEdit } from "../../shared/written-over-source.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { UNKNOWN_REALM_CODE } from "../program/dynamic-realm-code.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** The name that holds the realm's `eval`. */
export const BUILT_IN_EVAL = `${WRITTEN_NAME_PREFIX}eval`;
/** The name that a guarded call reads its callee into. */
export const CALLEE = `${WRITTEN_NAME_PREFIX}callee`;

/** The end of the program, at a text without code. */
export const ABORT = `${UNKNOWN_REALM_CODE}()`;

/**
 * `inlined`, or the call of what the callee is instead. Where the text `declaresInCaller`, the caller has the `var`s of
 * the text whatever runs. Then the other call has no right scope, and the program ends ({@link ABORT}). The same where
 * the object of a `with` may hold the callee, which its call then gets as `this`.
 */
export const guardedEvalCall = (call: ts.CallExpression, inlined: string, declaresInCaller: boolean): string =>
  guardedCall(
    call,
    [{ builtIn: BUILT_IN_EVAL, inlined }],
    declaresInCaller || isInWithBody(call, true) ? ABORT : undefined,
  );

/** The code `inlined` that a call runs where its callee is the realm's function that the name `builtIn` holds. */
interface GuardedArm {
  readonly builtIn: string;
  readonly inlined: string;
}

/** The arm of the function the callee is, and `other`, or the call itself, where it is none of theirs. */
export function guardedCall(
  call: ts.CallExpression | ts.NewExpression,
  arms: readonly GuardedArm[],
  other?: string,
): string {
  const args = (call.arguments ?? []).map((argument) => argument.getText()).join(", ");
  const ownCall = `${ts.isNewExpression(call) ? "new " : ""}${CALLEE}(${args})`;
  const guarded = arms.map(({ builtIn, inlined }) => `${CALLEE} === ${builtIn} ? ${inlined} : `).join("");
  return `((${CALLEE}) => ${guarded}${other ?? ownCall})(${call.expression.getText()})`;
}

/** The edits that make `call`, whose arguments stay, abort where its callee is the realm's `eval`. */
export const abortsAtBuiltIn = ({ expression, arguments: args, end }: ts.CallExpression): TextEdit[] => [
  {
    pos: expression.getStart(),
    end: args.pos,
    text: inPlaceOfName(expression, `((${CALLEE}) => ${CALLEE} === ${BUILT_IN_EVAL} ? ${ABORT} : ${CALLEE}(`),
  },
  insertion(end, `)(${expression.getText()})`),
];

/** Whether `name` is the callee that {@link guardedEvalCall} reads: it evaluates nothing, for its text is written. */
export function isGuardedCallee(name: ts.Identifier): boolean {
  const call = name.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== name) return false;
  const guard = skipOuterExpressions(call.expression);
  return ts.isArrowFunction(guard) && guard.parameters[0]?.name.getText() === CALLEE;
}

/** Whether the written `code` compares a callee with the realm's `eval`. */
export const asksForBuiltInEval = (code: string): boolean => code.includes(BUILT_IN_EVAL);

/** What gives the first script to run the realm's `eval`. */
export const BUILT_IN_EVAL_CAPTURE = `const ${BUILT_IN_EVAL} = eval; `;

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
