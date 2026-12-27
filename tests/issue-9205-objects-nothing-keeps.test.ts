// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9205) On linear memory, a function gives back the instances that nothing keeps when it returns. Each program makes
// two more instances behind the one it looks at, which would show in it if its memory were theirs.
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { answers, engineAnswer, KEPT, PASSING, program, temporaryIn } from "./helpers/temporary-objects.js";

async function check(source: string, isTemporary: boolean): Promise<void> {
  expect(temporaryIn(source)).toEqual(isTemporary ? ["D"] : []);
  const answer = engineAnswer(source);
  expect(await answers(source)).toMatchObject({ answers: [answer, answer], reuses: isTemporary });
}

describe("#9205 instances that nothing keeps", { timeout: 120_000 }, () => {
  it.each(PASSING)("%s", (_, code) => check(program(code), true));

  it.each(KEPT)("kept as %s", (_, code) => check(program(code), false));

  /** `test` checks the answer itself, because the host cannot call a function of a script. */
  it.each([
    [
      "read later",
      "function make(d) { var all = arguments; d = new D(1, 2); return function () { return all[0].a; }; }",
    ],
    [
      "handed on",
      "function read(all) { return function () { return all[0].a; }; } function make(d) { d = new D(1, 2); return read(arguments); }",
    ],
    [
      "applied",
      "function read(d) { return function () { return d.a; }; } function make(d) { d = new D(1, 2); return read.apply(null, arguments); }",
    ],
  ])("kept by the `arguments` that show what a sloppy parameter holds, %s", async (_, code) => {
    const source = `
      function D(a, b) { this.a = a; this.b = b; } function other() { var d = new D(1000, 2000), e = new D(3000, 4000); return d === e ? 0 : d.a + e.b; }
      ${code}
      var kept = make(null); other(); other(); if (kept() !== 1) throw new Error("reused");`;
    expect(temporaryIn(source)).toEqual([]);
    const options = {
      allowJs: true,
      target: "linear",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    };
    const built = await compileMulti({ "a.js": source }, "a.js", options as never);
    expect(built.success).toBe(true);
    await WebAssembly.instantiate(built.binary as BufferSource, {});
  });

  it.each([
    ["a method", "class B extends A { later() { return () => super.get(); } }"],
    ["a field", "class B extends A { later = () => super.get(); }"],
  ])("kept by an arrow function in %s that uses `super`", (_, code) =>
    expect(
      temporaryIn(`class A { constructor() { this.a = 1; } get() { return this.a; } } ${code}
        function make() { return new B().later(); } export function run() { return make()(); }`),
    ).toEqual([]),
  );

  /** Generators are refused on linear memory, so only the analysis has a say. */
  it.each([
    [
      "a local",
      "function* steps() { var d = new D(1, 2); yield 1; yield sum(d); } function test() { return steps().next().value; }",
    ],
    ["a parameter", "function* steps(d) { yield sum(d); } function test() { return steps(new D(1, 2)).next().value; }"],
    [
      "an argument",
      "function* steps() { yield sum(new D(1, 2), yield 1); } function test() { return steps().next().value; }",
    ],
    [
      "an argument in a computed key",
      "function* steps() { yield { [sum(new D(1, 2), yield 1)]() {} }; } function test() { return steps().next().value; }",
    ],
    ["a value", "function* steps() { yield new D(1, 2); } function test() { return sum(steps().next().value); }"],
    [
      "`this`",
      "D.prototype.steps = function* () { yield this.a; }; function test() { return new D(1, 2).steps().next().value; }",
    ],
    [
      "a local over `await`",
      "async function wait() { var d = new D(1, 2); await 1; return sum(d); } function test() { wait(); return 1; }",
    ],
  ])("kept by a function that runs in steps, as %s", (_, code) => expect(temporaryIn(program(code))).toEqual([]));

  it.each([
    ["with one in each call", 40, ""],
    [
      "also where a loop gives back memory in between",
      100,
      "if (n === 9) for (var i = 0; i < 3000; i++) d.b += [i].length;",
    ],
  ])("reuses the memory of calls that have ended, %s", async (_, most, extra) => {
    // The first `new` makes the function object of `D` (#9471). It stays, and with it the memory of the first call from
    // the host, which is a small one here.
    const source = program(`
      var calls = 0;
      function walk(n) { var d = new D(n, 1); if (n > 0) { d.b += walk(n - 1); d.b += walk(n - 1); } ${extra} return d.b; }
      function test() { return walk(calls++ ? 20 : 0); }`);
    const { answers: found, megabytes } = await answers(source, 3);
    const later = engineAnswer(source.replace("calls = 0", "calls = 1"));
    expect(found).toEqual([engineAnswer(source), later, later]);
    expect(megabytes).toBeLessThan(most);
  });

  it("does not repeat the code that gives memory back at each `return`", async () => {
    const steps = (count: number): string =>
      Array.from({ length: count }, (_, i) => `var d${i} = new D(n, ${i}); if (sum(d${i}) === n) return ${i};`).join(
        " ",
      );
    const size = async (count: number): Promise<number> => {
      const { bytes } = await answers(
        program(`function f(n) { ${steps(count)} return n; } function test() { return f(5); }`),
      );
      return bytes;
    };
    const [none, some, more] = [await size(1), await size(41), await size(81)];
    expect((more - some) / (some - none)).toBeLessThan(1.2);
  });
});
