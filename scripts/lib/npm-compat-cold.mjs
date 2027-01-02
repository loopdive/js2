// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9435) The cold time of an npm-compat lane: package, driver and first call, in a fresh process.
import { measureCold } from "../../benchmarks/cold/measure.mjs";
import {
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_RESULT_EXPORT,
} from "../../tests/dogfood/npm-compat-perf-specs.mjs";

/**
 * @param {{ program: object, runtimeArgument?: number, inputText?: string }} lane
 * @param {Uint8Array} binary
 * @returns {Promise<{ coldWasmUs: number, coldNodeUs: number, coldWasmSteps: object, coldNodeSteps: object } | { coldDiagnostic: string }>} A lane whose cold runs
 *   fail keeps its warm figures and says why it has no cold ones.
 */
export async function measureLaneCold({ program, runtimeArgument, inputText, isAsync }, binary) {
  const args = runtimeArgument === undefined ? [1] : [1, runtimeArgument];
  try {
    const call = {
      entry: NPM_COMPAT_PERF_BENCHMARK_EXPORT,
      args,
      input: inputText,
      settled: isAsync ? NPM_COMPAT_PERF_RESULT_EXPORT : undefined,
    };
    const { js, builds } = await measureCold(program, [binary], call);
    const [wasm] = builds;
    return { coldWasmUs: wasm.us, coldNodeUs: js.us, coldWasmSteps: wasm.steps, coldNodeSteps: js.steps };
  } catch (error) {
    return { coldDiagnostic: error instanceof Error ? error.message : String(error) };
  }
}
