// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7332 — `null` under a prefix `-`, `+` or `!`, and as the value of a property.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const PROGRAM = `var a, b, c, d, e;
function h(flag) { a = -null; b = +null; c = !null; d = { a: null }; e = { a: flag ? null : 1 }; }
export function run() { h(1); return 1 / a + "," + b + "," + c + "," + d.a + "," + e.a; }`;

it("#7332 null into a number context", async () => {
  const { js2, node } = await bothAnswers(PROGRAM, "run");
  expect(js2).toBe(node);
});
