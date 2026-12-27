// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) Edits of a source's text that leave the rest of it the program it was. */
import type { SourceEdits } from "../../checker/source-edits.js";
import { editText, type TextEdit } from "../edited-text.js";
import { withSourceEdits } from "../source-edit-texts.js";
import { ts } from "../../ts-api.js";

const TRIVIA = /(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*/y;
const NAME_PART = /[\p{ID_Continue}$\u200c\u200d]/u;

/** What a line break can end. */
const ENDED_BY_LINE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.VariableStatement,
  ts.SyntaxKind.ExpressionStatement,
  ts.SyntaxKind.ReturnStatement,
  ts.SyntaxKind.ThrowStatement,
  ts.SyntaxKind.BreakStatement,
  ts.SyntaxKind.ContinueStatement,
  ts.SyntaxKind.DebuggerStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.ImportDeclaration,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.ExportDeclaration,
  ts.SyntaxKind.ExportAssignment,
  ts.SyntaxKind.PropertyDeclaration,
]);

const inOrder = (edits: readonly TextEdit[]): readonly TextEdit[] =>
  [...edits].sort(([start, end], [other, otherEnd]) => start - other || end - otherEnd);

export class TextEdits {
  private readonly edits: TextEdit[] = [];
  readonly text: string;

  /** `stores`: (#8930) edits of the values, which the text that they stand in takes along. */
  constructor(
    readonly source: ts.SourceFile,
    private readonly stores?: SourceEdits,
  ) {
    this.text = source.text;
  }

  /** The edits in source order; what is inserted at a place stands behind the text that is replaced in front of it. */
  inOrder(): readonly TextEdit[] {
    return this.withStores(this.source, this.edits);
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

  /** What `write` makes of the text of `node`, which itself gets no edit. */
  textWith(node: ts.Node, write: () => void): string {
    const before = this.edits.length;
    write();
    const edits = this.withStores(node, this.edits.splice(before));
    const start = this.startOf(node);
    return editText(
      this.text.slice(start, node.end),
      edits.map(([from, to, text]) => [from - start, to - start, text]),
    ).text;
  }

  private withStores(node: ts.Node, edits: readonly TextEdit[]): readonly TextEdit[] {
    return this.stores ? withSourceEdits(node, this.stores, inOrder(edits)) : inOrder(edits);
  }

  /** Takes text away. The names around it stay two. */
  remove(start: number, end: number): void {
    const joins = NAME_PART.test(this.text[start - 1] ?? "") && NAME_PART.test(this.text[end] ?? "");
    this.replace(start, end, joins ? " " : "");
  }

  /**
   * Ends a statement or a class field with a semicolon where the source left that to the next line, which can start
   * with something else now. Comes after the other edits of `node`.
   */
  end(node: ts.Node): void {
    if (ENDED_BY_LINE.has(node.kind) && this.text[node.end - 1] !== ";") this.insert(node.end, ";");
  }
}
