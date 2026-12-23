// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8624: random functions that call string methods answer what the JS engine does, on both backends. */
import { describe, expect, it } from "vitest";
import { expected, runAll } from "./helpers/number-vector-programs.js";
import {
  OTHER_RECEIVERS,
  randomStringFunction,
  REPLACEMENTS,
  STRING_PROGRAM_HELPERS,
} from "./helpers/random-string-program.js";

const FUNCTIONS_PER_PROGRAM = 2;
/** A compile takes seconds, and much longer on a machine that is busy. */
const SLOW = 180_000;

/** Each program with its own receivers beside strings; the last ones also replace a method, in the middle of a loop. */
const PROGRAMS = [
  ...OTHER_RECEIVERS.map((others) => ({ others, replacement: "" })),
  ...REPLACEMENTS.slice(0, 2).map((replacement) => ({ others: [], replacement })),
].map((program, at) => ({ ...program, first: at * FUNCTIONS_PER_PROGRAM }));

describe.each(["standalone", "linear"] as const)("#8624 random string programs on %s", (target) => {
  it.each(PROGRAMS)(
    "seeds from $first",
    async ({ others, replacement, first }) => {
      const names = Array.from({ length: FUNCTIONS_PER_PROGRAM }, (_, i) => `seed${first + i}`);
      const functions = names.map((name, i) => randomStringFunction(name, first + i, others, replacement));
      const source = `${STRING_PROGRAM_HELPERS}${functions.join("")}`;
      const { values } = await runAll(source, names, target);
      expect(values).toEqual(names.map((name) => expected(source, name)));
    },
    SLOW,
  );
});
