// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import {
  compileMulti,
  linearResult,
  requiredPreparedFinalArtifactObservation,
  sharedLinearEmission,
} from "../src/test262/test262-prepared-entry.js";

it("keeps both modules for measurement when only one precomputes the initial binding", async () => {
  const { files, entry } = typedEntryProgram("let state = 17; export function run(n) { return state += n; }", [
    { name: "run", arity: 1 },
  ]);
  const gc = await compileMulti({ ...files }, entry, {
    allowJs: true,
    target: "standalone",
    besideLinear: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const pair = sharedLinearEmission(gc);
  if (!pair) throw new Error("Missing linear module");
  expect(pair.omittedSteps).toEqual([]);
  expect([gc.startedWhileCompiling, pair.result.startedWhileCompiling]).toEqual([true, false]);
  expect(linearResult(gc)).toBeUndefined();
  for (const module of [gc, pair.result]) {
    const observation = requiredPreparedFinalArtifactObservation(module);
    if (!observation) throw new Error("Missing module snapshot");
    observation.binary.fill(0);
    expect(requiredPreparedFinalArtifactObservation(module)?.binary).toEqual(module.binary);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(module.binary as BufferSource));
    const { run, __module_init } = exports as { run(n: number): number; __module_init?(): void };
    __module_init?.();
    expect([run(4), run(2)]).toEqual([21, 23]);
  }
  gc.startedWhileCompiling = pair.result.startedWhileCompiling;
  expect(linearResult(gc, "open")).toBeUndefined();
  pair.result.binary[0] = 0xff;
  expect(requiredPreparedFinalArtifactObservation(pair.result)).toBeUndefined();
}, 60_000);
