// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8896) The edits of `source-edits.ts` as edits of the text, for a program that is compiled as its JavaScript. */
import { type Edit, HOLE, type SourceEdits } from "../checker/source-edits.js";
import { forEachChild, ts } from "../ts-api.js";
import type { TextEdit } from "./edited-text.js";

/**
 * `erasure`, the edits that take the types away from the text of `root`, together with those of `stores`. Text that one
 * replaces has none of the other.
 */
export function withSourceEdits(root: ts.Node, stores: SourceEdits, erasure: readonly TextEdit[]): TextEdit[] {
  const outside = (edits: readonly TextEdit[], others: readonly TextEdit[]): TextEdit[] =>
    edits.filter((edit) => !others.some((other) => isInside(edit, other)));
  const stored = outside(sourceEditTexts(root, stores), erasure);
  // What a store puts at the end of its value comes before the semicolon that ends the statement.
  return [...stored, ...outside(erasure, stored)].sort(
    ([start, end], [other, otherEnd]) => start - other || end - otherEnd,
  );
}

/** Whether `edit` changes text that `other` replaces. */
const isInside = ([start, end]: TextEdit, [from, to]: TextEdit): boolean =>
  start === end ? from < start && end < to : from <= start && end <= to;

/** `edits` of `root` in source order. What they do to types is left out: the JavaScript form has none. */
function sourceEditTexts(root: ts.Node, edits: SourceEdits): TextEdit[] {
  const source = root.getSourceFile();
  /** The texts of `node` with its `own` edits, of which a later one stands around the earlier. */
  const textsOf = (node: ts.Node, own: readonly Edit[]): TextEdit[] => {
    const edit = own.at(-1);
    if (!edit) {
      const texts: TextEdit[] = [];
      forEachChild(node, (child) => void texts.push(...edited(child)));
      return texts;
    }
    const [start, { end }] = [node.getStart(source), node];
    const inner = textsOf(node, own.slice(0, -1));
    const around = (text: string, operand: ts.Node, content: readonly TextEdit[]): TextEdit[] => {
      const hole = text.lastIndexOf(HOLE);
      return [
        [start, operand.getStart(source), `(${text.slice(0, hole)}`],
        ...content,
        [operand.end, end, `${text.slice(hole + HOLE.length)})`],
      ];
    };
    switch (edit.kind) {
      case "expression":
        return around(edit.text, node, inner);
      case "compound": {
        const { right } = node as ts.BinaryExpression;
        return around(edit.text, right, edited(right));
      }
      case "replacement":
        return [[start, end, `(${edit.text})`]];
      case "name":
        return [[start, end, edit.text]];
      case "entry": {
        if (!ts.isBlock(node)) return [[start, start, `{ ${edit.text} return `], ...inner, [end, end, "; }"]];
        const first = firstStatement(node)?.getStart(source) ?? end - 1;
        return [[first, first, `${edit.text} `], ...inner];
      }
      default:
        return inner;
    }
  };
  const edited = (node: ts.Node): TextEdit[] => textsOf(node, edits.of(node));
  return edited(root);
}

/** The first statement behind the directives. */
const firstStatement = (body: ts.Block): ts.Statement | undefined =>
  body.statements.find(
    (statement) => !(ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)),
  );
