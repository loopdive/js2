// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { bunAotCommand, bunBuildId } from "../benchmarks/typescript-check-emit/run.mjs";

it("requests machine code even when the path contains spaces", () => {
  const out = "results with spaces/bun-aot";
  const caller = resolve("benchmarks/typescript-check-emit/measure.mjs");
  expect(bunAotCommand(out)).toEqual(["build", "--compile", "--aot", caller, "--outfile", out]);
});

it("requires a single compiler ID embedded as bytes in the measured executable", () => {
  const id = "9f839b141e458fe3df52517e16c1b79f";
  const log = "   build id  " + id + "\n";
  const executable = Buffer.concat([Buffer.from("prefix"), Buffer.from(id, "hex")]);
  expect(bunBuildId(log, executable)).toBe(id);
  for (const invalid of ["bundle only", log + log, "build id 1234"])
    expect(() => bunBuildId(invalid, executable)).toThrow(/one Bun AOT build ID/);
  expect(() => bunBuildId(log, Buffer.from(log))).toThrow(/missing from executable/);
  expect(() => bunBuildId(log.replace(id, "0".repeat(32)), executable)).toThrow(/missing from executable/);
});
