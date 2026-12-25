// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8525) The edits to a parsed file that `js-retyped-variables.ts` decides on. Two are for the analysis: declare the
 * types a variable holds, and complete each `switch`. One is the result: split a variable into one per type. Each
 * changes a file that no program has checked, or that the next one checks anew.
 */
import { ts } from "../ts-api.js";
import { skipOuterExpressions } from "../shared/binding-writes.js";

/** Not `bigint` and `symbol`: the facts do not tell whether an arithmetic store makes a Number or a BigInt. */
export const PRIMITIVES = ["number", "string", "boolean", "undefined", "null"] as const;
export type Primitive = (typeof PRIMITIVES)[number];

/** The declaration of no type. */
export const WITHDRAWN: ReadonlySet<Primitive> = new Set();

/** Whether `node` is of a file parsed as JavaScript: an injected prelude has a JavaScript file parsed as TypeScript. */
export function isParsedAsJs(node: ts.Node): boolean {
  return (node.flags & ts.NodeFlags.JavaScriptFile) !== 0;
}

/** Move `node`, parsed elsewhere, to the place `at` under `parent`: TypeScript reports an error of it there. */
export function adoptNode<T extends ts.Node>(node: T, at: Pick<ts.Node, "getStart" | "end">, parent: ts.Node): T {
  const range = { pos: at.getStart(), end: at.end };
  const place = (moved: ts.Node): void => {
    ts.setTextRange(moved, range);
    (moved as { jsDoc?: ts.JSDoc[] }).jsDoc?.forEach(place);
    ts.forEachChild(moved, place);
  };
  place(node);
  (node as { parent: ts.Node }).parent = parent;
  return node;
}

/** A declaration of `name`, with `type`: in a JSDoc comment in a JavaScript file, else in an annotation. */
function declarationOf(name: string, type: string | undefined, isJs: boolean): string {
  if (type === undefined) return `var ${name};`;
  return isJs ? `var /** @type {${type}} */ ${name};` : `var ${name}: ${type};`;
}

/** The variable that the statement `text` declares. */
function parsedDeclaration(text: string, isJs: boolean): ts.VariableDeclaration {
  return (parsedStatement(text, isJs) as ts.VariableStatement).declarationList.declarations[0]!;
}

/** The one statement `text`. */
export function parsedStatement(text: string, isJs: boolean): ts.Statement {
  const kind = isJs ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  return ts.createSourceFile("part", text, ts.ScriptTarget.Latest, true, kind).statements[0]!;
}

/** Declare that `variable` holds `primitives`, in place of an earlier declaration; `WITHDRAWN` leaves it without one. */
export function declarePrimitives(variable: ts.VariableDeclaration, primitives: ReadonlySet<Primitive>): void {
  declareType(variable, primitives === WITHDRAWN ? undefined : [...primitives].join(" | "));
}

/** Declare that `variable` has the type `type` spells, or none. */
export function declareType(variable: ts.VariableDeclaration, type: string | undefined): void {
  const isJs = isParsedAsJs(variable);
  const source = type === undefined ? undefined : parsedDeclaration(declarationOf("x", type, isJs), isJs);
  const target = variable as { type?: ts.TypeNode; jsDoc?: ts.JSDoc[] };
  if (!isJs) {
    target.type = source && adoptNode(source.type!, variable.name, variable);
    return;
  }
  const authored = (target.jsDoc ?? []).filter((comment) => !comment.tags?.some(ts.isJSDocTypeTag));
  const comments = source ? ts.getJSDocCommentsAndTags(source).filter(ts.isJSDoc) : [];
  target.jsDoc = [...authored, ...comments.map((comment) => adoptNode(comment, variable.name, variable))];
}

/**
 * `file` with an empty `default` in each `switch` without one, for analysis only. TypeScript drops the path on which no
 * case matches if the cases cover the operand's type, which JavaScript does not promise: `f("q")` for `f(v = 0)`.
 */
export function withDefaultClauses(file: ts.SourceFile): ts.SourceFile {
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isCaseBlock(node) || node.clauses.some(ts.isDefaultClause)) return;
    const { caseBlock } = parsedStatement("switch (0) { default: }", isParsedAsJs(file)) as ts.SwitchStatement;
    replaceNodes(node, "clauses", [...node.clauses, adoptNode(caseBlock.clauses[0]!, node, node)]);
  };
  visit(file);
  return file;
}

/** A variable that a split adds: `isProven` if its stores show its type without the checker's word. */
export interface AddedVariable {
  readonly type: Primitive;
  readonly isProven: boolean;
}

/** How to split the variables: the new name at the end of a name, and the variables to declare after one. */
export interface Split {
  readonly names: ReadonlyMap<number, string>;
  readonly variables: ReadonlyMap<number, ReadonlyMap<string, AddedVariable>>;
}

/** The names of all identifiers of `file`: a new variable must have none of them. */
export function namesIn(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, collect);
  };
  collect(file);
  return names;
}

/**
 * Split the variables of the unchecked `file`. Its text stays, for the source of a function and for positions.
 * `declaresUnproven` tells whether an added variable whose type is not proven is declared with it, or without a type.
 */
export function splitVariables(file: ts.SourceFile, split: Split, declaresUnproven: boolean): void {
  const isJs = isParsedAsJs(file);
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (ts.isIdentifier(node)) {
      const name = split.names.get(node.end);
      if (name) (node as { escapedText: ts.__String }).escapedText = ts.escapeLeadingUnderscores(name);
    } else if (ts.isVariableDeclarationList(node)) {
      const parts = node.declarations.flatMap((declaration) => {
        const variables = [...(split.variables.get(declaration.name.end) ?? [])];
        const added = variables.map(([name, { type, isProven }]) => {
          // Codegen gives a variable without a type that only holds `undefined` the slot of a number.
          const unprovenType = type === "undefined" ? "any" : undefined;
          return parsedDeclaration(declarationOf(name, isProven || declaresUnproven ? type : unprovenType, isJs), isJs);
        });
        return [declaration, ...added.map((part) => adoptNode(part, declaration.name, node))];
      });
      replaceNodes(node, "declarations", parts);
    } else if (ts.isObjectLiteralExpression(node)) {
      const parts = node.properties.map((property) => {
        if (!ts.isShorthandPropertyAssignment(property) || !split.names.has(property.name.end)) return property;
        const key = file.text.slice(property.name.getStart(), property.name.end);
        const text = `({ ${key}: ${split.names.get(property.name.end)} });`;
        const { expression } = parsedStatement(text, isJs) as ts.ExpressionStatement;
        const literal = skipOuterExpressions(expression) as ts.ObjectLiteralExpression;
        return adoptNode(literal.properties[0]!, property, node);
      });
      replaceNodes(node, "properties", parts);
    }
  };
  visit(file);
}

/** Put `nodes` in the place of the list `key` of `parent`, if they differ. */
export function replaceNodes<K extends string, T extends ts.Node>(
  parent: ts.Node & { readonly [key in K]: ts.NodeArray<T> },
  key: K,
  nodes: readonly T[],
): void {
  const old = parent[key];
  if (nodes.length === old.length && nodes.every((node, index) => node === old[index])) return;
  const list = ts.setTextRange(ts.factory.createNodeArray(nodes, old.hasTrailingComma), old);
  (parent as { [key in K]: ts.NodeArray<T> })[key] = list as never;
}
