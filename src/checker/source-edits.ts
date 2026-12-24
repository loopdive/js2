// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8930) Edits that one parse of a file decides and another one gets, before a program binds it. The text of the file
 * stays, for positions and for the source of a function.
 */
import { forEachChild, ts } from "../ts-api.js";
import { adoptNode } from "./js-variable-split.js";

/** Stands for an expression in a text: no name can contain it. */
export const HOLE = "§";

/** What happens to a node. In `text`, the hole is the expression that was there. */
export type Edit =
  | { readonly kind: "expression"; readonly text: string }
  /** For a compound assignment, whose right operand fills the hole. */
  | { readonly kind: "compound"; readonly text: string }
  | { readonly kind: "type"; readonly text: string }
  /** Takes an annotation away. */
  | { readonly kind: "drop" }
  /** Statements that run first in the body of a function. */
  | { readonly kind: "entry"; readonly text: string };

const OPERAND = "__operand__";
const keyOf = (node: ts.Node): string => `${node.kind}:${node.pos}:${node.end}`;

export class SourceEdits {
  private readonly byNode = new Map<string, Edit[]>();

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
      for (const edit of this.byNode.get(keyOf(node)) ?? []) current = applyEdit(current, edit);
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
    case "type":
      return replaceChild(parent, node, adoptNode(parsedType(edit.text), node, parent));
    case "expression":
      return replaceChild(parent, node, around(edit.text, node as ts.Expression, node, parent));
    case "compound":
      return replaceChild(parent, node, around(edit.text, (node as ts.BinaryExpression).right, node, parent));
    case "entry":
      return ts.isBlock(node)
        ? withEntry(node, edit.text)
        : replaceChild(parent, node, withEntry(returning(node as ts.Expression, parent), edit.text));
  }
}

function parsed(text: string): readonly ts.Statement[] {
  return ts.createSourceFile("part.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS).statements;
}

const parsedType = (text: string): ts.TypeNode => (parsed(`type T = ${text};`)[0] as ts.TypeAliasDeclaration).type;

/** The expression `text` at the place of `at`, with `operand` in it. */
function around(text: string, operand: ts.Expression, at: ts.Node, parent: ts.Node): ts.Expression {
  const [statement] = parsed(`(${text.replace(HOLE, OPERAND)});`);
  const expression = adoptNode((statement as ts.ExpressionStatement).expression, at, parent);
  const insert = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === OPERAND) replaceChild(node.parent, node, operand);
    else forEachChild(node, insert);
  };
  insert(expression);
  return expression;
}

/** The body `{ return expression; }` of an arrow function. */
function returning(expression: ts.Expression, parent: ts.Node): ts.Block {
  const [statement] = parsed(`{ return ${OPERAND}; }`);
  const block = adoptNode(statement as ts.Block, expression, parent);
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
  const entry = parsed(text).map((statement) => adoptNode(statement, body, body));
  replaceList(body, "statements", [...statements.slice(0, at), ...entry, ...statements.slice(at)]);
  return body;
}

function replaceChild<T extends ts.Node | undefined>(parent: ts.Node, node: ts.Node, next: T): T {
  if (next) (next as { parent: ts.Node }).parent = parent;
  for (const [key, value] of Object.entries(parent)) {
    if (key === "parent") continue;
    if (value === node) {
      (parent as unknown as Record<string, unknown>)[key] = next;
      return next;
    }
    if (next && Array.isArray(value) && value.includes(node)) {
      replaceList(
        parent,
        key,
        (value as ts.Node[]).map((child) => (child === node ? next : child)),
      );
      return next;
    }
  }
  throw new Error(`checker/source-edits: ${ts.SyntaxKind[node.kind]} is no child of ${ts.SyntaxKind[parent.kind]}`);
}

function replaceList(parent: ts.Node, key: string, nodes: readonly ts.Node[]): void {
  const lists = parent as unknown as Record<string, ts.NodeArray<ts.Node>>;
  lists[key] = ts.setTextRange(ts.factory.createNodeArray(nodes, lists[key]!.hasTrailingComma), lists[key]!);
}
