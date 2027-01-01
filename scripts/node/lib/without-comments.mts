// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../../src/ts-api.ts";

/** Where the comments of `source` are, in their order. */
function commentsOf(source: ts.SourceFile): (readonly [start: number, end: number])[] {
  const comments = new Map<number, number>();
  const visit = (node: ts.Node): void => {
    for (const { pos, end } of [
      ...(ts.getLeadingCommentRanges(source.text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(source.text, node.end) ?? []),
    ])
      comments.set(pos, end);
    // JSDoc is itself a comment.
    for (const child of node.getChildren(source)) if (!ts.isJSDoc(child)) visit(child);
  };
  visit(source);
  return [...comments].sort(([a], [b]) => a - b);
}

/**
 * The script `text` without its comments, and without the lines that hold nothing else: the compiler carries the text, and
 * a program that of each function whose source it may ask for.
 */
export function withoutComments(text: string): string {
  const source = ts.createSourceFile("file.js", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  let kept = "";
  let at = 0;
  for (const [start, end] of commentsOf(source)) {
    kept += text.slice(at, start);
    const [indent] = /(?<=^|\n)[ \t]*$/.exec(kept) ?? [];
    const [rest] = /^[ \t]*\n/.exec(text.slice(end)) ?? [];
    const isAlone = indent !== undefined && rest !== undefined;
    if (isAlone) kept = kept.slice(0, kept.length - indent.length);
    // Two words must not become one, nor two lines, between which a semicolon can be missing.
    else if (rest === undefined) kept += text.slice(start, end).includes("\n") ? "\n" : " ";
    at = isAlone ? end + rest.length : end;
  }
  return kept + text.slice(at);
}
