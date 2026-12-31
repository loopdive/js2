// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";
import * as flow from "../src/ir/analysis/object-flow/whole-program.js";

it("decides once per graph, including where the modules need individual flows", () => {
  const survey = vi.spyOn(flow, "programTypes");
  const options = { ...standaloneSourceAnalysis(), allowJs: true, skipSemanticDiagnostics: true, indexedGlobals: true };
  try {
    for (const withObject of [false, true, false]) {
      survey.mockClear();
      const { sourceFiles, checker } = analyzeMultiSource(
        {
          "first.js": "export let a = 1;",
          "second.js": 'import {a} from "./first.js"; export let b = 2; export function total(){return a+b;}',
          "main.js":
            'import {total} from "./second.js"; let c = 3; total();' +
            (withObject ? "function Point(){this.x=1} new Point();" : ""),
        },
        "main.js",
        undefined,
        options,
      );
      const names = [];
      for (const source of sourceFiles)
        for (const statement of source.statements)
          if (ts.isVariableStatement(statement)) {
            const variable = statement.declarationList.declarations[0]!;
            names.push(variable.name.getText());
            expect(checker.getTypeAtLocation(variable).flags & ts.TypeFlags.Number).toBeTruthy();
          }
      expect(names.sort()).toEqual(["a", "b", "c"]);
      expect(survey).toHaveBeenCalledTimes(1);
      expect(survey.mock.results[0]!.value !== undefined).toBe(withObject);
    }
  } finally {
    survey.mockRestore();
  }
});
