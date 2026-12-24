// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { AnalyzeOptions } from "../checker/index.js";
import { numberDeclarations } from "../ir/functions/number-parameters.js";

/** How the standalone lane of the Prepared path analyzes the sources of a program. */
export const STANDALONE_SOURCE_ANALYSIS: AnalyzeOptions = {
  // (#7667) On the native dynamic lane a JSDoc tag types nothing (`syntacticAnnotation`), for the checker too.
  jsDocIsComment: true,
  requireIsOrdinary: true,
  // (#8886) An unannotated parameter is the dynamic value there, unless every call passes a number.
  numberDeclarations,
  // (#9018) So a program with a wrong type does what its JavaScript does.
  typesAreHints: true,
  // (#8467) A standalone realm has no host's globals, so its program's checker sees none.
  platform: "none",
};
