// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * #5283 — `legacyBodyEmitted` is a RECEIPT, not a prediction.
 *
 * Before this slice the flag fell back to "a legacy body was available and we
 * did not skip it" for every non-R2 row, which read `true` on units where no
 * direct pass ran at all. Two sources produced such a row, by two different
 * mechanisms, and both are pinned here:
 *
 *  - path 1, an ambient `declare namespace` counted as module-init population;
 *  - path 2, the JSON-import rewrite's SYNTHESIZED `declare const data: any;`,
 *    which is why re-parsing that file's own text shows an empty population
 *    while the compile still minted a module-init terminal.
 *
 * The headline assertion is the compiler's own detector — the route audit's
 * `missing-legacy-entry-evidence` violation ("terminal reports a legacy body
 * without entering an audited direct-body root") — rather than a hand-rolled
 * `legacyBodyEmitted && directBodyEmissions === 0` filter, which counts unit
 * kinds whose accounting was never migrated to receipts and is a wrong proxy.
 *
 * What this slice does NOT do: both mechanisms put an AMBIENT statement in the
 * module-init population, so both sources still mint a module-init terminal
 * that has nothing to execute. Removing ambient statements from
 * `collectModuleInitPopulation` was measured and REVERTED — that population is
 * also the R1 inventory's SCAN list, and the import resolver's wrappers
 * (`declare namespace events { class EventEmitter … }`) are discovered through
 * it, so the narrow skip silently emptied `inventory.classes` of two synthetic
 * import-wrapper classes and turned two `tests/issue-3520-*` pins red.
 * Splitting "executable population" from "scan roots" belongs in
 * `src/ir/identity.ts`, outside this slice.
 */

import { describe, expect, it } from "vitest";
import { collectModuleInitPopulation } from "../src/ir/modules/module-init.js";
import { ts } from "../src/ts-api.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#5283 legacy-body receipt truth", () => {
  /**
   * The residual, pinned as a FACT rather than as a fix: an ambient statement
   * is still module-init population today, which is what mints a terminal for a
   * source with nothing to execute. This assertion exists so the follow-up that
   * splits the scan list from the executable list has to come here and say so.
   */
  describe("collectModuleInitPopulation (residual)", () => {
    const populationOf = (text: string): ts.SyntaxKind[] =>
      collectModuleInitPopulation(ts.createSourceFile("probe.ts", text, ts.ScriptTarget.ES2022, true)).map(
        (statement) => statement.kind,
      );

    it("still counts ambient declarations, which is why the terminal is still minted", () => {
      expect(populationOf("declare namespace Host {\n  class Box {}\n}\n")).toEqual([ts.SyntaxKind.ModuleDeclaration]);
      expect(populationOf("declare const data: any;\n")).toEqual([ts.SyntaxKind.VariableStatement]);
    });

    it("keeps statements that actually run, including a non-ambient namespace", () => {
      expect(populationOf("namespace N {\n  export const x = 1;\n}\n")).toEqual([ts.SyntaxKind.ModuleDeclaration]);
      expect(populationOf("const x = 1;\n")).toEqual([ts.SyntaxKind.VariableStatement]);
      expect(populationOf("console.log(1);\n")).toEqual([ts.SyntaxKind.ExpressionStatement]);
    });
  });
});

describe("#5283 legacy-body receipt truth", () => {
  itAnswersAsNode([
    [
      "ambient namespace only",
      `declare namespace Host {
  class Box {
    constructor();
  }
}

export function k(): number {
  return 1;
}`,
      { k: [] },
    ],
    [
      "runtime namespace",
      `namespace N {
  export const x = 1;
}

export function h(): number {
  return N.x;
}`,
      { h: [] },
    ],
  ]);
});
