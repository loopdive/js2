// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiles and runs one of Node's test files on the Prepared standalone path: its row. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { errorText } from "../ir-census/pool.mts";
import { refusalOf, trapOf } from "../ir-census/prepared-outcome.mts";
import { type Entry, PREPARED_JS_OPTIONS, type Toolchain } from "../ir-census/prepared-toolchain.mts";
import { readThrownValue } from "../lib/wasm-exn-render.mjs";
import { NodeLibrary } from "../node-lib/lib-source.mts";
import { drainAndCaptureNativeStdout } from "../test262-native-drain.mjs";
import { loadTestGraph, type TestProgram } from "./graph.mts";
import { rejectedSources } from "./unverified.mts";
import { type Phase, verdictOf } from "./verdict.mts";

type CompileResult = Awaited<ReturnType<Entry["compileMulti"]>>;

interface Refusal {
  readonly refusal: string;
  /** The file of the program the compiler stopped in, where it names one. */
  readonly refusedIn?: string;
}

/** The compile of `program`: its result, or why there is none. */
async function compileTest(tools: Toolchain, program: TestProgram): Promise<CompileResult | Refusal> {
  let result: CompileResult;
  try {
    result = await tools.entry.compileMulti(program.files, program.entryKey, {
      ...PREPARED_JS_OPTIONS,
      projectResolutions: program.projectResolutions,
    });
  } catch (error) {
    return { refusal: `compiler crash: ${errorText(error)}` };
  }
  if (tools.entry.requiredPreparedEmission(result) && result.success) return result;
  return {
    refusal: refusalOf(tools.entry, result).detail ?? "refused without a detail",
    refusedIn: result.errors.find((error) => error.severity === "error")?.file,
  };
}

/** What the program threw or trapped with, or undefined when it and its microtasks returned. */
function runTest(tools: Toolchain, result: CompileResult): string | undefined {
  let instance: WebAssembly.Instance | undefined;
  try {
    instance = tools.runtime.instantiatePreparedArtifact(result).instance;
    (instance.exports.__module_init as (() => void) | undefined)?.();
    const drainError = drainAndCaptureNativeStdout(instance.exports, [], () => {});
    if (drainError) throw drainError;
    return undefined;
  } catch (error) {
    const { abort } = trapOf(tools.entry, result, instance, error);
    return abort ? `aborted: ${abort.detail}` : readThrownValue(error, { instance }).text;
  }
}

/** The row of `file` of the Node checkout at `checkout`; `enter` is told what the measurement is about to do. */
export async function measureFile(
  tools: Toolchain,
  checkout: string,
  file: string,
  enter: (phase: Phase) => void,
): Promise<object> {
  const path = join(checkout, "test", file);
  const flags = /\/\/ Flags:\s+(--.*)/.exec(readFileSync(path, "utf8"))?.[1]?.trim();
  const started = performance.now();
  const test = loadTestGraph(path, checkout, new NodeLibrary(checkout));
  enter("compile");
  const compiled = await compileTest(tools, test.program);
  const compileMs = Math.round(performance.now() - started);
  const { missingModules, conditionalModules, sources } = test;
  const refused = "refusal" in compiled ? compiled : undefined;
  let thrown: string | undefined;
  let unverified = test.unverified;
  if (!("refusal" in compiled) && missingModules.length + conditionalModules.length === 0) {
    enter("run");
    thrown = runTest(tools, compiled);
    if (thrown === undefined) unverified = [...unverified, ...rejectedSources(sources)];
  }
  return {
    file,
    ...verdictOf({ missingModules, conditionalModules, refusal: refused?.refusal, thrown, unverified }),
    missingModules,
    conditionalModules,
    ...refused,
    unverified,
    flags,
    compileMs,
  };
}
