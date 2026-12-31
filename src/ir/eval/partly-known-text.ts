// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * An eval text made of constants around one value that is known only at run time, in a place where the constants say
 * what the value may be: the body of a regular expression literal (`eval("/" + x + "/")`), or the inside of the comment
 * that the text starts with (`eval("//" + x + "\ny()")`).
 */
import { sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { bindsNameAt } from "./literal-eval-site.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

interface PartlyKnownText {
  readonly before: string;
  readonly value: ts.Expression;
  readonly after: string;
}

/** The text of `source`, a chain of `+`, where all but one of its operands are constant strings. */
function partlyKnown(source: ts.Expression): PartlyKnownText | undefined {
  const operands = operandsOf(source);
  const texts = operands.map((operand) => constantStringValue(operand));
  const unknown = texts.indexOf(undefined);
  if (unknown < 0 || texts.lastIndexOf(undefined) !== unknown || operands.length === 1) return undefined;
  return {
    before: texts.slice(0, unknown).join(""),
    value: operands[unknown]!,
    after: texts.slice(unknown + 1).join(""),
  };
}

const operandsOf = (source: ts.Expression): readonly ts.Expression[] => {
  const node = skipOuterExpressions(source);
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ? [...operandsOf(node.left), node.right]
    : [node];
};

const PIECE = `${WRITTEN_NAME_PREFIX}piece`;
const LINE_END = "\\n\\r\\u2028\\u2029";
const ESCAPED = `\\\\[^${LINE_END}]`;
/** A RegularExpressionBody (§12.9.5). */
const PATTERN = `/^(?!\\*)(?:[^/\\\\[${LINE_END}]|${ESCAPED}|\\[(?:[^\\]\\\\${LINE_END}]|${ESCAPED})*\\])+$/`;

/**
 * The run of the partly known text `source`: `run` gives that of a constant text, and any value that the place does not
 * allow goes to `otherwise`, an expression made of the whole text's. Undefined where the constants do not say the place.
 */
export function partlyKnownRun(
  source: ts.Expression,
  run: (text: string) => string | undefined,
  otherwise: (text: string) => string,
): string | undefined {
  const text = partlyKnown(source);
  if (!text || !readsBuiltins(source)) return undefined;
  const cases = isRegExpBody(text) ? [[`${PATTERN}.test(${PIECE})`, `new RegExp(${PIECE})`]] : commentRuns(text, run);
  if (!cases.length) return undefined;
  const whole = `${JSON.stringify(text.before)} + ${PIECE} + ${JSON.stringify(text.after)}`;
  const chain = cases.map(([test, result]) => `${test} ? ${result} : `).join("");
  return `((${PIECE}) => ${chain}${otherwise(whole)})("" + (${text.value.getText()}))`;
}

/** Whether the names that the cases use mean the realm's own functions at `source`. */
const readsBuiltins = (source: ts.Expression): boolean =>
  !isInWithBody(source, true) &&
  !bindsNameAt(source, "RegExp") &&
  !["RegExp", "exec", "test", "indexOf"].some((name) => sourceWritesMemberNamed(source.getSourceFile(), name));

/** The texts that {@link partlyKnownRun} may run for `source`; a regular expression names nothing. */
export function partlyKnownTexts(source: ts.Expression): readonly string[] {
  const text = partlyKnown(source);
  return text ? commentCases(text).map(([, constant]) => constant) : [];
}

const isRegExpBody = ({ before, after }: PartlyKnownText): boolean => before === "/" && after === "/";

/** What the value may be in the comment at the start of `text`, each with a constant text that runs the same; none elsewhere. */
function commentCases({ before, after }: PartlyKnownText): readonly (readonly [test: string, text: string])[] {
  const inside = `${before} ${after}`;
  if (/^\s*\/\*(?!.*\*\/)/s.test(before))
    return /\/\*.*\*$/s.test(before) || after.startsWith("/") ? [] : [[`${PIECE}.indexOf("*/") < 0`, inside]];
  if (!/^\s*\/\/.*$/.test(before)) return [];
  return [
    [`!/[${LINE_END}]/.test(${PIECE})`, inside],
    [`${PIECE}.length === 1`, `${before}\n${after}`],
  ];
}

function commentRuns(
  text: PartlyKnownText,
  run: (text: string) => string | undefined,
): readonly (readonly [string, string])[] {
  const runs = commentCases(text).map(([test, constant]) => [test, run(constant)] as const);
  return runs.every((made): made is readonly [string, string] => made[1] !== undefined) ? runs : [];
}
