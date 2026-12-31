// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6956 — direct and indirect `eval` of a text that is only known at run time,
// and of a value that is no text.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

const SOURCE = `
function sc_jsNew(c) {
  var evalStr = ["new c(", ")"].join("");
  return eval(evalStr);
}
function dyn(src) { return eval(src); }
function indirect(src) { return (0, eval)(src); }
function classify(f) {
  try { f(); return 0; } catch (e) { return e instanceof EvalError ? 1 : 2; }
}
export function alive() { return typeof sc_jsNew === "function" ? 1 : 0; }
export function jsNewForm() { return classify(function () { return sc_jsNew(Object); }); }
export function directForm() { return classify(function () { return dyn("1 + 1"); }); }
export function indirectForm() { return classify(function () { return indirect("1 + 1"); }); }
export function nonStringNumber() { return dyn(42); }
export function nonStringObject() { var o = {}; return dyn(o) === o ? 1 : 0; }
export function noArgument() { return eval() === undefined ? 1 : 0; }
export function argsEvaluatedFirst() {
  var seen = 0;
  var src = ["x", "y"].join("");
  try { eval((seen = 1, src)); } catch (e) { return seen === 1 && e instanceof EvalError ? 1 : 2; }
  return 3;
}
export function constantFolds() { return eval("1 + 1"); }
`;

it("#6956 direct and indirect eval answer as in Node", async () => {
  const { js2, node } = await allAnswers(SOURCE);
  expect(js2).toEqual(node);
});
