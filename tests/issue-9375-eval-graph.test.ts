// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import * as dynamic from "../src/ir/eval/literal-dynamic-code.js";
import * as bindings from "../src/ir/realm/builtin-global-binding.js";
import { withWrittenForms } from "../src/test262/prepared-inlined-evals.js";

it.each(["x + 1", 'eval("x")', 'Function("return 1")()', '(function(){}).constructor("return 1")()'])(
  "checks replacement only for direct eval and discovers dynamic functions in a dependency: %s",
  (expression) => {
    const files = {
      "./entry.js": 'import {read} from "./dep.js"; export const result=read(2);',
      "./dep.js": `export function read(x){return ${expression};}`,
    };
    const options = { allowJs: true, skipSemanticDiagnostics: true, target: "standalone", ir: true } as const;
    const analyze = (graph: Record<string, string>) => analyzeMultiSource(graph, "entry.js", undefined, options);
    const ast = analyze(files);
    const texts = vi.spyOn(dynamic, "literalFunctionTexts");
    const ask = vi.spyOn(bindings, "rebindsGlobal");
    try {
      const result = withWrittenForms(files, ast, analyze, options, new Set());
      expect(ask.mock.calls.some(([, , name]) => name === "eval")).toBe(expression.startsWith("eval("));
      if (expression === "x + 1") {
        expect(result.files).toBe(files);
        expect(texts).not.toHaveBeenCalled();
      } else expect(texts).toHaveBeenCalled();
    } finally {
      texts.mockRestore();
      ask.mockRestore();
    }
  },
);
