// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";
import { boundNames } from "../checker/binder-names.js";
import type { AnalyzeOptions } from "../checker/index.js";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { declaredFlow, foundTypes } from "../ir/functions/found-types.js";
import { type ProgramGoal, provenTypes } from "../ir/functions/proven-types.js";

/**
 * How the standalone lane of the Prepared path analyzes the sources of a program. (#8948) With `isScript`, the entry is a
 * Script in spite of an `export`; without it, its syntax decides.
 */
export function standaloneSourceAnalysis(program: ProgramGoal = {}): AnalyzeOptions {
  const goal = { ...program, isScript: program.isScript || undefined };
  // One analysis of a program asks for the proven types first.
  const flows = new Map<ts.SourceFile, KnownTypes | undefined>();
  return {
    // (#7667) On the native dynamic lane a JSDoc tag types nothing (`syntacticAnnotation`), for the checker too.
    jsDocIsComment: true,
    requireIsOrdinary: true,
    // (#8886) An unannotated parameter is the dynamic value there, unless every call passes one primitive type.
    provenTypes: (program, sources, entry) => provenTypes(boundNames(program), sources, entry, goal, flows),
    // (#9554) What a value of a JavaScript file is does not come from TypeScript's inference. Like that, the flow takes
    // the built-ins for unchanged, also where another module could change them.
    findTypes: (source, checker, entry) =>
      foundTypes(
        flows.has(source)
          ? flows.get(source)
          : declaredFlow(source, checker, {
              isScript: source === entry ? goal.isScript : undefined,
              guardsKeys: goal.guardsKeys,
            }),
      ),
    // (#9018) So a program with a wrong type does what its JavaScript does.
    typesAreHints: true,
    // (#8467) A standalone realm has no host's globals, so its program's checker sees none.
    platform: "none",
  };
}
