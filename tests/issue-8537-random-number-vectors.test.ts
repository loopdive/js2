// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8537: random functions over a number vector answer what the JS engine does, on both backends. */
import { describe, expect, it } from "vitest";
import { buildAll, expected } from "./helpers/number-vector-programs.js";
import { randomVectorFunction } from "./helpers/random-vector-program.js";

const FUNCTIONS_PER_PROGRAM = 12;

describe.each(["standalone", "linear"] as const)("#8537 random number vectors on %s", (target) => {
  it.each([0, 1, 2, 3])("program %i", async (program) => {
    const seeds = Array.from({ length: FUNCTIONS_PER_PROGRAM }, (_, i) => program * FUNCTIONS_PER_PROGRAM + i);
    const names = seeds.map((seed) => `seed${seed}`);
    const source = seeds.map((seed, i) => randomVectorFunction(names[i]!, seed)).join("");
    expect(await buildAll(source, names, target)).toEqual({
      values: names.map((name) => expected(source, name)),
      vector: true,
    });
  });
});
