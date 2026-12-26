// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9765) What the object flow knows of typed arrays. `issue-8869-object-flow.test.ts` compares its claims about the
// same programs with a run of each.
import { describe, expect, it } from "vitest";
import { loopOf, type ProgramWithFunctions } from "./helpers/integer-programs.js";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
  seen,
} from "./helpers/number-programs.js";
import { programsIn } from "./helpers/type-view-programs.js";

/** Those where a conversion runs code, a class extends a typed array, or an element goes missing during a call. */
const PROGRAMS = programsIn("typed-arrays").filter(([name]) => /-(conversions|subclass|shrinks)$/.test(name));

/** A program that answers with a number for each of the programs, which it runs in functions of their own. */
const ALL = numberProgramSource(
  seen(
    PROGRAMS.map(
      ([, source], i) => `function program${i}() { ${source}\nreturn out.map((v) => typeof v + String(v)).join("|"); }`,
    ).join("\n"),
    PROGRAMS.map((_, i) => `out.push(program${i}());`).join(" "),
  ),
);

it.each(["wasmgc", "linear"] as const)(
  "#9765: the answers of typed arrays on %s",
  async (backend) => {
    expect((await buildNumberProgram(ALL, backend)).value).toBe(expectedNumber(ALL));
  },
  120_000,
);

const sumOf = (words: string): string =>
  `let n = 0; for (let i = 0; i < ${words}.length; i++) n = (n + ${words}[i]) | 0; return n;`;

const LOOPS: Readonly<Record<string, ProgramWithFunctions>> = {
  "that a function makes": [
    "function make(n) { return new Int32Array(n); }",
    `const words = make(8); ${sumOf("words")}`,
  ],
  "with elements in variables": [
    "",
    "let n = 0; for (let i = 0; i < 40; i++) { const x = INTS[i]; const y = x; if (y < 100) n = (n + 1) | 0; } return n;",
  ],
};

describe("#9765: the code of loops over typed arrays", () => {
  it.each(Object.entries(LOOPS))(
    "needs no f64 and no dynamic value in a loop over one %s",
    (_name, [functions, body]) => {
      expect(loopOf(body, functions)).not.toMatch(/f64|externref/);
    },
  );
});

/** Each pair of names takes its values from the pair before. */
const STEPS = Array.from(
  { length: 40 },
  (_, i) =>
    `const low${i + 1} = low${i} < high${i} ? low${i} : high${i}, high${i + 1} = low${i} < high${i} ? high${i} : low${i};`,
);

describe("#9765: names that start with the values of other names", () => {
  it.each(
    Object.entries({
      "and those with theirs": [
        'var Module = typeof Module !== "undefined" ? Module : {}; var one = other, other = one;',
        "return (typeof Module === 'object' ? 1 : 0) + (one === undefined ? 2 : 0);",
      ],
      "through forty steps": [
        "const pair = new Int32Array([5, 3]);",
        `const low0 = pair[0], high0 = pair[1]; ${STEPS.join(" ")} return low40 * 10 + high40;`,
      ],
    } satisfies Record<string, NumberProgram>),
  )("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, "wasmgc")).value).toBe(expectedNumber(source));
  });
});
