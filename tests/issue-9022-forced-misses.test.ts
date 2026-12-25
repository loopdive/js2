// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9022: a program answers what the JS engine does when the compiler's guesses are wrong, on both backends. More seeds:
 * `npx tsx scripts/random-forced-misses.mts <first seed> <last seed>`.
 */
import { describe, expect, it } from "vitest";
import { forcesMiss, withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { answers, MISSES, objectProgram, prototypeProgram, typedProgram } from "./helpers/forced-miss-programs.js";

const FUNCTIONS_PER_PROGRAM = 4;
/** A compile takes seconds, and much longer on a machine that is busy. */
const SLOW = 180_000;

describe("#9022 the checks that miss", () => {
  const misses = (count: number): boolean[] => Array.from({ length: count }, forcesMiss);

  it("are every nth from the first one on, within the compile alone", () => {
    expect(withForcedMisses({ every: 2, first: 1 }, () => misses(5))).toEqual([false, true, false, true, false]);
    expect(misses(2)).toEqual([false, false]);
  });

  it("are none after a compile that threw", () => {
    expect(() =>
      withForcedMisses({ every: 1, first: 0 }, () => {
        throw new Error("refused");
      }),
    ).toThrow("refused");
    expect(misses(1)).toEqual([false]);
  });
});

const [NONE, ALL, , EVERY_SECOND] = MISSES;

describe.each(["standalone", "linear"] as const)("#9022 forced misses on %s", (target) => {
  it(
    "keep the answers of objects that change their form",
    async () => {
      const program = objectProgram(44, FUNCTIONS_PER_PROGRAM);
      const { engine, forms } = await answers(program, target, [NONE, ALL, EVERY_SECOND, NONE]);
      expect(forms.map(({ values }) => values)).toEqual(forms.map(() => engine));
      const [usual, all, second, usualAgain] = forms.map(({ binary }) => binary.toString("base64"));
      expect(new Set([usual, all, second]).size).toBe(3);
      expect(usualAgain === usual).toBe(true);
    },
    SLOW,
  );

  it(
    "keep the answers of typed functions, also without their types",
    async () => {
      const { engine, forms } = await answers(typedProgram(0, FUNCTIONS_PER_PROGRAM), target, [NONE, ALL]);
      expect(forms.map(({ form, values }) => ({ form, values }))).toEqual(
        forms.map(({ form }) => ({ form, values: engine })),
      );
      const [typed, typedForced, erased, erasedForced] = forms.map(({ binary }) => binary.toString("base64"));
      expect(typedForced).not.toBe(typed);
      expect(erasedForced).not.toBe(erased);
    },
    SLOW,
  );
});

it(
  "#9252: keep the answers of methods on a large prototype, whose receivers have a layout of their own",
  async () => {
    const program = prototypeProgram(100, FUNCTIONS_PER_PROGRAM);
    const { engine, forms } = await answers(program, "standalone", [NONE, EVERY_SECOND]);
    expect(forms.map(({ values }) => values)).toEqual([engine, engine]);
    expect(forms[0]!.binary.equals(forms[1]!.binary)).toBe(false);
  },
  SLOW,
);
