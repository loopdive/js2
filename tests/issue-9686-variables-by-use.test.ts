// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9686: a variable that holds an object and later a number, and accesses whose receiver can be null or undefined. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, engineAnswerOf, run } from "./helpers/sealed-programs.js";
import { randomVariableProgram } from "./helpers/random-variable-program.js";

const TIMEOUT = { timeout: 120_000 };
const POINT = `function P(x) { this.x = x; this.next = null; } P.prototype.plus = function (n) { return this.x + n; };`;

const agrees = async (source: string): Promise<void> => expect((await run(source)).answer).toBe(engineAnswerOf(source));

/** Agrees with the engine, and `f` makes no boxed number. */
async function boxesNothing(source: string): Promise<void> {
  const { answer, text } = await answerAndTextOf(source, "f");
  expect(answer).toBe(engineAnswerOf(source));
  expect(text).not.toMatch(/box_number/);
}

describe("#9686 variables by their uses", TIMEOUT, () => {
  it("holds a number that follows an object as a number", () =>
    boxesNothing(`${POINT}
      function f(p, n) { var t = p, s = 0; s += t.x; for (var i = 0; i < n; i++) { t = s * 0.5; s += t; } t = p; return s + t.x; }
      function test() { return f(new P(3), 4) + f(new P(0.5), 2); }`));

  it.each([
    [
      "undefined before the first store",
      `var o = "", v; for (var i = 0; i < 4; i++) { o += v; v = i * 2; if (i === 1) continue; o += v + 1; v = "s" + i; } return o + v;`,
    ],
    [
      "an exception between two stores",
      `var o = "", v = 1; try { v = 2; o += v; v = "t"; throw 1; } catch (e) { o += v; v = 3; } o += v; v = 4.5; return o + v * 2;`,
    ],
    [
      "a labelled break",
      `var o = "", v = 1; all: while (true) { v = v + 1; if (v > 5) break all; o += v; } o += v; v = new P(1); o += v.x; v = -0; return o + 1 / v;`,
    ],
    [
      "a function that closes over it",
      `var o = [], v = 7, g = function () { return v; }; v = o; v = 8; return g() + typeof v;`,
    ],
    [
      "a switch that falls through",
      `var o = "", v = 3; switch (v) { case 3: v = "c"; default: o += v; v = 9; } return o + v;`,
    ],
    ["a store that no read sees", `var o = 0, v = new P(1); o = v.x; v = (o++, 5); v = (o++, "x"); return o + v;`],
  ])("keeps %s", (_, body) => agrees(`${POINT} function f() { ${body} } function test() { return f(); }`));

  it("keeps a parameter that is stored again", () =>
    agrees(
      `${POINT} function f(v) { var r = v; v = 1; if (r) v = "q"; return v + r; } function test() { return f(0) + f(2) + f("z"); }`,
    ));

  it("keeps the values at each yield", () =>
    agrees(`${POINT} function* g() { var v = 1; yield v; v = "b"; yield v; v = 2; yield v + new P(1).x; }
      function test() { var o = ""; for (var v of g()) o += v; return o; }`));

  it.each([1, 2, 3, 5, 8, 13])("answers as the engine for random program %i", (seed) =>
    agrees(randomVariableProgram(seed)),
  );
});

describe("#9686 receivers that can be null or undefined", TIMEOUT, () => {
  const each = (list: string, use: string): string =>
    `${POINT} function Q(x) { this.y = 1; this.x = x; } Q.prototype.only = function () { return 1; }; function f(p) { ${use} }
    function test() { var list = [${list}], out = []; for (var i = 0; i < list.length; i++) try { out.push(f(list[i])); } catch (e) { out.push(e.name); } return out.join(); }`;

  it("reads a number without a box", () =>
    boxesNothing(each("null, new P(1), undefined, new P(2.5)", "return p.x * 2;")));

  it.each([
    ["a store", "null, new P(1), undefined", "p.x = p.x + 1; return p.x;"],
    ["several constructors", "null, new P(1), new Q(2), undefined", "p.x = p.x + 1; return p.x;"],
    [
      "a field that is null",
      "new P(1), null",
      "p.next = new P(4); var t = p.next.x; p.next = null; return t + p.next.x;",
    ],
    ["a method", "null, new P(1), undefined", "return p.plus(2);"],
    ["a method that one constructor lacks", "null, new P(1), new Q(2), undefined", "return p.plus(2);"],
    ["an array", "null, [1, 2], undefined, [7, 8, 9]", "p.push(4); return p[1] + p.length;"],
  ])("throws a TypeError for %s", (_, list, use) => agrees(each(list, use)));
});
