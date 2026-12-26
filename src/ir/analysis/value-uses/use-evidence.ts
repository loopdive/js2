// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What a method, an operator or a built-in function tells of the kind of value that it works with.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { ValueUses } from "./value-uses.js";

const words = (text: string): ReadonlySet<string> => new Set(text.split(" "));

export const STRING_METHODS = words(
  "charCodeAt charAt codePointAt endsWith localeCompare match matchAll normalize padEnd padStart repeat replace " +
    "replaceAll search split startsWith substr substring toLowerCase toUpperCase trim trimEnd trimStart",
);
export const ARRAY_METHODS = words(
  "copyWithin every fill filter find findIndex findLast findLastIndex flat flatMap forEach join map pop push reduce " +
    "reduceRight reverse shift some sort splice unshift",
);
export const SEQUENCE_METHODS = words("at concat includes indexOf lastIndexOf slice");
/** Those that call a function with an element first. */
export const WITH_ELEMENT = words("every filter find findIndex findLast findLastIndex flatMap forEach map some");
/** Those that give an element. */
export const GIVES_ELEMENT = words("at find findLast pop shift");
/** Those that give another list with the same elements. */
export const GIVES_LIST = words("concat filter reverse slice sort splice");
export const NUMBER_METHODS = words("toExponential toFixed toPrecision");

/** Those that give another value of the same kind. */
export const GIVES_SAME = words("fill filter reverse slice sort subarray");

/** What a typed array has and a list does not. */
export const OF_TYPED_ARRAY = words("subarray byteOffset BYTES_PER_ELEMENT");

export const DATE_METHOD =
  /^(?:[gs]et(?:UTC)?(?:Time|FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)|getTimezoneOffset|toISOString)$/;

const { SyntaxKind } = api;
export const ARITHMETIC: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.SlashToken,
  SyntaxKind.PercentToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
  SyntaxKind.CaretToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.PercentEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
  SyntaxKind.AmpersandEqualsToken,
  SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken,
  SyntaxKind.LessThanLessThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
]);
/** Those that take a number apart into bits, or put it together. */
export const BITWISE: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  SyntaxKind.AmpersandEqualsToken,
  SyntaxKind.BarEqualsToken,
]);
export const ADDITION: ReadonlySet<ts.SyntaxKind> = new Set([SyntaxKind.PlusToken, SyntaxKind.PlusEqualsToken]);
export const ORDER: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
]);
export const EQUALITY: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
]);
export const EITHER: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
]);

/** Built-ins that take a text, by the last name of their path; those of `Math` take numbers. */
const TAKES_STRING = words("parse parseInt parseFloat test exec decodeURIComponent encodeURIComponent");

/** What the built-in function with the path `at` takes. */
export function noteBuiltIn(at: string, position: number, { certain, likely }: ValueUses): void {
  if (at === "String") likely.add("string");
  else if (at === "Date") likely.add("date");
  else if (/^Object\.(?:keys|values|entries)$/.test(at)) likely.add("object");
  else if (at.startsWith("Math.")) certain.add("number");
  else if (position === 0 && TAKES_STRING.has(at.slice(at.lastIndexOf(".") + 1))) certain.add("string");
}

/** Whether a function returns the test: one such as `isText` gets values of every kind. */
export function isAnswer(test: ts.Node): boolean {
  const { parent } = test;
  if (api.isReturnStatement(parent) || api.isArrowFunction(parent)) return true;
  const isPart = api.isBinaryExpression(parent) || api.isPrefixUnaryExpression(parent) || isWrapper(parent);
  return isPart && isAnswer(parent);
}

type Wrapper = ts.ParenthesizedExpression | ts.AsExpression | ts.NonNullExpression | ts.AwaitExpression;

export const isWrapper = (node: ts.Node): node is Wrapper =>
  api.isParenthesizedExpression(node) ||
  api.isAsExpression(node) ||
  api.isNonNullExpression(node) ||
  api.isAwaitExpression(node);
