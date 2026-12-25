// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { AnalyzeOptions } from "../checker/index.js";
import type { TypeTrust } from "../checker/type-hints.js";
import { provenTypes } from "../ir/functions/proven-types.js";
import { trustedAnnotations } from "../ir/functions/trusted-annotations.js";
import { trustedMembers } from "../ir/soundness/trusted-members.js";

/** How the standalone lane of the Prepared path analyzes the sources of a program. */
export const STANDALONE_SOURCE_ANALYSIS: AnalyzeOptions = {
  // (#7667) On the native dynamic lane a JSDoc tag types nothing (`syntacticAnnotation`), for the checker too.
  jsDocIsComment: true,
  requireIsOrdinary: true,
  // (#8886) An unannotated parameter is the dynamic value there, unless every call passes one primitive type.
  provenTypes,
  // (#9018) So a program with a wrong type does what its JavaScript does.
  typesAreHints: true,
  // (#8467) A standalone realm has no host's globals, so its program's checker sees none.
  platform: "none",
};

/** (#9019) What the option `trustTypes` lets the compiler rely on. */
export const trustedTypes: TypeTrust = (program, sources, oracle, entry) => ({
  annotations: trustedAnnotations(program.getTypeChecker(), sources, oracle, entry),
  converted: trustedMembers(program, sources, oracle),
});
