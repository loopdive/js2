// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10035: a program can have any number of structs with equal fields, and a test still tells them apart. */
import { describe, expect, it } from "vitest";
import { check, checkLiterals, engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";

/** More than the 63 parents in a row that an engine takes. */
const MANY = 80;
const many = (text: (index: number) => string): string => Array.from({ length: MANY }, (_, i) => text(i)).join("\n");

describe("#10035 many structs with equal fields", { timeout: 300_000 }, () => {
  it("a literal at each of many calls", async () => {
    const literal = (i: number) => `{ a: ${i}, b: 1 }`;
    const source = `${POINT} var kept = [], o = { add: function (v) { kept.push(v); } };
      function test() { new P(1, 2).who(); ${many((i) => `o.add(${literal(i)});`)} return kept.map(function (v) { return v.a + v.b; }).join(); }`;
    await checkLiterals(source, [`{ add: function (v) { kept.push(v); } }`, ...many(literal).split("\n")]);
  });

  it("literals with other names, read where any of them can be", async () => {
    const source = `${POINT} var out = "";
      function read(v) { ${[0, 1, 64, MANY - 1].map((i) => `if (v.a${i} !== undefined) out += v.a${i} + ",";`).join(" ")} }
      function test() { new P(1, 2).who(); ${many((i) => `read({ a${i}: ${i} * 2 });`)} return out; }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("`instanceof` with constructors that differ in nothing else", async () => {
    const source = `${many((i) => `function C${i}(a) { this.a = a; }`)}
      function which(v) { var found = ""; ${many((i) => `if (v instanceof C${i}) found += "${i}:" + v.a;`)} return found; }
      function test() { var out = []; ${many((i) => `out.push(which(new C${i}(${i})));`)} return out.join(); }`;
    await check(
      source,
      many((i) => `C${i}`)
        .split("\n")
        .sort(),
    );
  });

  it("groups that refer to each other alike", async () => {
    const source = `
      function A(next) { this.next = next; } function B(next) { this.next = next; }
      function which(v) { return (v instanceof A ? "A" : "") + (v instanceof B ? "B" : ""); }
      function test() { var a = new A(new A(null)), b = new B(new B(null)); return [a, a.next, b, b.next].map(which).join(); }`;
    await check(source, ["A", "B"]);
  });
});
