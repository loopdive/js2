// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) What a binary operator does to the objects that it gets.
import { ts } from "../../../ts-api.js";
import type { InstanceUses } from "./instance-uses.js";
import { isPrimitive, type Known } from "./known.js";

/** Operators that hand their operands on, or compare them as they are. */
const KEEPS_OPERANDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);
const LOOSE_EQUALITY: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** Whether `==` converts an object to compare it with the value. */
const canConvert = ({ types, open }: Known): boolean =>
  open !== undefined || [...types].some((type) => isPrimitive(type) && type !== "undefined" && type !== "null");

/** What an operator does to operands that are objects. */
export function useOperands(uses: InstanceUses, kind: ts.SyntaxKind, left: Known, right: Known): void {
  if (kind === ts.SyntaxKind.InKeyword) {
    uses.convert(left);
    uses.add(right, "keys are observed");
  } else if (kind === ts.SyntaxKind.InstanceOfKeyword) uses.add(right, "built-in on an instance", "instanceof");
  else if (LOOSE_EQUALITY.has(kind)) {
    if (canConvert(right)) uses.convert(left);
    if (canConvert(left)) uses.convert(right);
  } else if (!KEEPS_OPERANDS.has(kind)) {
    uses.convert(left);
    uses.convert(right);
  }
}
