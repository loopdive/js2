// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Sources the front end wrote over before the analysis. `Function.prototype.toString` (§20.2.3.5) answers the text a
 * function had, so the marked file of such a source gives it back.
 */
import { ts } from "../ts-api.js";

/** `text` in place of `[pos, end)` of a source; edits may nest only as `pos === end` insertions. */
export interface TextEdit {
  readonly pos: number;
  readonly end: number;
  readonly text: string;
}

export const insertion = (pos: number, text: string): TextEdit => ({ pos, end: pos, text });

/**
 * The sort is stable: two insertions at one place keep the order they were made in, the outer statement's first. Both
 * come before what replaces the text there.
 */
const inOrder = (edits: readonly TextEdit[]): TextEdit[] =>
  [...edits].sort((a, b) => a.pos - b.pos || Number(a.end > a.pos) - Number(b.end > b.pos));

export function applyEdits(source: string, edits: readonly TextEdit[]): string {
  let at = 0;
  let result = "";
  for (const { pos, end, text } of inOrder(edits)) {
    result += source.slice(at, pos) + text;
    at = Math.max(at, end);
  }
  return result + source.slice(at);
}

/** What a file's text was made from. */
export interface WrittenOver {
  readonly source: string;
  readonly edits: readonly TextEdit[];
}

/** A comment in place of the name of a declaration that became a nameless expression. */
export const nameMark = (name: string): string => `/*${NAME_MARK}${name}*/`;
const NAME_MARK = "__js2wasm_name:";
const NAME_MARKS = new RegExp(`/\\*${NAME_MARK}([^*]+)\\*/`, "g");

/**
 * A comment after the keyword of a function, a class, a getter or a setter that an edit brought in, or first in a function's body:
 * the text it is to answer.
 */
export const textMark = (text: string): string =>
  `/*${TEXT_MARK}${text.replace(/[^\w ]/g, (unit) => `%${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)}*/`;
const TEXT_MARK = "__js2wasm_text:";
const MARKED_TEXT = new RegExp(
  `^(?:(?:(?:async )?function\\*?|get|set|class) |function [^]*?\\{\\n)/\\*${TEXT_MARK}([^*]*)\\*/`,
);

/** The place of a {@link textMark} in `node`; undefined for a function without that keyword, which has none. */
export function placeOfTextMark(node: ts.Node): number | undefined {
  if (!ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node) && !ts.isClassLike(node)) return undefined;
  const head = /^(?:(?:async )?function\*?|class)/.exec(node.getText());
  return head ? node.getStart() + head[0].length : undefined;
}

const writtenOver = new WeakMap<ts.SourceFile, WrittenOver>();

export function markWrittenOver(files: readonly ts.SourceFile[], byName: ReadonlyMap<string, WrittenOver>): void {
  for (const file of files) {
    const made = byName.get(file.fileName);
    if (made) writtenOver.set(file, made);
  }
}

/** What `[start, end)` of `file` held before it was written over. A range that an edit brought in has the edit's text. */
export function suppliedText(file: ts.SourceFile, start: number, end: number): string {
  const written = file.text.slice(start, end);
  // A text that `Function` runs has marks of its own.
  const marked = markedText(written);
  if (marked !== undefined) return marked;
  const made = writtenOver.get(file);
  if (!made) return written.replace(NAME_MARKS, "$1");
  const from = placeBefore(made.edits, start);
  const to = placeBefore(made.edits, end);
  if (from !== undefined && to !== undefined) return made.source.slice(from, to);
  return written.replace(NAME_MARKS, "$1");
}

/** The text that the function `written` is to answer, where it has a {@link textMark}. */
export function markedText(written: string): string | undefined {
  const marked = MARKED_TEXT.exec(written)?.[1];
  return marked === undefined ? undefined : unmarked(marked);
}

/** Whether an edit of `file` goes on after `at`. */
export function isBroughtIn(file: ts.SourceFile, at: number): boolean {
  const made = writtenOver.get(file);
  return made !== undefined && placeBefore(made.edits, at) === undefined;
}

const unmarked = (marked: string): string =>
  marked.replace(/%(.{4})/g, (_, unit: string) => String.fromCharCode(Number.parseInt(unit, 16)));

/** The place in the source that `at` in the written text had; undefined inside an edit's text. */
function placeBefore(edits: readonly TextEdit[], at: number): number | undefined {
  let shift = 0;
  for (const { pos, end, text } of inOrder(edits)) {
    const start = pos + shift;
    if (at <= start) break;
    if (at < start + text.length) return undefined;
    shift += text.length - (end - pos);
  }
  return at - shift;
}
