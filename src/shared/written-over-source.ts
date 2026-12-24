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

/** The sort is stable: two insertions at one place keep the order they were made in, the outer statement's first. */
const inOrder = (edits: readonly TextEdit[]): TextEdit[] => [...edits].sort((a, b) => a.pos - b.pos);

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

/** A comment after the keyword of a function that an edit brought in: the text it is to answer. */
export const textMark = (text: string): string =>
  `/*${TEXT_MARK}${text.replace(/[^\w ]/g, (unit) => `%${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)}*/`;
const TEXT_MARK = "__js2wasm_text:";
const MARKED_TEXT = new RegExp(`^function /\\*${TEXT_MARK}([^*]*)\\*/`);

const writtenOver = new WeakMap<ts.SourceFile, WrittenOver>();

export function markWrittenOver(files: readonly ts.SourceFile[], byName: ReadonlyMap<string, WrittenOver>): void {
  for (const file of files) {
    const made = byName.get(file.fileName);
    if (made) writtenOver.set(file, made);
  }
}

/** The text of `node` before its file was written over. A node that an edit brought in has the edit's text. */
export function suppliedNodeText(node: ts.Node): string {
  const file = node.getSourceFile();
  const made = writtenOver.get(file);
  if (!made) return node.getText();
  const start = placeBefore(made.edits, node.getStart(file));
  const end = placeBefore(made.edits, node.end);
  if (start !== undefined && end !== undefined) return made.source.slice(start, end);
  const text = node.getText();
  const marked = MARKED_TEXT.exec(text)?.[1];
  return marked === undefined ? text.replace(NAME_MARKS, "$1") : unmarked(marked);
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
