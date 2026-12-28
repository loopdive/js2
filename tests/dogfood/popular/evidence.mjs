// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { abortSiteOf, renderHarnessThrownText, safeStringifyThrown } from "../../../scripts/lib/wasm-exn-render.mjs";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT } from "../npm-compat-perf-specs.mjs";

const UNREADABLE_GUEST_ERROR = "WebAssembly.Exception (guest payload unavailable)";

// A trap can name the dynamic operation the Prepared path could not perform (#7486).
export function laneRuntimeError(error, instance, abortSites) {
  const site = abortSiteOf(instance, abortSites);
  const text = renderHarnessThrownText(error, instance);
  const reason = text === "[object WebAssembly.Exception]" ? UNREADABLE_GUEST_ERROR : text;
  return reason + (site ? ` (abort site in ${site.name}: ${site.detail})` : "");
}

// A trap can leave globals or memory partially updated. Keep the usual instance
// until a trap, then isolate each remaining input using the same compiled module.
export function compareModuleSamples(lane, module, instance, abortSites) {
  const restart = () => {
    instance = new WebAssembly.Instance(module, {});
    const { exports } = instance;
    if (typeof exports.__module_init === "function") exports.__module_init();
    lane.prepareRuntimeInput?.(exports);
    const batch = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
    if (typeof batch !== "function") throw new Error("missing " + NPM_COMPAT_PERF_BENCHMARK_EXPORT + " export");
    return batch;
  };
  // Each instance has its own exception tag. Read the payload before discarding it.
  const describe = (error) => {
    const reason = laneRuntimeError(error, instance, abortSites);
    instance = undefined;
    return reason;
  };
  return compareSamples(
    lane.sampleCount,
    lane.nodeOperation,
    instance?.exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT],
    restart,
    describe,
  );
}

// A measured binary need not export its exception tag. A separate diagnostic
// build may explain an opaque failure. Its score, bytes and timings are never published.
export async function replaySampleErrors(lane, tests, compile) {
  const opaque = tests?.cases.filter((input) => input.error === UNREADABLE_GUEST_ERROR);
  if (!opaque?.length) return [];
  const build = await compile(lane.program, {
    target: "standalone",
    unsupportedCode: "throw",
    exceptionKindExport: true,
  });
  if (!build.ok) throw new Error(build.error);
  const replay = compareModuleSamples(lane, new WebAssembly.Module(build.binary), undefined, build.abortSites);
  return opaque.map(({ seed }) => {
    const input = replay.cases.find((entry) => entry.seed === seed);
    return { seed, reason: input?.error ?? replay.reason ?? "the throw did not recur" };
  });
}

// (#10244) Compare one call per input, never a sum that could hide a pair of errors.
export function compareSamples(count, node, wasm, restart, describe = safeStringifyThrown) {
  const cases = [];
  for (let seed = 0; seed < count; seed++) {
    let expected;
    try {
      expected = node(seed, 0);
      if (!Number.isFinite(expected)) throw new Error("non-finite result");
    } catch (error) {
      return {
        kind: "api-workload",
        status: "blocked",
        reason: "Node reference failed: " + safeStringifyThrown(error),
        cases,
      };
    }
    let batch = wasm;
    if (!batch && restart) {
      try {
        batch = restart();
      } catch (error) {
        return {
          kind: "api-workload",
          status: "blocked",
          phase: "setup",
          reason: "Wasm setup failed: " + describe(error),
          cases,
        };
      }
    }
    try {
      const actual = batch(1, seed);
      cases.push({ seed, expected, actual, match: actual === expected });
    } catch (error) {
      cases.push({ seed, expected, match: false, error: describe(error) });
      if (restart) wasm = undefined;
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
