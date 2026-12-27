// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { arrayBenchmarks } from "../benchmarks/suites/arrays.js";
import { mixedBenchmarks } from "../benchmarks/suites/mixed.js";
import { stringBenchmarks } from "../benchmarks/suites/strings.js";
import { js2Exports } from "./helpers/both-answers.js";

const run = async (source: string, optimize?: 4) => js2Exports(source, { target: "linear", optimize });

describe("#3924 linear memory is used again after an exported call", () => {
  it("keeps what a call stored in a module's variable", async () => {
    const { step } = await run(`
      let saved: number[] = [];
      export function step(value: number): number {
        const scratch: number[] = [];
        for (let i = 0; i < 2048; i = i + 1) scratch.push(value + i);
        saved.push(scratch[0]);
        return saved[0] * 1000 + saved.length;
      }
    `);
    for (let call = 1; call <= 50; call++) expect(step!(call)).toBe(1000 + call);
  });

  const definitions = [...stringBenchmarks, ...arrayBenchmarks, ...mixedBenchmarks];
  it.each([
    ["string/split", 75000],
    ["array/map-filter", 3334],
    ["mixed/csv-parse", 97000],
    ["mixed/sieve", 9592],
  ])(
    "completes the stock %s call count with the correct value",
    async (name, expected) => {
      const definition = definitions.find((candidate) => candidate.name === name)!;
      const exports = await run(definition.source, 4);
      const calls = (definition.warmup ?? 5) + (definition.iterations ?? 100);
      let value: unknown = 0;
      for (let call = 0; call < calls; call++) value = exports.run!();
      expect(value).toBe(expected);
    },
    60_000,
  );
});
