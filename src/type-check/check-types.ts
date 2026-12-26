// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Which types the compiler can tell in a file, without compiling it: the type of every name, result and
// expression that `object-flow` finds, or the reason why it finds none. Data only, for the command line and an editor.
import type ts from "typescript";
import { analyzeMultiSource } from "../checker/index.js";
import { withoutRoot } from "../checker/multi-file-paths.js";
import { standaloneSourceAnalysis } from "../compiler/prepared-source-analysis.js";
import { type KnownTypes, knownTypesWhile } from "../ir/analysis/object-flow/known-types.js";
import { sealedLayouts } from "../ir/analysis/object-flow/sealed-layouts.js";
import { onlyModule, type ProgramModules, programModules } from "../ir/analysis/object-flow/program-modules.js";
import { createModuleExports, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { ts as api } from "../ts-api.js";
import { guessedProgram } from "./guessed-program.js";
import { addGuesses } from "./guesses.js";
import { headOf, placesOf } from "./places.js";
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

export interface Analysis {
  readonly entry: ts.SourceFile;
  readonly checker: ts.TypeChecker;
  readonly known: KnownTypes;
  readonly modules: ProgramModules;
  readonly exports: ModuleExports;
  /** In the program. */
  nameOfFile(source: ts.SourceFile): string;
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
  const placesIn = (source: ts.SourceFile): CheckedPlace[] => placesOf(source, analysis).map(({ place }) => place);
  const places = new Map([...modules.sources].map((source) => [nameOfFile(source), placesIn(source)]));
  if ([...places.values()].some((each) => each.some(({ unknown }) => unknown))) {
    const outside = guessedProgram(program, analysis);
    const guessed = outside === program ? undefined : analyze(outside, isWanted);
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
  return known && { entry: entryFile, checker, known, modules, exports, nameOfFile };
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

const syntaxProblem = ({ start = 0, length = 0, messageText }: ts.Diagnostic): SyntaxProblem => ({
  start,
  end: start + length,
  message: api.flattenDiagnosticMessageText(messageText, "\n"),
});
