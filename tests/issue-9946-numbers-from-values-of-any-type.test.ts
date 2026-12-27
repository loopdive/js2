// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9946) A numeric operator over values that may be of any type gives a number, for a variable that adds it up or
// holds it as well. Each of the programs compiles as a whole, so a refusal names the function that is not a number.
import { expect, it } from "vitest";
import type { Backend } from "./helpers/neutral-programs.js";
import { buildNumberProgram, expectedNumber, numberProgramSource, seen } from "./helpers/number-programs.js";

const agrees = async (module: string, body: string, backend: Backend): Promise<void> => {
  const source = numberProgramSource(seen(module, body));
  expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
};

const addsUp = (value: string) =>
  `let s = 0; for (let i = 0; i < 4; i++) { let y = b; s = s + ${value}; s = s + y * 1; } return s;`;
const isMissing = (value: string) => `const q = ${value}; return q === undefined ? "none" : q;`;

/** Functions of `a` and `b`. */
const FUNCTIONS = {
  difference: addsUp("(a - b)"),
  sumOfTwo: addsUp("((a - b) + a * b)"),
  either: addsUp("(a - b || 7)"),
  oneOfTwo: addsUp("(i > 1 ? a * b : a * 2)"),
  assigned: addsUp("(y = a - b)"),
  last: addsUp("(y++, a - b)"),
  compound: addsUp("(y -= a - b)"),
  step: addsUp("a++"),
  unary: addsUp("(-a + ~b)"),
  bits: addsUp("(((a << 1) | b) + (a >>> 1))"),
  held: isMissing("a - b"),
  heldStep: isMissing("a++"),
  heldEither: isMissing("a - b || a * b"),
  heldNegated: isMissing("-a"),
  heldCopy: `const p = a - b, q = p; return q === undefined ? "none" : (b, q);`,
  heldLater: `let q = 0; for (let i = 0; i < 2; i++) q = q + (a - b); q -= b; return q === undefined ? "none" : q;`,
  heldInClosure: `const q = a - b; const read = () => (q === undefined ? "none" : q); return read();`,
};

/** What `a` and `b` are. */
const OPERANDS = {
  "parsed JSON": [`const v = JSON.parse("[7,3]");`, "v[0]", "v[1]"],
  dates: [``, "new Date(9)", "new Date(4)"],
  "objects of the program": [`const v = [1, { valueOf() { return 3; } }, [5], null];`, "v[1]", "v[2]"],
  "objects beside a BigInt": [`const v = [6n, { valueOf() { return 5; } }, "3"];`, "v[1]", "v[2]"],
} as const;

it.each([
  ["parsed JSON", "wasmgc"],
  ["dates", "wasmgc"],
  ["dates", "linear"],
  ["objects of the program", "wasmgc"],
  ["objects beside a BigInt", "wasmgc"],
  ["objects beside a BigInt", "linear"],
] as const)("%s as operands on %s", (operands, backend) => {
  const [module, first, second] = OPERANDS[operands];
  const functions = Object.entries(FUNCTIONS);
  return agrees(
    [module, ...functions.map(([name, body]) => `function ${name}(a, b) { ${body} }`)].join("\n"),
    functions.map(([name]) => `out.push(${name}(${first}, ${second}));`).join("\n"),
    backend,
  );
});

it("the program of the issue, and variables of the module", () =>
  agrees(
    `const v = JSON.parse("[7,3]"); let s = 0; for (let i = 0; i < 2; i++) s = s + v[i] * v[i]; const d = v[0] - v[1];`,
    `const start = new Date(5), end = new Date(9); let total = 0; for (let i = 0; i < 3; i++) total = total + (end - start);
     out.push(total, s, d === undefined ? "none" : d);`,
    "wasmgc",
  ));

it("a BigInt that a value has of its own", () =>
  agrees(
    `const o = { valueOf() { return 5n; } }, v = [1, 5n]; function pick(i) { return i ? 5n : 1; }`,
    `let s = 1n; for (let i = 0; i < 3; i++) s = s + o * o; let t = 1n; t = t + -o;
     const either = out.length ? 1 : 5n; let later = v[0] - 1; out.push(typeof later); later = 5n; let one = 1; one = one && v[1];
     const product = 2n * v[1], from = pick(1), other = v[0] - v[0];
     out.push(s, t, typeof s, either, typeof either, later, typeof later, one, typeof one, product, typeof product, from + 1n, other);`,
    "wasmgc",
  ));
