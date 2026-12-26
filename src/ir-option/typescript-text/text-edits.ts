// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) Edits of a source's text that leave the rest of it the program it was. */
import type { TextEdit } from "../edited-text.js";
import type { ts } from "../../ts-api.js";

const TRIVIA = /(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*/y;
const NAME_PART = /[\p{ID_Continue}$\u200c\u200d]/u;
/** What goes on with the statement or the class field on the line before, where that has no semicolon. */
const CONTINUES = /[([`*/+-]/;

export class TextEdits {
  private readonly edits: TextEdit[] = [];
  readonly text: string;

  constructor(readonly source: ts.SourceFile) {
    this.text = source.text;
  }

  /** The edits in source order. What is inserted at a place belongs to the text before the one that is replaced there. */
  inOrder(): readonly TextEdit[] {
    return [...this.edits].sort(([start, end], [other, otherEnd]) => start - other || end - otherEnd);
  }

  /** The place of the first token at or after `position`. */
  tokenAt(position: number): number {
    TRIVIA.lastIndex = position;
    return position + TRIVIA.exec(this.text)![0].length;
  }

  startOf(node: ts.Node): number {
    return node.getStart(this.source);
  }

  replace(start: number, end: number, text: string): void {
    this.edits.push([start, end, text]);
  }

  insert(position: number, text: string): void {
    this.replace(position, position, text);
  }

  /** Takes a part of an expression or a declaration away. The names around it stay two. */
  remove(start: number, end: number): void {
    const joins = NAME_PART.test(this.text[start - 1] ?? "") && NAME_PART.test(this.text[end] ?? "");
    this.replace(start, end, joins ? " " : "");
  }

  /** Takes a whole statement or class member away, or its first words, so that what comes next still starts anew. */
  removeStart(start: number, end: number): void {
    const next = this.tokenAt(end);
    this.replace(start, end, CONTINUES.test(this.text[next] ?? "") ? ";" : "");
  }

  /** Takes the type away that ends an expression. Where the statement ended with the type's line it still does. */
  removeTypeAfter(start: number, end: number): void {
    if (/[([`]/.test(this.text[this.tokenAt(end)] ?? "")) this.replace(start, end, ";");
    else this.remove(start, end);
  }
}
