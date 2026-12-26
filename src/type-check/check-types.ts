// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Which types the compiler can tell in a file, without compiling it: the type of every name, result and
// expression that `object-flow` finds, or the reason why it finds none. Data only, for the command line and an editor.
import type ts from "typescript";
import { analyzeMultiSource } from "../checker/index.js";
import { withoutRoot } from "../checker/multi-file-paths.js";
import { standaloneSourceAnalysis } from "../compiler/prepared-source-analysis.js";
import { type KnownTypes, knownTypesWhile } from "../ir/analysis/object-flow/known-types.js";
import type { Known } from "../ir/analysis/object-flow/known.js";
import { sealedLayouts } from "../ir/analysis/object-flow/sealed-layouts.js";
import { onlyModule, type ProgramModules, programModules } from "../ir/analysis/object-flow/program-modules.js";
import { type Binding, isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { typeName } from "../ir/analysis/object-flow/type-name.js";
import { createModuleExports, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { ts as api } from "../ts-api.js";
import { guessedProgram } from "./guessed-program.js";
import { declarationsOf, type SourceProgram } from "./program-files.js";

/**
 * `guessed`: what holds for as long as code outside uses the exports as the program itself does (`guessed-program.ts`).
 * `unused`: no value ever gets there, because nothing in the file runs the code.
 */
export type TypeState = "one" | "several" | "guessed" | "unknown" | "unused";

/** Offsets in the text. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface FilePlace extends Range {
  /** The name of the file in the program. */
  readonly file: string;
}

export interface Unknown {
  readonly reason: string;
  /** The place that the unknown value comes from; undefined where it is no place of the program. */
  readonly from?: FilePlace;
}

export interface CheckedPlace extends Range {
  /** `result` is what a function returns, at its name or, without one, at its first token. */
  readonly kind: "parameter" | "variable" | "result" | "expression";
  /** What is declared, or the name or property that an expression reads; undefined for any other expression. */
  readonly name?: string;
  readonly state: TypeState;
  /** What is known: with the state `unknown`, the value can have any other type too. */
  readonly type: string;
  /** Why nothing is certain, with the state `unknown` or `guessed`. */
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

/** Of one file of a program. */
export interface TypeCheck {
  readonly text: string;
  /** In the order of the text, the outer one first. Empty where the file has a syntax error. */
  readonly places: readonly CheckedPlace[];
  readonly constructors: readonly CheckedConstructor[];
  readonly syntaxProblems: readonly SyntaxProblem[];
  /** The TypeScript declarations that the guesses in it go by. */
  readonly declarations: readonly string[];
}

/** By the names of the files in the program, the entry last. */
export type ProgramCheck = ReadonlyMap<string, TypeCheck>;

/** The front end of a compile, without what only the lowering asks for. */
const ANALYSIS = {
  ...standaloneSourceAnalysis(),
  provenTypes: undefined,
  skipSemanticDiagnostics: true,
  allowJs: true,
};

interface Analysis {
  readonly entry: ts.SourceFile;
  readonly known: KnownTypes;
  readonly modules: ProgramModules;
  readonly exports: ModuleExports;
  readonly nameOfFile: NameOfFile;
}

/**
 * The files that the entry imports count as the whole program with it, as in a compile. Undefined once `isWanted` denies
 * the result. Where the analysis cannot take the modules together, as in a cycle of imports, it takes only the entry.
 */
export function checkTypes(program: SourceProgram, isWanted: () => boolean = () => true): ProgramCheck | undefined {
  const analysis = analyze(program, isWanted);
  if (!analysis || "size" in analysis) return analysis;
  const { modules, nameOfFile } = analysis;
  const constructors = sealedLayouts(analysis.known).all;
  const places = new Map([...modules.sources].map((source) => [nameOfFile(source), placesOf(source, analysis)]));
  if ([...places.values()].some((each) => each.some(({ unknown }) => unknown))) {
    const outside = guessedProgram(program, analysis);
    const guessed = outside && analyze(outside, isWanted);
    if (!isWanted()) return undefined;
    if (guessed && !("size" in guessed)) addGuesses(places, guessed);
  }
  const declarations = declarationsOf(program);
  const checkOf = (source: ts.SourceFile): TypeCheck => ({
    text: source.text,
    places: places.get(nameOfFile(source))!,
    constructors: constructors.flatMap((layout) => constructorIn(source, layout)),
    syntaxProblems: [],
    declarations,
  });
  return new Map([...modules.sources].map((source) => [nameOfFile(source), checkOf(source)]));
}

/** A program with a syntax error gives a check already. */
function analyze(
  { files, entry, resolutions }: SourceProgram,
  isWanted: () => boolean,
): Analysis | ProgramCheck | undefined {
  const ast = analyzeMultiSource(files, entry, undefined, ANALYSIS, resolutions);
  const { entryFile, checker, sourceFiles, syntacticDiagnostics } = ast;
  const names = new Map(Object.keys(files).map((name) => [withoutRoot(name), name]));
  const nameOfFile = ({ fileName }: ts.SourceFile): string => names.get(withoutRoot(fileName))!;
  if (syntacticDiagnostics.length > 0) return new Map(sourceFiles.map((file) => [nameOfFile(file), unread(file, ast)]));
  const isScript = !api.isExternalModule(entryFile);
  const order = {
    sources: sourceFiles,
    entry: entryFile,
    isScript,
    allowsMissing: true,
  };
  const exports = createModuleExports(checker, sourceFiles);
  const modules = programModules(order, checker, exports) ?? onlyModule(entryFile);
  const known = knownTypesWhile(isWanted, entryFile, checker, {
    isCompiled: modules.isComplete,
    modules,
  });
  return known && { entry: entryFile, known, modules, exports, nameOfFile };
}

/** Adds what `guessed` tells of the same places, unless it knows no type there or does not run the code. */
function addGuesses(places: ReadonlyMap<string, CheckedPlace[]>, guessed: Analysis): void {
  for (const source of guessed.modules.sources) {
    const proven = places.get(guessed.nameOfFile(source));
    if (!proven) continue;
    placesOf(source, guessed).forEach(({ state, type }, index) => {
      const place = proven[index]!;
      if (place.unknown && (state === "one" || state === "several"))
        proven[index] = { ...place, state: "guessed", type };
    });
  }
}

const unread = (
  source: ts.SourceFile,
  { syntacticDiagnostics }: { readonly syntacticDiagnostics: readonly ts.Diagnostic[] },
): TypeCheck => ({
  text: source.text,
  places: [],
  constructors: [],
  syntaxProblems: syntacticDiagnostics.filter(({ file }) => file === source).map(syntaxProblem),
  declarations: [],
});

type Named = Range & Pick<CheckedPlace, "name">;

type NameOfFile = (source: ts.SourceFile) => string;

function placesOf(source: ts.SourceFile, { known, nameOfFile }: Analysis): CheckedPlace[] {
  const places: CheckedPlace[] = [];
  const add = (kind: CheckedPlace["kind"], { name, ...range }: Named, what: Known, annotationAt?: number): void => {
    places.push({
      kind,
      name,
      ...range,
      ...stateOf(what),
      unknown: unknownOf(what, nameOfFile),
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

function unknownOf({ open }: Known, nameOfFile: NameOfFile): Unknown | undefined {
  if (!open) return undefined;
  const { at, reason } = open;
  const source = at.getSourceFile();
  return {
    reason,
    from: at === source ? undefined : { file: nameOfFile(source), ...headOf(source, at) },
  };
}

function constructorIn(
  source: ts.SourceFile,
  layout: ReturnType<typeof sealedLayouts>["all"][number],
): CheckedConstructor[] {
  const { name, declaration } = layout;
  if (declaration.getSourceFile() !== source) return [];
  return [
    {
      name,
      ...headOf(source, declaration),
      refused: "refused" in layout ? layout.refused : undefined,
    },
  ];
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
