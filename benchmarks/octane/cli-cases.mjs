// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10511) Ordinary CLI programs. The suite registration would pull in the Octane
// harness. Keep the two kernels and their own correctness checks as classic scripts.
import { cachedBytes, MANIFEST } from "./fetch.mjs";

const ACTIONS = {
  deltablue: {
    iterations: 2000,
    prelude: "function alert(message) { throw new Error(message); }",
    run: "deltaBlue();",
    finish: "console.log(i);",
    publish: "globalThis.program = function () { deltaBlue(); };",
  },
  "navier-stokes": {
    iterations: 100,
    prelude: "",
    setup: "setupNavierStokes();",
    run: "runNavierStokes();",
    finish: "tearDownNavierStokes();\nconsole.log(nsFrameCounter);",
    direct: "checkResult(solver.getDens());",
    explicit: "checkResult.call({}, solver.getDens());",
  },
};

export const CLI_BENCHMARKS = Object.keys(ACTIONS);

export function provenShare(bench, types) {
  const counts = [types?.proven, types?.guessed, types?.dynamic];
  if (!counts.every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error("invalid type counts for " + bench);
  const total = types.proven + types.guessed + types.dynamic;
  if (!Number.isSafeInteger(total) || total === 0) throw new Error("invalid type total for " + bench);
  return types.proven / total;
}

function replaceOnce(source, from, to) {
  const parts = source.split(from);
  if (parts.length !== 2) throw new Error("expected exactly one Octane source match: " + from);
  return parts.join(to);
}

export function cliPair(bench, read = cachedBytes) {
  const action = ACTIONS[bench];
  const { files, minReps, suiteName } = MANIFEST.benchmarks[bench];
  const source = read(files[0])?.toString("utf8");
  if (!source) throw new Error("Missing or changed " + files[0] + ". Run node benchmarks/octane/fetch.mjs");
  const registration = new RegExp("^var " + suiteName + " = new BenchmarkSuite\\([\\s\\S]*?\\]\\);", "m");
  const body = replaceOnce(source, registration, "");
  const { iterations, prelude, setup = "", run, finish, publish, direct, explicit } = action;
  if (iterations < minReps) throw new Error("would skip validation of " + bench);
  const loop = `for (var i = 0; i < ${iterations}; i++) ${run}`;
  const base = [prelude, body, setup, loop, finish, ""].join("\n");
  const changed = publish ? replaceOnce(base, loop, publish + "\n" + loop) : replaceOnce(base, direct, explicit);
  return { base, changed, expected: String(iterations) };
}
