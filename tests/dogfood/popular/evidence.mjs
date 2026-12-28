// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10244) Compare one call per input, never a sum that could hide a pair of errors.
export function compareSamples(count, node, wasm) {
  const cases = [];
  for (let seed = 0; seed < count; seed++) {
    let expected;
    try {
      expected = node(seed, 0);
      if (!Number.isFinite(expected)) throw new Error("non-finite result");
    } catch (error) {
      return { kind: "api-workload", status: "blocked", reason: "Node reference failed: " + String(error), cases };
    }
    try {
      const actual = wasm(1, seed);
      cases.push({ seed, expected, actual, match: actual === expected });
    } catch (error) {
      cases.push({ seed, expected, match: false, error: String(error) });
    }
  }
  return {
    kind: "api-workload",
    status: "measured",
    passed: cases.filter((c) => c.match).length,
    total: cases.length,
    cases,
  };
}

export function sampleEvidence(perf) {
  const lane = perf?.lanes?.standaloneDynamic ?? {};
  return (
    lane.apiTests ?? {
      kind: "api-workload",
      status: "blocked",
      reason: lane.diagnostic ?? "Dynamic comparison did not run",
    }
  );
}

// Only check a real type consumer. These packages contain no JS entry to time.
const consumers = {
  "@types/node": 'import type { Stats } from "node:fs"; declare const file: Stats; const value: number = file.size;',
  "type-fest": 'import type { PartialDeep } from "type-fest"; const value: PartialDeep<{x:{y:number}}> = {x:{}};',
  "undici-types":
    'import type { Response } from "undici-types"; declare const response: Response; const value: number = response.status;',
};

export async function checkDeclarations(name, driverRoot) {
  const { default: ts } = await import("typescript");
  const options = {
    noEmit: true,
    strict: true,
    skipLibCheck: false,
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ESNext,
    typeRoots: [driverRoot + "/node_modules/@types"],
    types: name === "type-fest" ? [] : ["node"],
  };
  const host = ts.createCompilerHost(options);
  const consumer = driverRoot + "/test.mts";
  const read = host.readFile.bind(host);
  host.readFile = (file) => (file === consumer ? consumers[name] : read(file));
  const find = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) =>
    file === consumer ? ts.createSourceFile(file, consumers[name], ts.ScriptTarget.ESNext) : find(file, ...args);
  const program = ts.createProgram([consumer], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const seen = program
    .getSourceFiles()
    .some((file) => file.fileName.startsWith(driverRoot + "/node_modules/" + name + "/"));
  const ok = seen && diagnostics.length === 0;
  const diagnostic = diagnostics.length
    ? ts.flattenDiagnosticMessageText(diagnostics[0].messageText, " ")
    : seen
      ? undefined
      : "No declaration loaded";
  return {
    kind: "declaration-check",
    status: ok ? "typechecked" : "type-error",
    reason: diagnostic ?? "TypeScript consumer passed. No JavaScript entry.",
  };
}
