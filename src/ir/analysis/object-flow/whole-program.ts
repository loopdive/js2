// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9782) The flow over all modules of a compiled program, which the layouts of its objects need
 * (`classes/sealed-program.ts`). Its result is shared, so the types of the JavaScript files come from it as well
 * (`compiler/prepared-source-analysis.ts`).
 */
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isValueBridgeFile } from "../../../shared/contracts/value-bridge-abi.js";
import { sourceConstructorMembers } from "../../../shared/intrinsic-prototype-writes.js";
import { anyNode } from "../../../shared/identifier-positions.js";
import { type BuildPreference, buildLimits } from "../../../shared/contracts/build-preference.js";
import type { ModuleExports } from "../../modules/module-export-resolution.js";
import { TYPED_ARRAYS } from "../../dynamic/number-memory-allocations.js";
import { leavesBuiltIns, libraryGlobals, ownSources, runsWithLibrary } from "../../realm-library/program-parts.js";
import { computedReadKey } from "../../realm/realm-member-writes.js";
import { AnalysisWork } from "./analysis-work.js";
import { mayMakeArray } from "./array-makers.js";
import { runsOnce } from "./contexts.js";
import { GivenUp } from "./given-up.js";
import { withHolders } from "./types-by-holder.js";
import type { ProgramFlow } from "./program-flow.js";
import { type Assumptions, type KnownTypes, knownTypesInTime, knownTypesWhile } from "./known-types.js";
import { ObjectStaticsAudit } from "./object-statics-audit.js";
import { programModules } from "./program-modules.js";
import { isPlainLiteral, whileLayoutsArePossible } from "./sealed-layouts.js";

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
  /** The program does not use a computed key to reach a writer of Object statics. */
  readonly keepsObjectStatics: boolean;
  /** Whether objects with a layout can come of it. */
  readonly hasLayouts: boolean;
  /**
   * Whether the flow over the module alone tells more about it. Where code gets a variable of the module that does not
   * import it by name, the variable counts here as one that anybody writes. (#10233) `eval`, `with` or `caller` in
   * another module opens the names of all.
   */
  knowsLessOf(source: ts.SourceFile): boolean;
}

interface Run {
  readonly isScript: boolean;
  readonly guardsKeys: boolean;
  readonly mostCalls: number;
  /** The program's files, then the names of the globals that its libraries define. */
  readonly parts: readonly unknown[];
  /** Undefined where the modules cannot be taken together, or the analysis takes too long. */
  readonly found: ProgramTypes | undefined;
}

/** The last run for each entry. */
const runs = new WeakMap<ts.SourceFile, Run>();

/** (#10704) Lets go of the last run for each of `files`. */
export const forgetProgramTypes = (files: readonly ts.SourceFile[]): void => files.forEach((file) => runs.delete(file));

/**
 * What is known of `program`; undefined where neither a layout nor a shorter program can come of it, or nothing is
 * known.
 */
export function programTypes(
  { sourceFiles, entry, isScript, guardsKeys = false, prefer }: WholeProgram,
  checker: ts.TypeChecker,
  exports: ModuleExports,
  givenUp = new GivenUp(prefer),
): ProgramTypes | undefined {
  const sources = ownSources(sourceFiles);
  const wantsLayouts = sources.some((source) => mayHaveLayouts(source, checker, prefer));
  if (!wantsLayouts && !sources.some(hasLongFunctions)) return undefined;
  const found = lastRun({ sources, sourceFiles, entry, isScript, guardsKeys }, checker, exports, givenUp);
  return found && { ...found, hasLayouts: wantsLayouts && found.hasLayouts };
}

type Runnable = Required<Omit<WholeProgram, "prefer">> & { readonly sources: readonly ts.SourceFile[] };

/**
 * A computed key can expose a writer via an inherited constructor, even when no literal
 * spells either name. Only for candidate programs, run the stricter bounded audit before
 * the layout analysis. Unknown calls, writes and exhausted budgets keep the general path.
 */
function objectStaticUse(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  assumptions: Assumptions,
): "absent" | "stable" | "unknown" {
  // The value bridge uses Object.keys for the host. Only a use in the program can benefit from this audit.
  if (
    !sources.some(
      (file) => !isValueBridgeFile(file.fileName) && sourceConstructorMembers(file, "Object").has("keys"),
    ) ||
    !sources.some((file) => anyNode(file, (node) => computedReadKey(node) !== undefined))
  )
    return "absent";
  const audit = new ObjectStaticsAudit(assumptions.guardsKeys);
  return knownTypesInTime(entry, checker, { ...assumptions, audit }) ? "stable" : "unknown";
}

