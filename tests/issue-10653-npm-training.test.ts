// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { checkTrainingInputs, trainingSeed, trainPackage } from "../scripts/lib/npm-compat-training.mjs";
import { NPM_COMPAT_PERF_SPECS } from "./dogfood/npm-compat-perf-specs.mjs";

const mode = { native: true, partial: false };
it("restricts profile training to explicit, unpublished native comparisons", () => {
  expect(trainingSeed([], mode)).toBeUndefined();
  expect(trainingSeed(["--native-train-seed=42"], mode)).toBe(42);
  expect(trainingSeed(["--native-train-seed", "0"], mode)).toBe(0);
  for (const arg of ["", "4.5", "NaN", "1e2", "4294967296", "--no-write"]) {
    expect(() => trainingSeed(["--native-train-seed", arg], mode)).toThrow();
  }
  expect(() => trainingSeed(["--native-train-seed"], mode)).toThrow();
  expect(() => trainingSeed(["--native-train-seed=1", "--native-train-seed=2"], mode)).toThrow();
  for (const other of [{ native: false }, { partial: true }]) {
    expect(() => trainingSeed(["--native-train-seed=7"], { ...mode, ...other })).toThrow();
  }
});

it("keeps all TypeScript training comments out of the measured batch", () => {
  const spec = NPM_COMPAT_PERF_SPECS.typescript;
  const input = (seed: number, i: number) => spec.dynamicInput(spec.staticInput, seed, i);
  expect(() => checkTrainingInputs(input, 41, 4381, 11)).toThrow(/shares an input/);
  expect(() => checkTrainingInputs(input, 42, 4381, 110)).not.toThrow();
  expect(() => checkTrainingInputs((s: number, i: number) => String(i === 70 ? 0 : s + i), 0, 100, 71)).toThrow(
    /shares an input/,
  );
});

const lane = {
  inputForSeed: (seed: number, i: number) => seed + "-" + i,
  runtimeArgument: 10,
  nodeOperation: (seed: number, i: number) => seed + i,
};
it("checks both profiled batches, keeps the measured seed separate and rejects unavailable inputs", () => {
  const args: unknown[] = [];
  const train = trainPackage(lane, 7, (_exe: string, run: unknown) => {
    args.push(run);
    return { result: "720", sampleResult: "720" };
  });
  const [file] = train("app", "dir");
  expect(args).toEqual([{ seed: 7, argument: 32, samples: 1, profileFile: file }]);
  expect(lane.runtimeArgument).toBe(10);
  expect(() => trainPackage(lane, 10)).toThrow();
  expect(() => trainPackage({ ...lane, inputForSeed: () => "same" }, 7)).toThrow(/shares an input/);
  expect(() => trainPackage({ ...lane, inputForSeed: () => ({}) }, 7)).toThrow(/string inputs/);
  expect(() => trainPackage({ ...lane, runtimeArgument: undefined }, 7)).toThrow();
  for (const key of ["result", "sampleResult"])
    for (const wrong of ["NaN", "721", undefined]) {
      const bad = trainPackage(lane, 7, () => ({ result: "720", sampleResult: "720", [key]: wrong }));
      expect(() => bad("app", "dir")).toThrow(/checksum mismatch/);
    }
});
