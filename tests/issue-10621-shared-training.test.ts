// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { compileSharedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { collectPropertyReadProfile } from "../src/backend/wasmgc/program/property-read-profile.js";

type Build = Awaited<ReturnType<typeof compileSharedBenchmark>>["linear"];

function run(build: Build) {
  if (!build.ok) throw new Error(build.error);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
  const api = instance.exports as { run(n: number): number; __module_init?(): void };
  api.__module_init?.();
  expect(api.run(1000)).toEqual(1500);
  return instance;
}

it("trains the linear module against its own bytes and isolates a stale profile", async () => {
  const program = typedEntryProgram(
    `
    export function run(n) {
      const pair = [{x: 1}, {x: 2}];
      let total = 0;
      for (let i=0; i<n; i++) total += pair[i&1].x;
      return total;
    }`,
    [{ name: "run", arity: 1 }],
  );
  const plain = await compileSharedBenchmark(program, {});
  const training = await compileSharedBenchmark(program, { linearPropertyReadProfiling: { mode: "instrument" } });
  if (!plain.linear.ok) throw new Error(plain.linear.error);
  const profile = collectPropertyReadProfile(run(training.linear));
  expect(profile.moduleSha256).toBe(createHash("sha256").update(plain.linear.binary).digest("hex"));
  expect(() => collectPropertyReadProfile(run(training.standalone))).toThrow(/training exports/);
  const trained = await compileSharedBenchmark(program, { linearPropertyReadProfiling: { mode: "use", profile } });
  run(trained.linear);
  run(trained.standalone);
  const stale = await compileSharedBenchmark(program, {
    linearPropertyReadProfiling: { mode: "use", profile: { ...profile, moduleSha256: "0".repeat(64) } },
  });
  run(stale.standalone);
  expect(stale.linear).toMatchObject({ ok: false, error: expect.stringMatching(/different compiler output/) });
});
