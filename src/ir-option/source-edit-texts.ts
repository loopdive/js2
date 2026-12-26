// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8896) The edits of `source-edits.ts` as edits of the text, for a program that is compiled as its JavaScript. */
import { type Edit, HOLE, type SourceEdits } from "../checker/source-edits.js";
import { forEachChild, ts } from "../ts-api.js";
import type { TextEdit } from "./edited-text.js";

/** `edits` of `source` in source order. What they do to types is left out: the JavaScript form has none. */
export function sourceEditTexts(source: ts.SourceFile, edits: SourceEdits): TextEdit[] {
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
  return edited(source);
}

/** The first statement behind the directives. */
const firstStatement = (body: ts.Block): ts.Statement | undefined =>
  body.statements.find(
    (statement) => !(ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)),
  );
