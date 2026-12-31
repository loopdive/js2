// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — functions that a program keeps as properties of a function, as
// test262's assert.js does (`assert.sameValue = function (actual, expected,
// message) { … }`). Every program answers as in Node.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

/** What `run` answers, which has to be what it answers in Node. */
async function run(source: string): Promise<unknown> {
  const { js2, node } = await bothAnswers(source, "run", [], { fileName: "test.js", skipSemanticDiagnostics: true });
  expect(js2).toBe(node);
  return js2;
}

const SAME_VALUE = `/** @returns {number} */ function subject() { return 0; }
subject.is = function (a, b) { return a === b; };
subject.same = function (actual, expected, message) {
  try {
    if (subject.is(actual, expected)) {
      return;
    }
  } catch (error) {
    throw error;
  }
  if (message === undefined) {
    message = '';
  } else {
    message += ' ';
  }
  message += 'Expected ' + actual;
  throw message;
};
export function run() {
  var n = 0;
  try { subject.same(1, 1); n += 1; } catch (e) { n += 10; }
  try { subject.same(1, 2, "m"); n += 100; } catch (e) { n += 1000; }
  try { subject.same(3, 4); n += 100; } catch (e) { n += 10000; }
  return n;
}`;

describe("#7106 Stage 4 — functions kept on a function, called by the program", () => {
  it("assert.sameValue as test262 writes it", async () => {
    expect(await run(SAME_VALUE)).toBe(11001);
  });

  it("builds the thrown message through the reassigned dynamic parameter", async () => {
    const source = SAME_VALUE.replace(
      /export function run\(\) \{[\s\S]*$/,
      `export function run() {
  var n = 0;
  try { subject.same(1, 2, "m"); } catch (e) { if (e === "m Expected 1") n += 1; }
  try { subject.same(1, 2); } catch (e) { if (e === "Expected 1") n += 10; }
  return n;
}`,
    );
    expect(await run(source)).toBe(11);
  });

  it("an early return ends the function only", async () => {
    const source = `/** @returns {number} */ function subject() { return 0; }
subject.check = function (a, b) { if (a === b) { return; } throw a; };
export function run() {
  var n = 0;
  try { subject.check(1, 1); n += 1; } catch (e) { n += 10; }
  try { subject.check(1, 2); n += 100; } catch (e) { n += 1000; }
  return n;
}`;
    expect(await run(source)).toBe(1001);
  });

  it("a function that writes `this`", async () => {
    const source = `/** @returns {number} */ function subject() { return 0; }
subject.self = function (a) { if (a === 1) { return; } this.x = a; };
export function run() { subject.self(1); return 1; }`;
    expect(await run(source)).toBe(1);
  });
});

describe("#7106 Stage 4 — methods of its parameters", () => {
  it("on an array, a number and a symbol", async () => {
    const source = `/** @returns {number} */ function subject() { return 0; }
subject.check = function (list, n, sym) {
  if (list.join(", ") !== "1, 2") throw "join";
  if (n.toString() !== "5") throw "number";
  if (sym.toString() !== "Symbol(x)") throw "symbol";
};
export function run() {
  var out = 0;
  try { subject.check([1, 2], 5, Symbol("x")); out += 111; } catch (e) { out += 1; }
  return out;
}`;
    expect(await run(source)).toBe(111);
  });
});
