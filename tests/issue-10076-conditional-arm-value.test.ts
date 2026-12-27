// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const PROGRAM = `var out = "";
function show(v) { out += typeof v + String(v) + ";"; }
function is(n, k) { return n.kind === k; }
`;
const ROWS: readonly (readonly [string, string])[] = [
  ["`||` after a boolean arm", `n.kind === 1 ? false : is(n, 2) || "quit"`],
  ["`&&` after a boolean arm", `n.kind === 1 ? true : n.kind === 2 && "quit"`],
  [
    "in parentheses, after a comma and in an inner conditional",
    `is(n, 1) ? true : (0, (is(n, 2) ? false : (is(n, 3) || n)))`,
  ],
  ["both arms boolean", `n.kind === 1 ? false : is(n, 2) || is(n, 3)`],
  ["a conditional that is itself a test", `(n.kind === 1 ? false : is(n, 2) || "quit") ? "yes" : "no"`],
];

describe("#10076 the second arm of a conditional keeps its value", () => {
  it.each(ROWS)("%s", async (_, value) => {
    const source = `${PROGRAM}[1, 2, 3, 4].forEach(function (k) { var n = { kind: k }; show(${value}); });`;
    await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
  });
});
