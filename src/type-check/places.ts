// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The names, results and expressions of a file, with what the analysis knows of each.
import type ts from "typescript";
import type { Known } from "../ir/analysis/object-flow/known.js";
import { type Binding, isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { typeName } from "../ir/analysis/object-flow/type-name.js";
import { ts as api } from "../ts-api.js";
import type { Analysis, CheckedPlace, Range, Unknown } from "./check-types.js";

type Named = Range & Pick<CheckedPlace, "name">;

/** A place with the declaration, function or expression that it is of. */
export interface PlaceOf {
  readonly place: CheckedPlace;
  readonly node: ts.Node;
}

/** In the order of the text, the outer one first. */
export function placesOf(
  source: ts.SourceFile,
  { known, nameOfFile }: Pick<Analysis, "known" | "nameOfFile">,
): PlaceOf[] {
  const places: PlaceOf[] = [];
  const add = (
    node: ts.Node,
    kind: CheckedPlace["kind"],
    { name, ...range }: Named,
    what: Known,
    annotationAt?: number,
  ): void => {
    const unknown = unknownOf(what, nameOfFile);
    places.push({ node, place: { kind, name, ...range, ...stateOf(what), unknown, annotationAt } });
  };
  const annotationAt = (node: Binding): number | undefined =>
    api.isBindingElement(node) ? undefined : freeAt(source, node.name.end);
  const visit = (node: ts.Node): void => {
    if (isBinding(node) && api.isIdentifier(node.name))
      add(
        node,
        api.isParameter(node) ? "parameter" : "variable",
        nameOf(source, node.name),
        known.declared(node),
        annotationAt(node),
      );
    else if (isFunction(node) && !api.isConstructorDeclaration(node) && !api.isSetAccessorDeclaration(node))
      add(
        node,
        "result",
        { ...headOf(source, node), name: nameOfFunction(source, node) },
        known.declared(node),
        freeAt(source, closingParenthesis(node)),
      );
    if (api.isExpression(node) && !isNameOnly(node))
      add(node, "expression", { ...rangeOf(source, node), name: nameRead(node) }, known.expression(node));
    api.forEachChild(node, visit);
  };
  for (const statement of writtenStatements(source)) visit(statement);
  return places;
}

/** Without those that the front end adds, such as the entry of an exported function: they stand at another's place. */
function writtenStatements({ statements }: ts.SourceFile): ts.Statement[] {
  let end = 0;
  return statements.filter((statement) => {
    const isWritten = statement.pos >= end;
    if (isWritten) end = statement.end;
    return isWritten;
  });
}

/** `at` where a type can be written: undefined where the text has one already. */
const freeAt = (source: ts.SourceFile, at: number): number | undefined =>
  /^\s*[?!:]/.test(source.text.slice(at, at + ANNOTATION_START)) ? undefined : at;

const ANNOTATION_START = 10;

/**
 * Where the parameter list ends: at its parenthesis, or behind the bare parameter of an arrow function. Read from the
 * text, since the front end takes the annotations out of the tree of a TypeScript file.
 */
export function closingParenthesis(fn: ts.SignatureDeclaration): number {
  const { end } = fn.parameters;
  const scanner = api.createScanner(api.ScriptTarget.Latest, true);
  scanner.setText(fn.getSourceFile().text, end);
  return scanner.scan() === api.SyntaxKind.CloseParenToken ? scanner.getTokenEnd() : end;
}

function stateOf(known: Known): Pick<CheckedPlace, "state" | "type"> {
  const type = typeName(known);
  if (known.open) return { state: "unknown", type };
  if (type === "") return { state: "unused", type: "never" };
  return { state: type.includes(" | ") ? "several" : "one", type };
}

function unknownOf({ open }: Known, nameOfFile: Analysis["nameOfFile"]): Unknown | undefined {
  if (!open) return undefined;
  const { at, reason } = open;
  const source = at.getSourceFile();
  return {
    reason,
    from: at === source ? undefined : { file: nameOfFile(source), ...headOf(source, at) },
  };
}

const rangeOf = (source: ts.SourceFile, node: ts.Node): Range => ({
  start: node.getStart(source),
  end: node.end,
});

const textOf = (source: ts.SourceFile, node: ts.Node): string => source.text.slice(node.getStart(source), node.end);

const nameOf = (source: ts.SourceFile, name: ts.Node): Named => ({
  ...rangeOf(source, name),
  name: textOf(source, name),
});

/** By its own name or by what it is stored in. */
function nameOfFunction(source: ts.SourceFile, fn: ts.SignatureDeclaration): string | undefined {
  const { parent } = fn;
  if (fn.name) return textOf(source, fn.name);
  if (api.isVariableDeclaration(parent) || api.isPropertyAssignment(parent)) return textOf(source, parent.name);
  return api.isBinaryExpression(parent) && parent.right === fn ? textOf(source, parent.left) : undefined;
}

function nameRead(node: ts.Expression): string | undefined {
  if (api.isIdentifier(node)) return node.text;
  return api.isPropertyAccessExpression(node) ? node.name.text : undefined;
}

/** What declares something at its name, so that an editor does not mark all of its code. */
export function headOf(source: ts.SourceFile, node: ts.Node): Range {
  if (isBinding(node)) return rangeOf(source, node.name);
  if (!api.isFunctionLike(node) && !api.isClassLike(node)) return rangeOf(source, node);
  if (node.name) return rangeOf(source, node.name);
  const { start } = rangeOf(source, node);
  return {
    start,
    end: Math.min(node.end, start + (/^\w+/.exec(source.text.slice(start, node.end))?.[0].length ?? 1)),
  };
}

/** An identifier that only names what it stands in, and has no value of its own there. */
function isNameOnly(node: ts.Node): boolean {
  const { parent } = node;
  if (!api.isIdentifier(node)) return false;
  if (api.isPropertyAccessExpression(parent)) return parent.name === node;
  if (api.isBindingElement(parent)) return parent.name === node || parent.propertyName === node;
  return (
    ((api.isPropertyAssignment(parent) || isBinding(parent) || api.isFunctionLike(parent) || api.isClassLike(parent)) &&
      parent.name === node) ||
    api.isLabeledStatement(parent) ||
    api.isBreakOrContinueStatement(parent) ||
    api.isImportOrExportSpecifier(parent) ||
    api.isImportClause(parent) ||
    api.isNamespaceImport(parent)
  );
}
