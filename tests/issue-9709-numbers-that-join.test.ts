// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9709: numbers that can be undefined, and instances, stay what they are in `? :`, `&&`, `||`, `??` and settings. */
import { describe, expect, it } from "vitest";
import { randomJoinProgram } from "./helpers/random-join-program.js";
import { answerAndTextOf, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };
const P = `function P(x) { this.x = x; this.next = null; }`;
/** `f` runs as often as it takes to stay a function of its own. */
const calling = (f: string, calls: string): string =>
  `${P} ${f} function test() { var a = [1, 0, 2.5], p = new P(1), q = new P(2), out = []; q.next = p; ${calls} return out.join(); }`;

const agrees = async (source: string): Promise<void> => expect((await run(source)).answer).toBe(engineAnswerOf(source));

/** The program answers as in the JS engine, and `f` makes no box and tests no dynamic value. */
async function boxesNothing(source: string): Promise<void> {
  const { answer, text } = await answerAndTextOf(source, "f");
  expect(answer).toBe(engineAnswerOf(source));
  expect(text).toContain("(func");
  expect(text).not.toMatch(/__box_number|__extern_is_undefined|js\.object\.parse-int/);
}

describe("#9709 values that join", TIMEOUT, () => {
  it.each([
    ["? :", "return (a[i] < a[j] ? a[i] : a[j]) * 2;"],
    ["&&", "return (a[i] && a[j]) * 2;"],
    ["||", "return (a[i] || a[j]) * 2;"],
    ["??", "return (a[i] ?? a[j]) * 2;"],
    ["a comparison with undefined", "return a[i] === undefined ? 1 : 2;"],
  ])("needs no box for %s", (_, body) =>
    boxesNothing(
      calling(
        `function f(a, i, j) { ${body} }`,
        "for (var i = 0; i < 4; i++) for (var j = 0; j < 4; j++) out.push(f(a, i, j), f(a, j, i));",
      ),
    ),
  );

  it.each([1, 2, 3, 5, 8, 13, 21, 34])("answers as the engine for random program %i", (seed) =>
    agrees(randomJoinProgram(seed)),
  );

  it("tells null, undefined and an instance apart", () =>
    agrees(
      `${P} function f(p) { return [p.next === undefined, p.next === null, p.next !== undefined, p.next !== null, p.next == null].join(); }
      function test() { var p = new P(1), q = new P(2), r = new P(3); q.next = p; r.next = undefined; return [p, q, r].map(f).join(";"); }`,
    ));

  it("runs only the arm that the condition selects", () =>
    agrees(
      `${P} var log = ""; function at(a, i) { log += i; return a[i]; } function f(a, i, j) { return i ? at(a, i) || at(a, j) : at(a, j) && at(a, i); }
      function test() { new P(1); var a = [1, 0]; return [f(a, 0, 1), f(a, 1, 0), f(a, 1, 5), f(a, 0, 0), log].join(); }`,
    ));
});

describe("#9709 parseInt of a number", TIMEOUT, () => {
  it("answers an integer without its text", () =>
    boxesNothing(
      `${P} function f(x) { return x * 2; } function test() { new P(1); return [f(parseInt(3)), f(4)].join(); }`,
    ));

  it.each(["parseInt(v)", "parseInt(v, 10)", "parseInt(v, 16)", "parseInt(v, 0)"])(
    "answers as the engine for %s",
    (call) =>
      agrees(
        `${P} function f(v) { var r = ${call}; return r === 0 ? 1 / r : r; }
      function test() { new P(1); return [0, -0, 1, -7, 2.5, -2.5, -0.5, 1e20, 1e21, -1e21, 1.5e300, 5e-7, NaN, Infinity, 4294967296].map(f).join(); }`,
      ),
  );
});

describe("#9709 settings of a program", TIMEOUT, () => {
  const settings = (stores: string, use: string): string =>
    `${P} function S() {} ${stores} function f(p) { return ${use}; } function test() { var p = new P(3), out = []; for (var i = 0; i < 3; i++) out.push(f(p)); S.a = S.a + 1; out.push(f(p)); return out.join(); }`;

  it("reads a number without a box", () => boxesNothing(settings("S.a = 0.5; S.zero = 0;", "p.x * S.a + S.zero")));

  it.each([
    ["zeros and NaN", "S.a = 0; S.b = -0; S.c = NaN;", `[S.a, 1 / S.b, S.c].join(":")`],
    ["a string and a number", `S.a = 1; S.a = S.a + "s";`, "S.a"],
    ["undefined", "S.a = 1; S.b = undefined;", "S.b === undefined ? S.a : S.b"],
  ])("keeps %s", (_, stores, use) => agrees(settings(stores, use)));

  it("reads undefined before the first store", () =>
    agrees(
      `${P} function S() {} function f() { return S.a; } function test() { new P(1); var out = [f()]; S.a = 2; out.push(f(), f()); return out.join(); }`,
    ));
});
