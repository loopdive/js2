// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { bindRequireResultsAsVariables } from "../checker/ordinary-require.js";
import { hideNamesFromGlobals } from "../checker/private-script-names.js";
import { ts } from "../ts-api.js";
import { ownChecker } from "../checker/own-checker.js";
import type { AnalyzeOptions } from "../checker/index.js";
import { GivenUp } from "../ir/analysis/object-flow/given-up.js";
import { type KnownTypes, knownTypesInTime } from "../ir/analysis/object-flow/known-types.js";
import { programTypes } from "../ir/analysis/object-flow/whole-program.js";
import { declaredFlow, foundTypes } from "../ir/functions/found-types.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { type ProgramGoal, provenTypes } from "../ir/functions/proven-types.js";
import { isLibrarySource, ownSources } from "../ir/realm-library/program-parts.js";
import { declareOnly } from "../shared/script-global-names.js";

/**
 * How the standalone lane of the Prepared path analyzes the sources of a program. (#8948) With `isScript`, the entry is a
 * Script in spite of an `export`; without it, its syntax decides. (#10024) The analyses of one compile share `givenUp`.
 */
export function standaloneSourceAnalysis(program: ProgramGoal = {}, givenUp = new GivenUp()): AnalyzeOptions {
  const goal = { ...program, isScript: program.isScript || undefined };
  // One analysis of a program asks for the proven types first.
  let sourceFiles: readonly ts.SourceFile[] = [];
  const flows = new Map<ts.SourceFile, KnownTypes | undefined>();
  /**
   * (#9782) The flow over the whole program, where its layouts need that one as well, or one over the file alone: also for
   * a module that hands out variables, whose types the other does not know.
   */
  const flowOver = (source: ts.SourceFile, checker: ts.TypeChecker, entry: ts.SourceFile): KnownTypes | undefined => {
    if (flows.has(source)) return flows.get(source);
    const { sharesRealm, guardsKeys } = goal;
    if (!sharesRealm && ownSources(sourceFiles).length > 1 && !isLibrarySource(source)) {
      const isScript = goal.isScript ?? !ts.isExternalModule(entry);
      const exports = createModuleExports(checker, sourceFiles);
      const whole = programTypes({ sourceFiles, entry, isScript, guardsKeys }, checker, exports, givenUp);
      if (whole?.hasLayouts && !whole.handsOutVariable(source)) return whole.types;
    }
    const isScript = source === entry ? goal.isScript : undefined;
    const hasLibrary = sourceFiles.some((each) => each !== source && isLibrarySource(each));
    return givenUp.unless("file alone", [source], () =>
      declaredFlow(source, checker, { isScript, guardsKeys, hasLibrary }),
    );
  };
  const flowForProofs: typeof knownTypesInTime = (source, ...rest) => {
    const types = givenUp.unless("file alone", [source], () => knownTypesInTime(source, ...rest));
    flows.set(source, types);
    return types;
  };
  return {
    // (#7667) On the native dynamic lane a JSDoc tag types nothing (`syntacticAnnotation`), for the checker too.
    jsDocIsComment: true,
    prepareSource: (source, isEntry) => {
      // (#8573) No CommonJS loader exists: a variable bound to `require("…")` is a variable, not an import alias.
      bindRequireResultsAsVariables(source);
      if (!isEntry || !goal.globalNames) return;
      declareOnly(source, goal.globalNames);
      hideNamesFromGlobals(source);
    },
    // (#8886) An unannotated parameter is the dynamic value there, unless every call passes one primitive type.
    provenTypes: (program, sources, entry) => {
      sourceFiles = sources;
      return provenTypes(ownChecker(program, entry), sources, entry, goal, flowForProofs);
    },
    // (#9554) What a value of a JavaScript file is does not come from TypeScript's inference. Like that, the flow takes
    // the built-ins for unchanged, also where another module could change them.
    findTypes: (source, checker, entry) => foundTypes(flowOver(source, checker, entry), checker),
    // (#9018) So a program with a wrong type does what its JavaScript does.
    typesAreHints: true,
    // (#8467) A standalone realm has no host's globals, so its program's checker sees none.
    platform: "none",
  };
}
