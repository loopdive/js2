// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #684 — a local of type `any` that is only calculated with becomes a number (`src/checker/usage-inference.ts`).
// Nothing of that can be seen: each program answers what it does in Node.

import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

/** The bodies of functions, each of which is one export of one module per group. */
const BODIES: Record<string, Record<string, string>> = {
  "calculated with": {
    multiply: "let x: any = 5; return x * 2 + 1;",
    assignedLater: "var x; x = 5; return x * 2 + 1;",
    subtractFromText: `let x: any = "8"; return x - 3;`,
    divide: "let x: any = 15; return x / 4;",
    modulo: "let x: any = 17; return x % 5;",
    moduloOfTwo: "let x: any = 10; let y: any = 3; return x % y;",
    exponent: "let x: any = 3; return x ** 2 * 1;",
    toInt32: "let x: any = 6.9; return x | 0;",
    bitwiseAnd: "let x: any = 6; return x & 3;",
    shiftLeft: "let x: any = 1; return x << 4;",
    unaryMinus: "let x: any = 4; return -x * 1;",
    prefixIncrement: "let x: any = 4; ++x; return x * 1;",
    postfixDecrement: "let x: any = 4; x--; return x * 1;",
    compound: "let x: any = 3; x *= 4; return x * 1;",
    compoundReturned: "let x: any = 3; x *= 4; return x;",
    ofText: `let x: any = "8"; return x * 2;`,
    neverAssigned: "let x; return x * 2;",
    factorial: "let n; n = 7; let r = 1; while (n > 1) { r = r * n; n = n - 1; } return r * 1;",
  },
  "used as something else too": {
    concatenated: `let x: any = "5"; return x + 3;`,
    lengthOfText: `let s: any = "a"; return (s + "b").length;`,
    truthyZeroText: `let x: any = "0"; let acc = 0; while (false) { acc = x * 1; } if (x) return 1; return 0;`,
    handedOn: `function sink(a: any) {} let x: any = "9"; sink(x); return x;`,
    captured: "let x: any = 3; const g = () => x * 2; return g();",
    returned: `let x: any = "7"; return x;`,
    compared: "let x: any = 5; return x < 10;",
    bigint: "let x: any = 5n; return x * 2n;",
    convertedLater: `let log = ""; const o: any = { valueOf() { log += "v"; return 3; } };
      const z = o; log += "-"; const n = z * 2; return log + n;`,
  },
};

describe("#684 a local of type any", () => {
  it.each(Object.entries(BODIES))("%s", async (_title, bodies) => {
    const source = Object.entries(bodies)
      .map(([name, body]) => `export function ${name}(): any { ${body} }`)
      .join("\n");
    const [js2, node] = [await js2Exports(source), nodeExports(source)];
    const answers = (exports: typeof node) => Object.keys(bodies).map((name) => [name, exports[name]!()]);
    expect(answers(js2)).toEqual(answers(node));
  });
});
