// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";
import { librarySupply } from "../src/compiler/realm-library-supply.js";
import { BUILT_IN_EVAL_CAPTURE } from "../src/ir/eval/guarded-eval-call.js";
import { RUN_TEXTS } from "../src/shared/contracts/engine-abi.js";
import { suppliedText } from "../src/shared/written-over-source.js";
import { withWrittenForms } from "../src/test262/prepared-inlined-evals.js";

const setter = "export function setGlobal(key, value) { globalThis[key] = value; }";
const helper = "export function make(body) { return Function(body); }";

function rewrite(main: string, others: Record<string, string> = {}) {
  const options = {
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
    realmLibraries: [librarySupply("run-time-code", "", [RUN_TEXTS])],
  } as const;
  const files = { "main.js": main, ...others };
  const analyze = (graph: Record<string, string>) =>
    analyzeMultiSource(graph, "main.js", undefined, { ...standaloneSourceAnalysis(), ...options });
  const attempts: Record<string, string>[] = [];
  const reanalyze = (written: Record<string, string>) => {
    attempts.push(written);
    return analyze(written);
  };
  return { graph: withWrittenForms(files, analyze(files), reanalyze, options, new Set()), attempts };
}

it("analyzes a dynamic Function rewrite once even with a computed global write", () => {
  const { graph, attempts } = rewrite(helper, { "setter.js": setter });
  expect(graph.files["main.js"]).toContain(`${RUN_TEXTS}("%Function%", [body])`);
  const source = graph.ast.entryFile;
  expect(suppliedText(source, 0, source.end)).toBe(helper);
  expect(attempts).toEqual([graph.files]);
});

it("checks the whole graph when an earlier file needs a guarded eval", () => {
  const { graph, attempts } = rewrite(setter, {
    "eval.js": 'export function read() { return eval("42"); }',
    "helper.js": helper,
  });
  expect(attempts).toHaveLength(2);
  expect(attempts[0]["eval.js"]).not.toContain(BUILT_IN_EVAL_CAPTURE);
  expect(graph.files["eval.js"]).toContain(BUILT_IN_EVAL_CAPTURE);
  expect(graph.files["helper.js"]).toContain(RUN_TEXTS);
});

it("keeps a replaceable optional eval as a call even when the guarded pass has no edits", () => {
  const main = 'export function read() { return eval?.("42"); }';
  const { graph, attempts } = rewrite(main, { "setter.js": setter });
  expect(attempts).toHaveLength(1);
  expect(attempts[0]["main.js"]).not.toContain("eval?.");
  expect(graph.files["main.js"]).toBe(main);
  expect(graph.writtenOver.size).toBe(0);
});

it("retries a rebound eval even when the first pass made no edits", () => {
  const { graph, attempts } = rewrite('eval = () => 7; var z = eval("42");');
  expect(attempts).toHaveLength(1);
  expect(graph.files["main.js"]).toContain(BUILT_IN_EVAL_CAPTURE);
});

it("guards an eval that appears only inside a Function body", () => {
  const { graph, attempts } = rewrite(
    `var key = "eval"; globalThis[key] = t => t; var read = Function("return eval('42');");`,
  );
  expect(attempts).toHaveLength(2);
  expect(graph.files["main.js"]).toContain(BUILT_IN_EVAL_CAPTURE);
});
