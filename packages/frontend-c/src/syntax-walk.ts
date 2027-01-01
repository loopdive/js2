// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the statements and expressions of C consist of. */
import type { Expression, Initializer, Statement } from "./syntax.js";

export type SyntaxNode = Statement | Initializer;

/** Translates one node into another one that can stand in its place. */
export interface SyntaxMap {
  statement(statement: Statement): Statement;
  initializer(initializer: Initializer): Initializer;
  expression(expression: Expression): Expression;
}

/** The nodes and everything in them, each before its parts. */
export const nodesOf = (nodes: readonly SyntaxNode[]): readonly SyntaxNode[] =>
  nodes.flatMap((node) => [node, ...nodesOf(partsOf(node))]);

function partsOf(node: SyntaxNode): readonly SyntaxNode[] {
  const parts: SyntaxNode[] = [];
  const keep = <Part extends SyntaxNode>(part: Part): Part => {
    parts.push(part);
    return part;
  };
  mapParts(node, { statement: keep, initializer: keep, expression: keep });
  return parts;
}

/** The node with its direct parts translated. */
export function mapParts<Whole extends SyntaxNode>(node: Whole, map: SyntaxMap): Whole;
export function mapParts(node: SyntaxNode, { statement, initializer, expression }: SyntaxMap): SyntaxNode {
  switch (node.kind) {
    case "label":
      return { ...node, body: statement(node.body) };
    case "block":
      return { ...node, statements: node.statements.map(statement) };
    case "declaration":
      return {
        ...node,
        variables: node.variables.map((variable) =>
          variable.initializer ? { ...variable, initializer: initializer(variable.initializer) } : variable,
        ),
      };
    case "list":
      return { ...node, items: node.items.map((item) => ({ ...item, value: initializer(item.value) })) };
    case "expression":
    case "unary":
    case "cast":
      return { ...node, value: expression(node.value) };
    case "return":
      return { ...node, value: node.value && expression(node.value) };
    case "if":
      return {
        ...node,
        condition: expression(node.condition),
        then: statement(node.then),
        else: node.else && statement(node.else),
      };
    case "conditional":
      return {
        ...node,
        condition: expression(node.condition),
        then: expression(node.then),
        else: expression(node.else),
      };
    case "while":
    case "do":
      return { ...node, condition: expression(node.condition), body: statement(node.body) };
    case "for":
      return {
        ...node,
        first: node.first && statement(node.first),
        condition: node.condition && expression(node.condition),
        step: node.step && expression(node.step),
        body: statement(node.body),
      };
    case "switch":
      return {
        ...node,
        value: expression(node.value),
        clauses: node.clauses.map((clause) => ({ ...clause, body: clause.body.map(statement) })),
      };
    case "step":
      return { ...node, target: expression(node.target) };
    case "binary":
      return { ...node, left: expression(node.left), right: expression(node.right) };
    case "assign":
      return { ...node, target: expression(node.target), value: expression(node.value) };
    case "index":
      return { ...node, base: expression(node.base), index: expression(node.index) };
    case "member":
      return { ...node, base: expression(node.base) };
    case "call":
      return { ...node, callee: expression(node.callee), arguments: node.arguments.map(expression) };
    case "next-argument":
      return { ...node, list: expression(node.list) };
    case "size":
      return "position" in node.of ? { ...node, of: expression(node.of) } : node;
    default:
      return node;
  }
}

/** The map that puts what `change` answers in the place of a node, and goes on with the parts of one that it leaves alone. */
export function deepMap(change: (node: SyntaxNode, map: SyntaxMap) => SyntaxNode | undefined): SyntaxMap {
  const visit = <Whole extends SyntaxNode>(node: Whole): Whole =>
    (change(node, map) as Whole | undefined) ?? mapParts(node, map);
  const map: SyntaxMap = { statement: visit, initializer: visit, expression: visit };
  return map;
}

/** The variable of the function that the node writes to, or whose address it takes. */
export function changedLocal(node: SyntaxNode): string | undefined {
  const isChange = node.kind === "assign" || node.kind === "step";
  const target = isChange ? node.target : node.kind === "unary" && node.operator === "&" ? node.value : undefined;
  return target?.kind === "name" ? target.local : undefined;
}
