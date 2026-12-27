// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7883 — a Math call fits its method whatever its argument count (§21.3.2): a missing argument is `undefined`, whose
// ToNumber is NaN, and an extra one is evaluated and dropped.
import { expect, it } from "vitest";
import { IR_MATH_METHOD_TABLE } from "../src/ir/realm/math-method-table.js";
import { allAnswers } from "./helpers/both-answers.js";

const SOURCE = `
let calls = 0;
function bump(): number { calls = calls + 1; return 7; }
export function missingUnary(): number { return Math.sin(); }
export function missingBinary(): number { return Math.pow(2); }
export function missingAtan2(): number { return Math.atan2(1); }
export function missingImul(): number { return Math.imul(3); }
export function extraEvaluated(): number { const r = Math.cos(0, bump()); return r * 10 + calls; }
`;

/** Each method by its name as a text, called with the two parameters or only the first. */
const COMPUTED = Object.entries(IR_MATH_METHOD_TABLE)
  .map(([method, { arity }]) => {
    const args = ["x", "y"].slice(0, arity).join(", ");
    return `export function key_${method}(x: number, y: number): number { return Math["${method}"](${args}); }`;
  })
  .join("\n");

const INHERITED = `
export function text(): string { return Math.toString(); }
export function own(): boolean { return Math.hasOwnProperty("x"); }
export function made(): string { return String(Math["constructor"]()); }
`;

it("Math calls with a missing or extra argument", async () => {
  const { js2, node } = await allAnswers(SOURCE);
  expect(js2).toEqual(node);
});

it("Math methods by a name in brackets", async () => {
  const { js2, node } = await allAnswers(COMPUTED, 0.5, 2);
  for (const name of Object.keys(node).filter((key) => key !== "key_random")) {
    if (Number.isNaN(node[name])) expect(js2[name], name).toBeNaN();
    else expect(js2[name], name).toBeCloseTo(node[name] as number, 12);
  }
});

it("methods that Math inherits", async () => {
  const { js2, node } = await allAnswers(INHERITED);
  expect(js2).toEqual(node);
});
