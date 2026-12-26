// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9163: a counter that no test bounds is computed as an i64, and becomes a number once, behind the loop. */
import { describe, expect, it } from "vitest";
import {
  describeIntegerLoops,
  describeNumberPrograms,
  loopOf,
  type ProgramWithFunctions,
} from "./helpers/integer-programs.js";

/** `body` runs until 40 elements were not 5, which nothing in it tells the number of passes of. */
const until = (body: string): string =>
  `for (let i = 0, left = 40; left > 0; i = (i + 1) & 15) { ${body} if (INTS[i] !== 5) left--; }`;

const WIDE: Record<string, string> = {
  "a counter that is returned": `let n = 0; ${until("n++;")} return n;`,
  "a counter that makes an index": `let at = 0; ${until("INTS[at++ & 7] = i; if (BYTES[at] > 3) at += 2;")} return at;`,
  "a counter of a nested loop": `let n = 0; ${until("for (let j = 0; j < 3; j++) if (BYTES[n] !== j) n++;")} return n;`,
  "a counter that goes down": `let n = 7; ${until("n -= 3;")} return n;`,
};

const NUMBERS: Record<string, string> = {
  "a counter that a loop reads as a fraction": `let n = 0; let sum = 0; ${until("n++; sum += n / 7;")} return sum;`,
  "a number that no loop counts": `let x = INTS[3]; if (seed > 5) x = x + 4000000000; let n = 0; for (let i = 0; i < 40; i++) if (x + i > 5) n = (n + 1) | 0; return n + x / 7;`,
  "a sum that grows faster than a counter": `let n = 1; ${until("n = n + n; if (n > 1e300) n = 1;")} return n;`,
};

/** Loops keep the functions apart that hand on the counter. */
const HANDED_ON = `function count() { let n = 0; ${until("n++;")} return n; } ${["one", "two"]
  .map((name) => `function ${name}(n) { for (let i = 0; i < 3; i++) if (INTS[i] === 9) n++; return n; }`)
  .join(" ")}`;

const PROGRAMS: Record<string, string | ProgramWithFunctions> = {
  "a counter that is an argument and a bound": [
    "function fill(count) { let at = 0; let n = 0; while (at < count) { if (INTS[at & 15] > 3) at += 2; else at++; n = (n * 3 + at) % 1000003; } return n; }",
    `let n = 0; ${until("n += 2;")} return fill(n) * 10 + fill(n / 2);`,
  ],
  "a counter that two functions hand on": [
    `function count(limit) { let n = 0; ${until("if (n < limit) n++;")} return n; } function twice(n) { let m = 0; for (let at = 0; at < n; at++) m += INTS[at & 15] & 3; return m + n; }`,
    "return twice(count(9)) * 1000 + twice(count(INTS[2] + 30));",
  ],
  "a counter that leaves the function from its loop": [
    `function find(wanted) { let n = 0; ${until("n++; if (n === wanted) return n / 2;")} return n; }`,
    "return find(9) * 1000 + find(-1);",
  ],
  "a counter that ends up in a fraction, an array and a variable of the module": [
    "const RATIOS = new Float64Array(4);",
    `let n = 0; ${until("n++;")} RATIOS[1] = n; ratio = n / 7; return RATIOS[1] * 1000 + ratio + Math.sqrt(n) + 1 / (n * -0);`,
  ],
  "a counter that starts as a fraction, as -0 and as a missing element": `let a = 0.5; let b = -0; let c = INTS[99]; ${until("a++; if (i > 99) b++; c++;")} return a + (1 / b < 0 ? 100 : 200) + (c === c ? 1000 : 2000);`,
  "what operators and methods make of a counter behind its loop": `let n = 4294967288; ${until("n++;")} const x = n; return -x + (x % 7) * 3 + (x ? 5 : 6) + (!x ? 50 : 60) + (Number.isInteger(x) ? 500 : 600) + ("hello".charCodeAt(x) > 0 ? 5000 : 6000) + "hello".substring(x).length * 10000 + ("hello".startsWith("e", x) ? 50000 : 60000);`,
  "a counter that one arm of a choice divides": `let n = 0; ${until("n++;")} const rate = n > 5 ? n : n / 3; const other = n < 5 ? n + 1 : 7; return rate * 2 + other;`,
  "a counter that is read in front of its loop": `let n = 5; const x = -n; const y = n / 2; ${until("n++;")} return x * 1000 + y + n;`,
  "a counter as a missing argument": [
    "function sum(count) { let at = 0; let n = 0; while (at < count) { at++; n += at & 3; } return n; }",
    `let n = 0; ${until("n++;")} let missing = n; if (seed < 5) missing = INTS[99]; return sum(n) * 1000 + sum(missing) + sum(n + 1);`,
  ],
  "sums that four functions hand on": [
    [1, 2, 3, 4]
      .map(
        (k) =>
          `function sum${"abcd"[k - 1]}() { let m = ${k > 1 ? `sum${"abcd"[k - 2]}()` : 0}; for (let i = 0; i < 50; i++) m += INTS[i & 15] + 3 & 7; return m; }`,
      )
      .join(" "),
    "return sumd() + sumb() / 2;",
  ],
  "a fraction in an array that a counter is stored to": [
    "const HALVES = new Float64Array([0.5, 1.5]);",
    `let n = 0; ${until("n++;")} HALVES[1] = n; return (INTS[HALVES[0]] === undefined ? 1 : 2) + HALVES[1];`,
  ],
  "a counter below zero as an index": `let at = 5; let n = 0; ${until("at--; if (INTS[at] === undefined) n++; else n += 100;")} return n * 1000 + at;`,
};

describeIntegerLoops("#9163 counters without a bound", WIDE);

it("#9163 a counter that leaves the function from its loop is an i64", () => {
  expect(loopOf(`let n = 0; ${until("n++; if (INTS[i] === 77) return n;")} return 0;`)).toContain("i64.add");
});

it("#9163 a counter that functions hand on bounds a loop without an f64", () => {
  const sum =
    "function sum(n) { let all = 0; for (let at = 0; at < n; at++) all = (all + (INTS[at] | 0)) | 0; return all; }";
  const loop = loopOf("return sum(two(one(count())));", `${HANDED_ON} ${sum}`);
  expect(loop).toContain("i64.add");
  expect(loop).not.toContain("f64");
});

describe("#9163 what stays an f64", () => {
  it.each(Object.entries(NUMBERS))("%s", (_, body) => {
    expect(loopOf(body)).toContain("f64.add");
    expect(loopOf(body)).not.toContain("i64");
  });
});

describeNumberPrograms("#9163 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#9163 answers what the JS engine does for the loops above", { ...WIDE, ...NUMBERS });
