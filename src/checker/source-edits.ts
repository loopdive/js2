// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8930) Edits that one parse of a file decides and another one gets, before a program binds it. The text of the file
 * stays, for positions and for the source of a function.
 */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";
import { adoptNode, parsedStatement, replaceNodes } from "./js-variable-split.js";

/** Stands for the operand of an edit. Its last occurrence counts, so a text may quote source that contains it before. */
export const HOLE = "__operand__";

/** What happens to a node. */
export type Edit =
  /** `text` with the expression that was there in the hole. */
  | { readonly kind: "expression"; readonly text: string }
  /** For a compound assignment, whose right operand fills the hole. */
  | { readonly kind: "compound"; readonly text: string }
  /** `text`, which has no hole. */
  | { readonly kind: "replacement"; readonly text: string }
  | { readonly kind: "type"; readonly text: string }
  /** Another name for an identifier. */
  | { readonly kind: "name"; readonly text: string }
  /** Takes a node away. */
  | { readonly kind: "drop" }
  /** Statements that run first in the body of a function. */
  | { readonly kind: "entry"; readonly text: string };

/** Names a node of a parse in another parse of the same text. */
export const keyOf = (node: ts.Node): string => `${node.kind}:${node.pos}:${node.end}`;

export class SourceEdits {
  private readonly byNode = new Map<string, Edit[]>();
  /** The annotations the edits put into the file. */
  readonly types = new Set<ts.Node>();

  get size(): number {
    return this.byNode.size;
  }

  /** Edits of one node apply in the order they are added, an edit of a node after those of its children. */
  add(node: ts.Node, edit: Edit): void {
    const edits = this.byNode.get(keyOf(node));
    if (edits) edits.push(edit);
    else this.byNode.set(keyOf(node), [edit]);
  }

  /** Edits `file`, a fresh parse of the text these edits were decided on. */
  apply(file: ts.SourceFile): void {
    const visit = (node: ts.Node): void => {
      forEachChild(node, visit);
      let current: ts.Node = node;
      for (const edit of this.byNode.get(keyOf(node)) ?? []) {
        current = applyEdit(current, edit);
        if (edit.kind === "type") this.types.add(current);
      }
    };
    visit(file);
  }
}

/** Puts what `edit` makes of `node` in its place, and answers that. */
function applyEdit(node: ts.Node, edit: Edit): ts.Node {
  const { parent } = node;
  switch (edit.kind) {
    case "drop":
      replaceChild(parent, node, undefined);
      return node;
    case "name":
      (node as { escapedText?: ts.__String }).escapedText = ts.escapeLeadingUnderscores(edit.text);
      return node;
    case "type":
      return replaceChild(parent, node, adoptNode(parsedType(edit.text), node, parent));
    case "expression":
      return replaceChild(parent, node, around(edit.text, node as ts.Expression, node, parent));
    case "compound":
      return replaceChild(parent, node, around(edit.text, (node as ts.BinaryExpression).right, node, parent));
    case "replacement":
      return replaceChild(parent, node, adoptNode(parsedExpression(edit.text), node, parent));
    case "entry":
      return ts.isBlock(node)
        ? withEntry(node, edit.text)
        : replaceChild(parent, node, withEntry(returning(node as ts.Expression, parent), edit.text));
  }
}

const parsedType = (text: string): ts.TypeNode =>
  (parsedStatement(`type T = ${text};`, false) as ts.TypeAliasDeclaration).type;
/** Without the parentheses that only the text needs: the parts of a program that go by its form look for the operator. */
const parsedExpression = (text: string): ts.Expression =>
  skipOuterExpressions((parsedStatement(`(${text});`, false) as ts.ExpressionStatement).expression);

/** The expression `text` at the place of `at`, with `operand` in its hole. */
function around(text: string, operand: ts.Expression, at: ts.Node, parent: ts.Node): ts.Expression {
  const expression = parsedExpression(text);
  let hole: ts.Node | undefined;
  const find = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === HOLE) hole = node;
    else forEachChild(node, find);
  };
  find(expression);
  adoptNode(expression, at, parent);
  replaceChild(hole!.parent, hole!, operand);
  return expression;
}

/** The body `{ return expression; }` of an arrow function. */
function returning(expression: ts.Expression, parent: ts.Node): ts.Block {
  const block = adoptNode(parsedStatement("{ return 0; }", false) as ts.Block, expression, parent);
  const result = block.statements[0] as ts.ReturnStatement;
  replaceChild(result, result.expression!, expression);
  return block;
}

/** Puts the statements `text` behind the directives of `body`. */
function withEntry(body: ts.Block, text: string): ts.Block {
  const { statements } = body;
  const isDirective = (statement: ts.Statement): boolean =>
    ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
  const firstOther = statements.findIndex((statement) => !isDirective(statement));
  const at = firstOther < 0 ? statements.length : firstOther;
  const { statements: added } = parsedStatement(`{ ${text} }`, false) as ts.Block;
  const entry = added.map((statement) => adoptNode(statement, body, body));
  replaceNodes(body, "statements", [...statements.slice(0, at), ...entry, ...statements.slice(at)]);
  return body;
}

/** Puts `next` in the place of `node` in `parent`, or takes it away. */
export function replaceChild<T extends ts.Node | undefined>(parent: ts.Node, node: ts.Node, next: T): T {
  if (next) (next as { parent: ts.Node }).parent = parent;
  for (const [key, value] of Object.entries(parent)) {
    if (key === "parent") continue;
    if (value === node) {
      (parent as unknown as Record<string, unknown>)[key] = next;
      return next;
    }
    if (Array.isArray(value) && value.includes(node)) {
      const nodes = (value as ts.Node[]).flatMap((child) => (child !== node ? child : (next ?? [])));
      replaceNodes(parent as ts.Node & Record<string, ts.NodeArray<ts.Node>>, key, nodes);
      return next;
    }
  }
  throw new Error(`checker/source-edits: ${ts.SyntaxKind[node.kind]} is no child of ${ts.SyntaxKind[parent.kind]}`);
}
