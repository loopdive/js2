// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The literals only sloppy code has (B.1.1, B.1.2: `010`, `09`, `"\01"`) with the spelling all code has: TypeScript
 * reports them in every file, so no text with one could join the program.
 */
import { isStrictContext } from "../../shared/is-strict-function.js";
import { ts } from "../../ts-api.js";

/** Whether `text` may have one. */
export const mayHaveOctalLiteral = (text: string): boolean => /(?<![\w$.])0\d|\\\d/.test(text);

/** The other spelling of the literal `node`; undefined where it has none, or stands in strict code. */
export const respelledOctal = (node: ts.Node): string | undefined => {
  const spelled = respelled(node);
  return spelled === undefined || isStrictContext(node) ? undefined : spelled;
};

function respelled(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) && /\\[1-9]|\\0\d/.test(node.getText())) {
    const spelled = JSON.stringify(node.text);
    // The new spelling of a directive may be `"use strict"`, so no directive has it.
    return ts.isExpressionStatement(node.parent) ? `0, ${spelled}` : spelled;
  }
  if (!ts.isNumericLiteral(node)) return undefined;
  const digits = node.getText();
  if (!/^0\d+$/.test(digits)) return undefined;
  const value = /[89]/.test(digits) ? Number(digits) : Number.parseInt(digits, 8);
  // `010.x` reads a member of 8, where `8.x` is no expression.
  return `${value}${node.getSourceFile().text[node.end] === "." ? " " : ""}`;
}
