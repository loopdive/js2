// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The literals only sloppy code has (B.1.1, B.1.2: `010`, `09`, `"\01"`) with the spelling all code has: TypeScript
 * reports them in every file, so no text with one could join the program.
 */
import { applyEdits, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";

/** The sloppy text `text` with the literals respelled, but for those that the `toString` of a function answers. */
export function withoutOctalLiterals(text: string): string {
  if (!/(?<![\w$.])0\d|\\\d/.test(text)) return text;
  const sourceFile = ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    const spelled = respelled(node);
    if (spelled !== undefined) edits.push({ pos: node.getStart(sourceFile), end: node.end, text: spelled });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return applyEdits(text, edits);
}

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
