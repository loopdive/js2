// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7673 — a string element read with a proven index (`hex[n & 0xf]`, the shape of test262's
// `harness/decimalToHexString.js`) on the Prepared path. from-ast lowers it through `charAt`, which that lane does not
// plan, and used to throw out of `compile()`. It now declines the read like the call `hex.charAt(i)`: the function
// that holds it aborts when called, and the rest of the program answers as node.
//
// Every row compiles through the helpers of tests/helpers/prepared-node-agreement.ts, so an exception out of
// `compile()` fails it; each agreement has a wrong answer that must throw.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const harness = (name: string) => readFileSync(`test262/harness/${name}`, "utf8");
const HARNESS = ["assert.js", "sta.js", "decimalToHexString.js"].map(harness).join("\n");
const HEX = "var hex = '0123456789ABCDEF';";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
const aborts = (body: string) => abortsAtRunTime(body, runnerOptions(), undefined, freshRealmOut);

/** Programs that hold the read in a function they do not call. */
const ANSWERS: readonly (readonly [string, string])[] = [
  [
    "the harness file, its functions not called",
    `${HARNESS}\nassert.sameValue(1 + 1, 2);\nvar out = typeof decimalToHexString + typeof decimalToPercentHexString;`,
  ],
  [
    "another function of the program",
    `function h(n) { ${HEX} return hex[n & 0xf]; }\nfunction g(n) { return "g" + n; }\nvar out = g(typeof h);`,
  ],
];

/** Programs that call the function holding the read: node answers, the Prepared program aborts. */
const ABORTS: readonly (readonly [string, string])[] = [
  ["decimalToHexString of the harness", `${HARNESS}\nvar out = decimalToHexString(65);`],
  ["decimalToPercentHexString of the harness", `${HARNESS}\nvar out = decimalToPercentHexString(171);`],
  ["a literal index", `function h() { ${HEX} return hex[3]; }\nvar out = h();`],
  [
    "the index of a counted loop",
    `function f() { var s = "abc", r = ""; for (var i = 0; i < s.length; i++) { r = s[i] + r; } return r; }
var out = f();`,
  ],
  [
    "a const receiver, shifted and masked",
    `function h(n) { const hex = '0123456789ABCDEF'; return hex[(n >> 4) & 0xf]; }\nvar out = h(171);`,
  ],
];

describe("#7673 a proven string element read on the Prepared path", () => {
  for (const [name, body] of ANSWERS) it(`agrees with node: ${name}`, () => agrees(body), SLOW);
  for (const [name, body] of ABORTS) it(`aborts at run time: ${name}`, () => aborts(body), SLOW);
  it(
    "refuses where a function's refusal is the program's",
    async () => expect(await refusal(`function h(n) { ${HEX} return hex[n & 0xf]; }\nvar out = h(10);`)).not.toBe(""),
    SLOW,
  );
});
