// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8624: a string method is called without reading and comparing it where no code changes String.prototype, and its
 * answer keeps its type. Each program answers what the JS engine does, on both backends.
 */
import { describe, expect, it } from "vitest";
import { build, expected, program, runAll, type VectorProgramTarget } from "./helpers/number-vector-programs.js";
import {
  ANSWERS,
  ARGUMENTS,
  CHANGED_METHODS,
  DIRECT_CALLS,
  HASH,
  OTHER_RECEIVERS,
} from "./helpers/string-method-programs.js";

/** Compare a method that was looked up with the realm's: at the call, and where an element's field is read. */
const COMPARISONS = ["__js_strict_eq", "__same_read_builtin"];
/** A compile takes seconds, and much longer on a machine that is busy. */
const SLOW = 180_000;

/** Without top-level code, a program that spreads arguments aborts before it can answer wrongly. */
const TOP_LEVEL = "var TOP = [0]; TOP[0] = TOP[0] + 1;\n";

/** One program of a function for each of `bodies`: what they answer and should answer, by title. */
async function run(bodies: Readonly<Record<string, string>>, target: VectorProgramTarget, helpers = "") {
  const titles = Object.keys(bodies);
  const names = titles.map((_, at) => `f${at}`);
  const source = `${helpers}${titles.map((title, at) => `export function f${at}() { ${bodies[title]} }\n`).join("")}`;
  const { values, binary } = await runAll(source, names, target);
  const byTitle = (all: readonly number[]) => Object.fromEntries(titles.map((title, at) => [title, all[at]]));
  return {
    answers: byTitle(values),
    wanted: byTitle(names.map((name) => expected(source, name))),
    compares: COMPARISONS.some((name) => binary.includes(name)),
  };
}

describe.each<VectorProgramTarget>(["standalone", "linear"])("#8624 string methods on %s", (target) => {
  it(
    "calls a method that only strings have without a comparison",
    async () => {
      const { answers, wanted, compares } = await run(DIRECT_CALLS, target);
      expect(answers).toEqual(wanted);
      expect(compares).toBe(false);
    },
    SLOW,
  );

  it.each(Object.entries(CHANGED_METHODS))(
    "sees a method changed %s",
    async (title, body) => {
      const { answers, wanted, compares } = await run({ [title]: body }, target, TOP_LEVEL + HASH);
      expect(answers).toEqual(wanted);
      expect(compares).toBe(true);
    },
    SLOW,
  );

  it(
    "sees Array.prototype.push deleted in parentheses",
    async () => {
      const source = program(
        `const f = [(x) => x]; f[0](1); delete (Array.prototype.push); try { const a = []; for (let i = 0; i < 3; i++) a.push(i); return a.length; } catch (e) { return 55; }`,
      );
      expect(await build(source, target)).toEqual({ value: expected(source), vector: false });
    },
    SLOW,
  );

  it.each(Object.entries(OTHER_RECEIVERS))(
    "leaves the answer to other receivers: %s",
    async (_, bodies) => {
      const { answers, wanted } = await run(bodies, target, TOP_LEVEL + HASH);
      expect(answers).toEqual(wanted);
    },
    SLOW,
  );

  it.each([
    ["takes every argument", ARGUMENTS],
    ["hands on every answer", ANSWERS],
  ])(
    "%s as the engine does",
    async (_, bodies) => {
      const { answers, wanted } = await run(bodies, target, TOP_LEVEL + HASH);
      expect(answers).toEqual(wanted);
    },
    SLOW,
  );
});
