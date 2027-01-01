// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { bindCommonJsAsOrdinaryNames } from "../checker/ordinary-require.js";
import { hideNamesFromGlobals } from "../checker/private-script-names.js";
import { ts } from "../ts-api.js";
import { ownChecker } from "../checker/own-checker.js";
import type { AnalyzeOptions } from "../checker/index.js";
import { GivenUp } from "../ir/analysis/object-flow/given-up.js";
import { type KnownTypes, knownTypesInTime } from "../ir/analysis/object-flow/known-types.js";
import { forgetProgramTypes, programTypes } from "../ir/analysis/object-flow/whole-program.js";
import { declaredFlow, foundTypes, moduleTypes } from "../ir/functions/found-types.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { type ProgramGoal, type ProofFlows, provenTypes } from "../ir/functions/proven-types.js";
import { isLibrarySource, isOnCompiledLibrary, ownSources } from "../ir/realm-library/program-parts.js";
import { watchedProgram } from "../ir/prepared-program/watched-program.js";
import { previousNumberDeclarations } from "../ir/prepared-program/numeric-program.js";
import { rememberNumbers } from "../ir/prepared-program/numeric-declarations.js";
import { declareOnly } from "../shared/script-global-names.js";

/**
 * How the standalone lane of the Prepared path analyzes the sources of a program. (#8948) With `isScript`, the entry is a
 * Script in spite of an `export`; without it, its syntax decides. (#10024) The analyses of one compile share `givenUp`.
 */
export function standaloneSourceAnalysis(program: ProgramGoal = {}, givenUp = new GivenUp()): AnalyzeOptions {
  const goal = { ...program, isScript: program.isScript || undefined };
  // One analysis of a program asks for the proven types first.
  let analyzed: readonly ts.SourceFile[] = [];
  let wholeProgram = wholeProgramFlow(goal, givenUp);
  let forProgram = programFlow(analyzed, goal, givenUp, wholeProgram);
  const flows = new Map<ts.SourceFile, KnownTypes | undefined>();
  const flowsForProofs: ProofFlows = {
    ofFile: (source, checker, assumptions) => {
      const types = givenUp.unless("file alone", [source], () =>
        knownTypesInTime(source, checker, { ...assumptions, ...givenUp }),
      );
      flows.set(source, types);
      return types;
    },
    ofProgram: (checker, sourceFiles, entry) => {
      const whole = wholeProgram(sourceFiles, checker, entry);
      if (!whole) return undefined;
      const files = new Set(ownSources(sourceFiles).filter((source) => !whole.knowsLessOf(source)));
      files.forEach((source) => flows.set(source, whole.types));
      return { types: whole.types, files };
    },
  };
  const startOver = (): void => {
    flows.clear();
    wholeProgram = wholeProgramFlow(goal, givenUp);
    forProgram = programFlow(analyzed, goal, givenUp, wholeProgram);
  };
  return {
    // (#7667) On the native dynamic lane a JSDoc tag types nothing (`syntacticAnnotation`), for the checker too.
    jsDocIsComment: true,
    prepareSource: (source, isEntry) => {
      // (#8573) No CommonJS loader exists: `require`, `module` and `exports` are names like any other.
      bindCommonJsAsOrdinaryNames(source);
      if (!isEntry || !goal.globalNames) return;
      declareOnly(source, goal.globalNames);
      hideNamesFromGlobals(source);
    },
    // (#8886) An unannotated parameter is the dynamic value there, unless every call passes one primitive type.
    provenTypes: (program, sources, entry) => {
      analyzed = sources;
      startOver();
      const numeric = watchedProgram && !goal.isScript && !goal.sharesRealm && !goal.guardsKeys && !goal.globalNames;
      const previous = numeric && previousNumberDeclarations(sources, entry);
      if (previous) return previous;
      const proven = provenTypes(ownChecker(program, entry), sources, entry, goal, flowsForProofs);
      if (numeric && !flows.size) rememberNumbers(sources, entry, proven);
      return proven;
    },
    // (#9554) What a value of a JavaScript file is does not come from TypeScript's inference. Like that, the flow takes
    // the built-ins for unchanged, also where another module could change them.
    findTypes: Object.assign(
      (source: ts.SourceFile, checker: ts.TypeChecker, entry: ts.SourceFile) =>
        flows.has(source) ? foundTypes(flows.get(source), checker) : forProgram(source, checker, entry),
      {
        forget: () => {
          forgetProgramTypes(analyzed);
          startOver();
        },
      },
    ),
    // (#9018) So a program with a wrong type does what its JavaScript does.
    typesAreHints: true,
    // (#8467) A standalone realm has no host's globals, so its program's checker sees none.
    platform: "none",
  };
}

type WholeProgramFlow = (
  sourceFiles: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  entry: ts.SourceFile,
) => ReturnType<typeof programTypes>;

/** (#9782, #10233) Even deciding against the flow visits all modules. Asked once per entry, including a negative answer. */
function wholeProgramFlow({ isScript, guardsKeys }: ProgramGoal, givenUp: GivenUp): WholeProgramFlow {
  let last: { entry: ts.SourceFile; whole: ReturnType<WholeProgramFlow> } | undefined;
  return (sourceFiles, checker, entry) => {
    if (last?.entry !== entry) {
      const program = { sourceFiles, entry, isScript: isScript ?? !ts.isExternalModule(entry), guardsKeys };
      last = { entry, whole: programTypes(program, checker, createModuleExports(checker, sourceFiles), givenUp) };
    }
    return last.whole;
  };
}

/** A module which the flow of the whole program knows less about still gets its own run. */
function programFlow(
  sourceFiles: readonly ts.SourceFile[],
  goal: ProgramGoal,
  givenUp: GivenUp,
  wholeProgram: WholeProgramFlow,
) {
  const { sharesRealm, guardsKeys } = goal;
  const together = !sharesRealm && ownSources(sourceFiles).length > 1;
  const libraries = new Set(sourceFiles.filter(isLibrarySource));
  return (source: ts.SourceFile, checker: ts.TypeChecker, entry: ts.SourceFile) => {
    const inProgram = together && !libraries.has(source);
    if (inProgram) {
      const whole = wholeProgram(sourceFiles, checker, entry);
      if (whole && !whole.knowsLessOf(source)) return foundTypes(whole.types, checker);
    }
    const isScript = source === entry ? goal.isScript : undefined;
    const hasLibrary = isOnCompiledLibrary(source) || libraries.size > (libraries.has(source) ? 1 : 0);
    const analyze = () =>
      givenUp.unless("file alone", [source], () =>
        declaredFlow(source, checker, { isScript, guardsKeys, hasLibrary, ...givenUp }),
      );
    return inProgram && !isScript && ts.isExternalModule(source) && source.flags & ts.NodeFlags.JavaScriptFile
      ? moduleTypes(source, checker, analyze)
      : foundTypes(analyze(), checker);
  };
}