/** The analysis itself, which goes on where layouts turn out to be impossible, as the texts need its end. */
function lastRun(
  { sources, sourceFiles, entry, isScript, guardsKeys }: Runnable,
  checker: ts.TypeChecker,
  exports: ModuleExports,
  givenUp: GivenUp,
): ProgramTypes | undefined {
  const suppliedGlobals = libraryGlobals(sourceFiles);
  const { mostCalls } = givenUp;
  const hasLibrary = runsWithLibrary(sourceFiles);
  const parts = [...sources, ...suppliedGlobals, hasLibrary];
  const last = runs.get(entry);
  const isSameRun = last?.isScript === isScript && last.guardsKeys === guardsKeys && last.mostCalls === mostCalls;
  if (isSameRun && isSameList(last.parts, parts)) return last.found;
  const modules = programModules({ sources, entry, isScript }, checker, exports);
  const keepsBuiltIns = sourceFiles.every((source) => leavesBuiltIns(source) || sources.includes(source));
  const known = { isCompiled: true, isScript, modules, guardsKeys, suppliedGlobals, hasLibrary, keepsBuiltIns };
  const assumptions = { ...known, ...givenUp };
  let statics: ReturnType<typeof objectStaticUse> | undefined;
  let hasLayouts = true;
  const follow = ({ leadingKeys }: ProgramFlow): void => {
    // (#9698) The program can put the text together, which its types tell once somebody may have it whole.
    if (statics === "unknown") leadingKeys.give("constructor", "open");
    // (#10719) `Object` can also stay as it is although the program finds it by that text.
    else if (statics === "stable") leadingKeys.giveFromParts("constructor");
  };
  const start = () => {
    const arePossible = whileLayoutsArePossible();
    hasLayouts = true;
    return (...state: Parameters<typeof arePossible>): boolean => {
      follow(state[0]);
      hasLayouts &&= arePossible(...state);
      return true;
    };
  };
  const analyze = (begin: Parameters<typeof knownTypesWhile>[0], more: Assumptions = {}) =>
    knownTypesWhile(begin, entry, checker, { ...assumptions, ...more });
  /** Without a look at the layouts, which the first analysis has decided on. */
  const startAgain =
    () =>
    (flow: ProgramFlow): boolean => {
      follow(flow);
      return true;
    };
  const types =
    modules &&
    givenUp.unless("whole program", sources, () => {
      statics = objectStaticUse(sources, entry, checker, assumptions);
      const joined = analyze(start);
      return joined && hasLayouts ? withHolders(joined, (more) => analyze(startAgain, more)) : joined;
    });
  const found = types && {
    keepsObjectStatics: statics === "stable",
    types,
    hasLayouts,
    knowsLessOf: (source: ts.SourceFile) => modules.handsOutVariable(source) || types.isDynamicOnlyElsewhere(source),
  };
  runs.set(entry, { isScript, guardsKeys, mostCalls, parts, found });
  return found;
}

export interface ReportedTypes {
  /** Undefined where the analysis takes too long, for a compile as well. */
  readonly types: KnownTypes | undefined;
  readonly work: AnalysisWork;
}

/** (#9864) The types for a report, which wants them also where neither a layout nor a shorter program comes of them. */
export function reportedTypes(
  { sourceFiles, entry, isScript, guardsKeys = false }: WholeProgram,
  checker: ts.TypeChecker,
  exports: ModuleExports,
): ReportedTypes | undefined {
  const modules = programModules({ sources: ownSources(sourceFiles), entry, isScript }, checker, exports);
  if (!modules) return undefined;
  const work = new AnalysisWork();
  const suppliedGlobals = libraryGlobals(sourceFiles);
  const assumptions = { isCompiled: true, isScript, modules, guardsKeys, suppliedGlobals, work };
  return { types: knownTypesInTime(entry, checker, assumptions), work };
}

const isSameList = (one: readonly unknown[], other: readonly unknown[]): boolean =>
  one.length === other.length && one.every((item, index) => item === other[index]);

/**
 * Whether the analysis of a program with `source`, which costs about as much as checking its types, can find something
 * that pays: a constructor of the program that `new` runs, an array (#10098, #10794), or a literal in code that can run
 * again. A build without optimizers looks for the first alone.
 */
function mayHaveLayouts(source: ts.SourceFile, checker: ts.TypeChecker, prefer: BuildPreference | undefined): boolean {
  const { optimizes } = buildLimits(prefer);
  return anyNode(source, (node) => {
    if (optimizes && (mayMakeArray(node) || (isPlainLiteral(node) && !runsOnce(node)))) return true;
    if (!api.isNewExpression(node)) return false;
    return !isGlobalName(node.expression, source, checker) || (optimizes && TYPED_ARRAYS.has(node.expression.text));
  });
}

/** (#9902) Fewer characters of functions are not worth the analysis that tells whether the program needs their texts. */
const LONG = 4_000;

/** Whether the functions of a JavaScript file, which keep their texts, are long together. */
function hasLongFunctions(source: ts.SourceFile): boolean {
  let length = 0;
  const isLong = (node: ts.Node): boolean => {
    if (!api.isFunctionLike(node) && !api.isClassLike(node)) return api.forEachChild(node, isLong) === true;
    return (length += node.end - node.pos) > LONG;
  };
  return (source.flags & api.NodeFlags.JavaScriptFile) !== 0 && isLong(source);
}

/** Whether `node` is a name that `source` does not declare, as in `new Map()`. */
const isGlobalName = (node: ts.Expression, source: ts.SourceFile, checker: ts.TypeChecker): node is ts.Identifier =>
  api.isIdentifier(node) &&
  !checker.getSymbolAtLocation(node)?.declarations?.some((declaration) => declaration.getSourceFile() === source);
