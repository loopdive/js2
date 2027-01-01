// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10997: a stretch of code that reads and stores elements has a copy for the usual case, which makes all its tests in front of
 * its first store and is left at the first one that fails. The answers stay those of the JS engine.
 */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { A, agree, type ArrayCode, B, EVERYWHERE, randomArrayCode, USUAL, withoutCopy } from "./helpers/array-code.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

/** The code has no labels of its own. */
const COPY = "labeled.block";

/** `hasNoCopy`: one test stands alone, so a copy would ask nothing less. */
const STRETCHES: Readonly<Record<string, ArrayCode>> = {
  "two elements that change places": {
    code: "var held = a[i]; a[i] = b[j]; b[j] = held;",
    calls: [...EVERYWHERE, "SAME, 6, 0, 7", "SAME, 6, 3, 3"],
  },
  "three elements that change places": {
    code: "var held = a[i]; a[i] = a[i + 1]; a[i + 1] = b[j]; b[j] = held;",
    calls: [...EVERYWHERE, "SAME, 6, 0, 1", "SAME, 6, 0, 2"],
  },
  "a read of what was stored": {
    code: "a[i] = b[j] * 2; b[j + 1] = a[i] + a[j];",
    calls: [...EVERYWHERE, "SAME, 6, 0, 1", "SAME, 6, 1, 0"],
  },
  "a stored number that says which element comes next": {
    code: "a[i] = n; b[a[i]] = 1;",
    calls: [USUAL, "SAME, 6, 0, 0", `${A}, ${B}, 9, 0, 0`],
  },
  "variables that change on the way": {
    code: "var x = a[i++]; x = x + a[i++]; j = j + 1; b[j] = x; j = j * 2; a[0] = x + i;",
    calls: [...EVERYWHERE, "SAME, 6, 0, 1"],
  },
  "answers that later code uses": {
    code: "var x = a[i] - 1, y = b[j] + 1; var s = text(a); a[0] = x * y; b[0] = s.length + y;",
    calls: EVERYWHERE,
  },
  "an arm between two reads": {
    code: "var x = a[i]; if (x > 0) x = x * 2; else j = j + 1; b[j] = x + b[j + 1];",
    calls: EVERYWHERE,
  },
  "an arm that stores": {
    code: "var x = a[i] + b[j]; if (x > 1) a[i] = 7; b[j] = x;",
    calls: EVERYWHERE,
  },
  "both in an arm": {
    code: "if (n > 3) { var held = a[i]; a[i] = b[j]; b[j] = held; }",
    calls: [...EVERYWHERE, "SAME, 6, 0, 7"],
  },
  "a call between the tests": {
    code: "a[i] = 1; text(a); b[j] = 2;",
    calls: EVERYWHERE,
    hasNoCopy: true,
  },
};

describe("#10997 code that reads and stores elements", { timeout: 240_000 }, () => {
  it.each(Object.keys(STRETCHES))("answers what the JS engine does: %s", async (name) => {
    await agree([STRETCHES[name]!]);
  });

  it("gives a copy to the stretches that can have one", () => {
    const all = Object.values(STRETCHES);
    expect(withoutCopy(all, COPY)).toEqual(all.filter((each) => each.hasNoCopy).map(({ code }) => code));
  });

  it("agrees in random code", async () => {
    const all = randomArrayCode(60, 10997, (statements) => `var k = n; ${statements}`);
    expect(withoutCopy(all, COPY).length).toBeLessThan(30);
    await agree(all);
  });
});
