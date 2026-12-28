// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9305: nobody sees what a `let` or `const` of the module holds in front of its first write. */
import { describe, expect, it } from "vitest";
import { describeNumberPrograms, loopOf, type ProgramWithFunctions } from "./helpers/integer-programs.js";

const checksum = (modulus: string): string =>
  `let h = 7; for (let i = 0; i < 40; i++) h = (h * 31 + i) % ${modulus}; return h >>> 0;`;

const INTEGER: Record<string, ProgramWithFunctions> = {
  "a remainder by a const": ["const MOD = 1009;", checksum("MOD")],
  "a remainder by a let that is written again": [
    "let modulus = 1009; function next() { modulus = 997; }",
    `if (WORDS[1] > 5) next(); ${checksum("modulus")}`,
  ],
  "a checksum in a variable of the module": [
    "let sum = 1;",
    "sum = 1; for (let i = 0; i < 40; i++) sum = (sum * 31 + (i & 15)) % 65521; return sum;",
  ],
  "a remainder by a const that is computed": ["const HALF = 505; const WHOLE = HALF * 2 - 1;", checksum("WHOLE")],
};

const NUMBERS: Record<string, ProgramWithFunctions> = {
  "a remainder by a let that can become 0": [
    "let falling = 3; function lower() { if (falling > 0) falling--; }",
    "let n = 0; for (let i = 0; i < 6; i++) { n = n * 4 + (i % falling | 0); lower(); } return n;",
  ],
  "a remainder by a var that is read before its first write": [
    "function restOfHoisted() { return 7 % hoisted; } const early = restOfHoisted(); var hoisted = 4;",
    "return (early !== early ? 100 : early) + restOfHoisted();",
  ],
};

const THROWING: Record<string, ProgramWithFunctions> = {
  "a remainder by a const that is read before its first write": [
    `function rest() { return 7 % late; }
     let caught = 0; try { caught = rest(); } catch (error) { caught = error instanceof ReferenceError ? 50 : 60; }
     const late = 4;`,
    "return caught + rest();",
  ],
  "a remainder in a loop that runs before the first write": [
    `function rests() { let n = 1; for (let i = 0; i < 9; i++) n += i % later; return n; }
     let thrown = 0; try { thrown = rests(); } catch (error) { thrown = error instanceof ReferenceError ? 50 : 60; }
     const later = 4;`,
    "return thrown + rests();",
  ],
};

describe("#9305 constants of the module", () => {
  it.each(Object.entries(INTEGER))("divides as integers: %s", (_, [module, body]) => {
    expect(loopOf(body, module)).toContain("i32.rem_s");
    expect(loopOf(body, module)).not.toContain("__fmod");
  });

  it("keeps the test for a divisor that can be 0", () => {
    const [module, body] = NUMBERS["a remainder by a let that can become 0"]!;
    expect(loopOf(body, module)).toContain("__fmod");
  });
});

describeNumberPrograms("#9305 answers what the JS engine does", { ...INTEGER, ...NUMBERS, ...THROWING });
