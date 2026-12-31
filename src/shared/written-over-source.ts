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

/**
 * The edits of a source that give what `further` ones make of the text that `edits` gave. Each of those stays inside
 * what one of `edits` brought in, or outside of them all.
 */
export function overWritten(edits: readonly TextEdit[], further: readonly TextEdit[]): readonly TextEdit[] {
  const rest = inOrder(further);
  let shift = 0;
  const inSource: TextEdit[] = [];
  /** Takes the edits before the first one that is not `isWanted` from the front of `rest`. */
  const takeWhile = (isWanted: (edit: TextEdit) => boolean): TextEdit[] => {
    const end = rest.findIndex((edit) => !isWanted(edit));
    return rest.splice(0, end < 0 ? rest.length : end);
  };
  const moved = (by: number) => (edit: TextEdit) => ({ ...edit, pos: edit.pos - by, end: edit.end - by });
  for (const { pos, end, text } of inOrder(edits)) {
    const start = pos + shift;
    // An insertion at the start of a text stands before it.
    inSource.push(
      ...takeWhile((edit) => edit.pos < start || (edit.pos === start && edit.end === start)).map(moved(shift)),
    );
    const inText = takeWhile((edit) => edit.pos < start + text.length).map(moved(start));
    inSource.push({ pos, end, text: inText.length > 0 ? applyEdits(text, inText) : text });
    shift += text.length - (end - pos);
  }
  return [...inSource, ...rest.map(moved(shift))];
}

/** What a file's text was made from. */
export interface WrittenOver {
  readonly source: string;
  /** What `source` itself was made from. */
  readonly before?: WrittenOver;
  readonly edits: readonly TextEdit[];
}

/** A comment in place of the name of a declaration that became a nameless expression. */
export const nameMark = (name: string): string => `/*${NAME_MARK}${name}*/`;
const NAME_MARK = "__js2wasm_name:";
const NAME_MARKS = new RegExp(`/\\*${NAME_MARK}([^*]+)\\*/`, "g");

/**
 * A comment after the head ({@link MARKED_HEADS}) of a function or class that an edit brought in, or first in a
 * function's body: the text it is to answer.
 */
export const textMark = (text: string): string =>
  `/*${TEXT_MARK}${text.replace(/[^\w ]/g, (unit) => `%${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)}*/`;
const TEXT_MARK = "__js2wasm_text:";
/** What stands in front of the mark: a keyword, the parenthesis of a list, or the one name of an arrow function. */
const MARKED_HEADS = {
  keyword: /^(?:(?:async )?function\*?|class)/,
  accessor: /^[gs]et/,
  arrow: /^(?:(?:async ?)?\(|(?:async )?[^\s(=]+)/,
  method: /^(?:async )?(?:\* ?)?(?:[^\s(){}[\]*'"]+|\[[^\]\n]*\]|'[^'\n]*'|"[^"\n]*") ?\(/,
};
const MARKED_TEXT = new RegExp(
  `^(?:(?:${Object.values(MARKED_HEADS)
    .map(({ source }) => source.slice(1))
    .join("|")}) |function [^]*?\\{\\n)/\\*${TEXT_MARK}([^*]*)\\*/`,
);

/** The words before a function or class that its text leaves out. */
const OUTSIDE = /^(?:(?:export(?:\s+default)?|static)\s+(?![(=;}]))?/;

/**
 * The edit that lets `node` answer the text it has now, or that `textAt` says it had; undefined where its start is
 * unlike the heads known.
 */
export function ownTextMark(node: ts.Node, textAt?: (start: number, end: number) => string): TextEdit | undefined {
  const outside = OUTSIDE.exec(node.getText())![0].length;
  const text = node.getText().slice(outside);
  const head = headOf(node)?.exec(text);
  if (!head) return undefined;
  const start = node.getStart() + outside;
  const answered = textAt?.(start, node.end) ?? markedText(text) ?? text;
  return insertion(start + head[0].length, ` ${textMark(answered)}`);
}

function headOf(node: ts.Node): RegExp | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassLike(node))
    return MARKED_HEADS.keyword;
  if (ts.isAccessor(node)) return MARKED_HEADS.accessor;
  if (ts.isArrowFunction(node)) return MARKED_HEADS.arrow;
  return ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ? MARKED_HEADS.method : undefined;
}

const writtenOver = new WeakMap<ts.SourceFile, WrittenOver>();
/** (#9759) The text of a file that was parsed from another one of the same length. */
const masked = new WeakMap<ts.SourceFile, string>();

export const markMasked = (file: ts.SourceFile, text: string): void => void masked.set(file, text);
/** The text of `file` before parts of it were masked for the parser. */
export const unmaskedText = (file: ts.SourceFile): string => masked.get(file) ?? file.text;

export function markWrittenOver(files: readonly ts.SourceFile[], byName: ReadonlyMap<string, WrittenOver>): void {
  for (const file of files) {
    const made = byName.get(file.fileName);
    if (made) writtenOver.set(file, made);
  }
}

/** What `[start, end)` of `file` held before it was written over. A range that an edit brought in has the edit's text. */
export const suppliedText = (file: ts.SourceFile, start: number, end: number): string =>
  textBefore(unmaskedText(file), writtenOver.get(file), start, end);

function textBefore(text: string, made: WrittenOver | undefined, start: number, end: number): string {
  const written = text.slice(start, end);
  // A text that `Function` runs has marks of its own.
  const marked = markedText(written);
  if (marked !== undefined) return marked;
  if (!made) return written.replace(NAME_MARKS, "$1");
  const from = placeBefore(made.edits, start);
  const to = placeBefore(made.edits, end);
  if (from !== undefined && to !== undefined) return textBefore(made.source, made.before, from, to);
  return written.replace(NAME_MARKS, "$1");
}

/** The text that the function `written` is to answer, where it has a {@link textMark}. */
export function markedText(written: string): string | undefined {
  const marked = MARKED_TEXT.exec(written)?.[1];
  return marked === undefined ? undefined : unmarked(marked);
}

/** Whether an edit of `file` goes on after `at`. */
export function isBroughtIn(file: ts.SourceFile, at: number): boolean {
  let place: number | undefined = at;
  for (let made = writtenOver.get(file); made && place !== undefined; made = made.before)
    place = placeBefore(made.edits, place);
  return place === undefined;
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
