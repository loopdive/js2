// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { AnalyzeOptions } from "../checker/index.js";
import { provenTypes } from "../ir/functions/proven-types.js";

/**
 * How the standalone lane of the Prepared path analyzes the sources of a program. With `scriptGoal` the entry is a Script
 * in spite of an `export`, so its `var`s are properties of the global object (#8948). `isLibrary`: programs run on the sources
 * that this compile does not see.
 */
export const standaloneSourceAnalysis = (scriptGoal: boolean, isLibrary?: boolean): AnalyzeOptions => ({
  // (#7667) On the native dynamic lane a JSDoc tag types nothing (`syntacticAnnotation`), for the checker too.
  jsDocIsComment: true,
  requireIsOrdinary: true,
  // (#8886) An unannotated parameter is the dynamic value there, unless every call passes one primitive type.
  provenTypes: (checker, sources, entry) =>
    provenTypes(checker, sources, entry, { isScript: scriptGoal || undefined, isLibrary }),
  // (#9018) So a program with a wrong type does what its JavaScript does.
  typesAreHints: true,
  // (#8467) A standalone realm has no host's globals, so its program's checker sees none.
  platform: "none",
});
