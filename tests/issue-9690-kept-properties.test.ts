// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9690: a property that a program uses as a variable of its own is read from a global. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };
const POINT = `function P(x) { this.x = x; }`;

async function globalsOf(source: string): Promise<boolean> {
  const { answer, text } = await answerAndTextOf(source, "g");
  expect(answer).toBe(engineAnswerOf(source));
  return text.includes("global.set");
}

describe("#9690 kept properties", TIMEOUT, () => {
  const program = (then: string, read = "S.n"): string =>
    `${POINT} function S() {} S.n = 0.5; function g() { return ${read}; } function test() { var out = [new P(1).x, g()]; ${then} out.push(g()); return out.join(); }`;

  it.each([
    ["a constant that a function stores", "(function () { S.n = 0.25; })();"],
    ["a later assignment", "S.n = 3; out.push(g()); S.n = 'a';"],
    ["null and undefined", "S.n = null; out.push(g()); S.n = undefined;"],
    ["an assignment inside the assigned value", "try { S.n = (S.n = 3, function () { throw 1; })(); } catch (e) {}"],
  ])("reads %s from a global", async (_, then) => expect(await globalsOf(program(then))).toBe(true));

  it("keeps an instance of a constructor", async () => {
    const source = program("S.n = new P(2); out.push(g().x); S.n = 0;");
    expect((await run(source)).answer).toBe(engineAnswerOf(source)); // `g` is part of its callers here
  });

  it("reads what an assignment under another name of the object stores", async () =>
    expect(
      await globalsOf(`${POINT} var N = {}; N.S = function () {}; (function () { var T = N.S; T.set = function (v) { T.n = v; }; })();
        function g() { return N.S.n; } function test() { var out = [g(), new P(1).x]; N.S.set(4); out.push(g()); N.S.set("a"); out.push(g()); return out.join(); }`),
    ).toBe(true));

  it("keeps the identity of a function", async () =>
    expect(
      await globalsOf(`${POINT} function S() {} S.f = function () { return this === S; }; S.h = S.f;
        function g() { return S.f; } function test() { var first = g(); return [new P(1).x, S.f(), g() === S.h, first === g()].join(); }`),
    ).toBe(true));

  it.each([
    ["a compound assignment", "S.n += 2; S.n++;"],
    ["a pattern", "[S.n] = [5];"],
    ["a loop", "for (S.n of [8]);"],
    ["delete", "delete S.n;"],
    ["a computed key", "S[out.length > 1 ? 'n' : 'm'] = 9;"],
    ["Object.assign", "Object.assign(S, { n: 7 });"],
    ["Object.defineProperty", "Object.defineProperty(S, 'n', { value: 3 });"],
    ["Object.freeze", "Object.freeze(S); S.n = 8;"],
    ["an assignment to one of several objects", "[{ n: 4 }, S].forEach(function (o) { o.n = 9; });"],
  ])("searches where the property also changes by %s", async (_, then) =>
    expect(await globalsOf(program(then))).toBe(false),
  );

  it("searches where a prototype has the property too", async () =>
    expect(
      await globalsOf(`${POINT} function S() {} function g() { return S.n; }
        function test() { var out = [new P(1).x, g()]; Function.prototype.n = 6; out.push(g()); S.n = 2; out.push(g()); return out.join(); }`),
    ).toBe(false));
});
