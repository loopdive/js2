// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8536) Whatever happens to an array, a program answers what JavaScript answers, however the elements are stored.
import { beforeAll, describe, expect, it } from "vitest";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { RANDOM_PROGRAMS } from "./helpers/array-actions.js";
import { CASE_PROGRAMS, WAYS } from "./helpers/array-cases.js";
import {
  answer,
  type ArrayProgram,
  arrayProgram,
  randomCalls,
  randomNumbers,
  smallestDifference,
} from "./helpers/array-program.js";

const COMPILE_LIMIT = 600_000;
const SEED = Number(process.env.ARRAY_SEED ?? 1);

// The programs are large, and the compiler's checks of itself, which other tests cover, take as long as the compile.
setPreparedValidation(false);

describe.each(["standalone", "linear"] as const)("#8536 arrays compiled for %s", (target) => {
  describe.each(Object.entries(CASE_PROGRAMS))("%s", (_, { source, names }) => {
    let program: ArrayProgram;
    beforeAll(async () => {
      program = await arrayProgram(source, ["run"], target);
    }, COMPILE_LIMIT);
    it.each(names.map((name, n) => [name, n] as const))("%s", (_name, n) => {
      for (let m = 0; m < WAYS; m++) {
        const call = { name: "run", n, m };
        const compiled = program.compiled();
        const actual = answer(compiled, call);
        expect(actual, `way ${m} ${program.unsupported(compiled)}`).toBe(answer(program.expected(), call));
      }
    });
  });

  it.each(Object.entries(RANDOM_PROGRAMS))(
    "random calls on %s",
    async (_, { source, names }) => {
      const program = await arrayProgram(source, names, target);
      const next = randomNumbers(SEED);
      for (let round = 0; round < 40; round++) {
        const difference = smallestDifference(program, randomCalls(next, names, 80));
        if (difference)
          expect(difference.actual, `${difference.unsupported} after ${difference.calls}`).toBe(difference.wanted);
      }
    },
    COMPILE_LIMIT,
  );
});
