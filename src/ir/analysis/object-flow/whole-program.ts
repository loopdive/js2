// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9782) The flow over all modules of a compiled program, which the layouts of its objects need
 * (`classes/sealed-program.ts`). It runs once, so the types of the JavaScript files come from it as well
 * (`compiler/prepared-source-analysis.ts`).
 */
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { anyNode } from "../../../shared/identifier-positions.js";
import { type BuildPreference, buildLimits } from "../../../shared/contracts/build-preference.js";
import type { ModuleExports } from "../../modules/module-export-resolution.js";
import { libraryGlobals, ownSources } from "../../realm-library/program-parts.js";
import { runsOnce } from "./contexts.js";
import { type Assumptions, type KnownTypes, knownTypesInTime, knownTypesWhile } from "./known-types.js";
import { type ProgramModules, programModules } from "./program-modules.js";
import { isPlainLiteral, whileLayoutsArePossible } from "./sealed-layouts.js";

/**
 * (#9445) Octane's programs take up to 6,000 calls and Acorn 31,000; a package that keeps every built-in in a table takes
 * millions, as each of them may be the setter that a store runs.
 */
const MOST_CALLS = 200_000;

export interface WholeProgram {
  /** All files, in the order in which they run. (#8373) Those of the realm's libraries are no part of the program. */
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly entry: ts.SourceFile;
  readonly isScript: boolean;
  readonly guardsKeys?: boolean;
  readonly prefer?: BuildPreference;
}

export interface ProgramTypes {
  readonly types: KnownTypes;
  /** Whether code gets a variable of the module that does not import it by name. It counts as one that anybody writes. */
  handsOutVariable(source: ts.SourceFile): boolean;
}

interface Run {
  readonly isScript: boolean;
  readonly guardsKeys: boolean;
  /** The program's files, then the names of the globals that its libraries define. */
  readonly parts: readonly unknown[];
  readonly found: ProgramTypes | undefined;
}

/** The last run for each entry. */
const runs = new WeakMap<ts.SourceFile, Run>();

/**
 * What is known of `program`; undefined where no layout can come of it, its modules cannot be taken together, or the
 * analysis takes too long.
 */
export function programTypes(
  { sourceFiles, entry, isScript, guardsKeys = false, prefer }: WholeProgram,
  checker: ts.TypeChecker,
  exports: ModuleExports,
): ProgramTypes | undefined {
  const sources = ownSources(sourceFiles);
  if (!sources.some((source) => mayHaveLayouts(source, checker, prefer))) return undefined;
  const suppliedGlobals = libraryGlobals(sourceFiles);
  const parts = [...sources, ...suppliedGlobals];
  const last = runs.get(entry);
  if (last?.isScript === isScript && last.guardsKeys === guardsKeys && isSameList(last.parts, parts)) return last.found;
  const modules = programModules({ sources, entry, isScript }, checker, exports);
  const assumptions = { ...assumed(isScript, guardsKeys, modules, suppliedGlobals), mostCalls: MOST_CALLS };
  const types = modules && knownTypesWhile(whileLayoutsArePossible(), entry, checker, assumptions);
  const found = types && { types, handsOutVariable: modules.handsOutVariable };
  runs.set(entry, { isScript, guardsKeys, parts, found });
  return found;
}

const assumed = (
  isScript: boolean,
  guardsKeys: boolean,
  modules: ProgramModules | undefined,
  suppliedGlobals: Assumptions["suppliedGlobals"],
): Assumptions => ({ isCompiled: true, isScript, modules, guardsKeys, suppliedGlobals });

/** (#9864) The same for a report, which wants the types also where no layout comes of them, and may take longer. */
export function reportedTypes(
  { sourceFiles, entry, isScript, guardsKeys = false }: WholeProgram,
  checker: ts.TypeChecker,
  exports: ModuleExports,
): KnownTypes | undefined {
  const modules = programModules({ sources: ownSources(sourceFiles), entry, isScript }, checker, exports);
  return (
    modules && knownTypesInTime(entry, checker, assumed(isScript, guardsKeys, modules, libraryGlobals(sourceFiles)))
  );
}

const isSameList = (one: readonly unknown[], other: readonly unknown[]): boolean =>
  one.length === other.length && one.every((item, index) => item === other[index]);

/**
 * Whether the analysis of a program with `source`, which costs about as much as checking its types, can find something
 * that pays: a constructor of the program that `new` runs, or a literal in code that can run again. A build without
 * optimizers does not look for the literals.
 */
function mayHaveLayouts(source: ts.SourceFile, checker: ts.TypeChecker, prefer: BuildPreference | undefined): boolean {
  const { optimizes } = buildLimits(prefer);
  return anyNode(source, (node) =>
    api.isNewExpression(node)
      ? !isGlobalName(node.expression, source, checker)
      : optimizes && isPlainLiteral(node) && !runsOnce(node),
  );
}

/** Whether `node` is a name that `source` does not declare, as in `new Map()`. */
const isGlobalName = (node: ts.Expression, source: ts.SourceFile, checker: ts.TypeChecker): boolean =>
  api.isIdentifier(node) &&
  !checker.getSymbolAtLocation(node)?.declarations?.some((declaration) => declaration.getSourceFile() === source);
