// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10940: `"a" === x` is as fast as `x === "a"`: a strict comparison knows a string literal on either side. Each program
 * runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { agrees, programOf, textOf } from "./helpers/sealed-programs.js";
import { watInstructionCount } from "./helpers/wat-functions.js";

const TIMEOUT = { timeout: 120_000 };

/** Values of each kind that equal one of the literals, or nearly do. */
const VALUES = `var made = ["a", "b"].map(function (c) { return c + ""; });
  var values = ["a", "ab", "", "1", made[0], made.join(""), 0, 1, NaN, true, false, null, undefined, ["a"], [], [1], { toString: function () { return "a"; } }, Object("a"), Symbol.iterator, 1n];`;

const LITERALS = ['"a"', '"ab"', '""', "`1`"];

describe("#10940 a string literal on the left", TIMEOUT, () => {
  it.each(["===", "!=="])("is as good as one on the right of %s", async (operator) => {
    // In `test`: code that the program runs at its start has run before the module is written.
    const size = async (spell: (literal: string) => string): Promise<number> => {
      const tests = LITERALS.map((literal, i) => `if (${spell(literal)}) n += ${10 ** i};`);
      const source = `${VALUES} function test() { let n = 0; for (const x of values) { ${tests.join(" ")} } return n; }`;
      return watInstructionCount(await textOf(source, "test"));
    };
    const onTheRight = await size((literal) => `x ${operator} ${literal}`);
    expect(onTheRight).toBeGreaterThan(50);
    expect(await size((literal) => `${literal} ${operator} x`)).toBe(onTheRight);
  });
  it.each(["===", "!==", "==", "!="])("answers as in the engine with %s", (operator) =>
    agrees(
      programOf(
        `${VALUES} values.forEach(function (x) { see(["a" ${operator} x, "ab" ${operator} x, "" ${operator} x, "1" ${operator} x, \`a\` ${operator} x, ("a") ${operator} x].join("")); });`,
      ),
    ),
  );
  it("runs its operands and conversions once and in order", () =>
    agrees(
      programOf(`var n = 0; var o = { get x() { see("get" + n++); return "a"; }, toString: function () { see("text"); return "a"; }, valueOf: function () { see("value"); return this; } };
        see("a" === o.x); see("a" == o); see("b" != o); see("a" === (see("first"), o.x)); see(("a", o).x === "a"); see("a" === "a"); see("a" === "b");
        var bad = { toString: function () { throw new RangeError("no"); } }; try { see("a" == bad); } catch (e) { see(e.name); } see("a" === bad);`),
    ));
  it("finds the units of a text in a class", () =>
    agrees(
      programOf(`class Reader { constructor(text) { this.text = text; this.at = 0; this.current = null; this.next(); }
          next() { this.current = this.at < this.text.length ? this.text[this.at++] : null; }
          skip() { while (" " === this.current || "\\n" === this.current) this.next(); }
          word() { let s = ""; while (null !== this.current && " " !== this.current && "\\n" !== this.current) { s += this.current; this.next(); } return s; } }
        const r = new Reader("  ab \\n c"); while (r.current !== null) { r.skip(); see(r.word()); }`),
    ));
});
