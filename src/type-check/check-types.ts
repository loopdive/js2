// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Which types the compiler can tell in a file, without compiling it: the type of every name, result and
// expression that `object-flow` finds, or the reason why it finds none. Data only, for the command line and an editor.
import type ts from "typescript";
import { analyzeMultiSource } from "../checker/index.js";
import { standaloneSourceAnalysis } from "../compiler/prepared-source-analysis.js";
import { type KnownTypes, knownTypesWhile } from "../ir/analysis/object-flow/known-types.js";
import type { Known } from "../ir/analysis/object-flow/known.js";
import { sealedLayouts } from "../ir/analysis/object-flow/sealed-layouts.js";
import { type Binding, importsFiles, isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { typeName } from "../ir/analysis/object-flow/type-name.js";
import { ts as api } from "../ts-api.js";

/** `unused`: no value ever gets there, because nothing in the file runs the code. */
export type TypeState = "one" | "several" | "unknown" | "unused";

/** Offsets in the text. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface Unknown {
  readonly reason: string;
  /** The place that the unknown value comes from; undefined where it is no place of the file. */
  readonly from?: Range;
}

export interface CheckedPlace extends Range {
  /** `result` is what a function returns, at its name or, without one, at its first token. */
  readonly kind: "parameter" | "variable" | "result" | "expression";
  /** What is declared, or the name or property that an expression reads; undefined for any other expression. */
  readonly name?: string;
  readonly state: TypeState;
  /** What is known: with the state `unknown`, the value can have any other type too. */
  readonly type: string;
  readonly unknown?: Unknown;
  /** Where TypeScript would write the type of a name or result; undefined where it allows none. */
  readonly annotationAt?: number;
}

/** A constructor or class, and why its objects cannot have fixed fields, if they cannot. */
export interface CheckedConstructor extends Range {
  readonly name: string;
  readonly refused?: string;
}

export interface SyntaxProblem extends Range {
  readonly message: string;
}

export interface TypeCheck {
  /** In the order of the text, the outer one first. Empty where the file has a syntax error. */
  readonly places: readonly CheckedPlace[];
  readonly constructors: readonly CheckedConstructor[];
  readonly syntaxProblems: readonly SyntaxProblem[];
}

/** The front end of a compile, without what only the lowering asks for. */
const ANALYSIS = {
  ...standaloneSourceAnalysis(false),
  provenTypes: undefined,
  skipSemanticDiagnostics: true,
  allowJs: true,
};

/** The file counts as the whole program unless it imports others. Undefined once `isWanted` denies the result. */
export function checkTypes(
  fileName: string,
  text: string,
  isWanted: () => boolean = () => true,
): TypeCheck | undefined {
  const entry = `./${fileName}`;
  const {
    entryFile: source,
    checker,
    syntacticDiagnostics,
  } = analyzeMultiSource({ [entry]: text }, entry, {}, ANALYSIS);
  if (syntacticDiagnostics.length > 0)
    return {
      places: [],
      constructors: [],
      syntaxProblems: syntacticDiagnostics.map(syntaxProblem),
    };
  const known = knownTypesWhile(isWanted, source, checker, {
    isCompiled: !importsFiles(source),
  });
  return (
    known && {
      places: placesOf(source, known),
      constructors: constructorsOf(source, known),
      syntaxProblems: [],
    }
  );
}

type Named = Range & Pick<CheckedPlace, "name">;

function placesOf(source: ts.SourceFile, known: KnownTypes): CheckedPlace[] {
  const places: CheckedPlace[] = [];
  const add = (kind: CheckedPlace["kind"], { name, ...range }: Named, what: Known, annotationAt?: number): void => {
    places.push({
      kind,
      name,
      ...range,
      ...stateOf(what),
      unknown: unknownOf(source, what),
      annotationAt,
    });
  };
  const annotationAt = (node: Binding): number | undefined =>
    api.isBindingElement(node) ? undefined : freeAt(source, node.name.end);
  const visit = (node: ts.Node): void => {
    if (isBinding(node) && api.isIdentifier(node.name))
      add(
        api.isParameter(node) ? "parameter" : "variable",
        nameOf(source, node.name),
        known.declared(node),
        annotationAt(node),
      );
    else if (isFunction(node) && !api.isConstructorDeclaration(node) && !api.isSetAccessorDeclaration(node))
      add(
        "result",
        { ...headOf(source, node), name: nameOfFunction(source, node) },
        known.declared(node),
        freeAt(source, closingParenthesis(node)),
      );
    if (api.isExpression(node) && !isNameOnly(node))
      add("expression", { ...rangeOf(source, node), name: nameRead(node) }, known.expression(node));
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

function unknownOf(source: ts.SourceFile, { open }: Known): Unknown | undefined {
  if (!open) return undefined;
  return {
    reason: open.reason,
    from: open.at === source ? undefined : headOf(source, open.at),
  };
}

const constructorsOf = (source: ts.SourceFile, known: KnownTypes): CheckedConstructor[] =>
  sealedLayouts(known).all.map((layout) => ({
    name: layout.name,
    ...headOf(source, layout.declaration),
    refused: "refused" in layout ? layout.refused : undefined,
  }));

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
function headOf(source: ts.SourceFile, node: ts.Node): Range {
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

const syntaxProblem = ({ start = 0, length = 0, messageText }: ts.Diagnostic): SyntaxProblem => ({
  start,
  end: start + length,
  message: api.flattenDiagnosticMessageText(messageText, "\n"),
});
