// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7678 — a value `void x` on the Prepared path. Under a numeric hint from-ast lowers it to an f64 NaN sentinel; where
// the VALUE is observed it has to be `undefined`. `"" + (void Error)` used to throw out of `compile()` (the carrier's
// `+` had no carrier for the sentinel), and a template substitution, a conditional join and an object literal printed
// `NaN`.
//
// Every row compiles through the helpers of tests/helpers/prepared-node-agreement.ts, so an exception out of
// `compile()` fails it; each agreement has a wrong answer that must throw.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, preparedOptions, refusal } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, preparedOptions(), freshRealmOut);

const ANSWERS: readonly (readonly [string, string])[] = [
  [
    "a `void` operand of `+`",
    `var out = "" + (void Error) + (void 0) + (1 + (void Number)) + ((void Boolean) + "x") + ((0, void TypeError) + "y");`,
  ],
  [
    "a realm value evaluated and discarded",
    `var n = 0; var o = { get g() { n++; return 1; } };
Error; (0, TypeError); void o.g; (o.g, Object); Error("x"); String(2);
for (var i = 0; i < 2; i++, Function) void Array;
var out = "" + n + i + typeof Error + typeof (String, Number) + (delete (0, Boolean)) + (delete void Error);`,
  ],
  [
    "a `void` in a template, a conditional and an object literal",
    `var t = false; var o = { p: void Error, q: (Error, void 0) };
var out = \`\${void Error}|\${(0, void Object)}|\` + (t ? 1 : (0, void TypeError)) + (t ? void 0 : void Error)
  + (t ? "s" : void 0) + o.p + typeof o.q;`,
  ],
  ["strict code", `"use strict"; var out = "" + (void Error) + typeof (0, TypeError) + \`\${void Object}\`;`],
];

describe("#7678 a value `void` on the Prepared path", () => {
  for (const [name, body] of ANSWERS) it(`agrees with node: ${name}`, () => agrees(body), SLOW);
  it(
    "refuses a `void` left of `??`",
    async () => {
      expect(await refusal(`var out = "" + ((void Error) ?? "n");`)).toContain("'??'");
    },
    SLOW,
  );
});
