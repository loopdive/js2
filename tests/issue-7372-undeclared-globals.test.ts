// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7372 slice 3) A name no declaration binds, written by an assignment, is a property of the Script's global object:
// a sloppy write creates it, a read or strict write while it is absent throws ReferenceError, and `typeof` answers
// "undefined". Each program runs in a fresh node realm for the expected verdict and through the strict Prepared
// entry, once as written and once with its last check inverted, so a check that cannot fail is caught.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { TEST262_SCRIPT, preparedScriptRefusal, runPreparedScript } from "./helpers/prepared-script-run.js";

const referenceError = (body: string) =>
  `try { ${body}; throw 1; } catch (e) { if (!(e instanceof ReferenceError)) throw 2; }`;

const cases = [
  ["a sloppy write creates the property a later read sees", `y = 1; if (y !== 1) throw 1;`, `y !== 1`],
  ["the left operand is read before the right one writes", referenceError("x + (x = 1)"), `"x" in this`],
  ["an assignment's value is the property's value", `if ((z = 2) + z !== 4) throw 1;`, `z !== 2`],
  [
    "typeof answers before and after the write",
    `if (typeof q !== "undefined") throw 1; q = 3;`,
    `typeof q !== "number"`,
  ],
  [
    "a function's write is the global object's property",
    `function f() { w = 5; } f(); if (this.w !== 5) throw 1;`,
    `w !== 5`,
  ],
  [
    "a generated function writes the script property only when the receiver is global",
    `var f = Function("v", "this.field = v"); var other = {}; f.call(other, 1);
     if ("field" in this || typeof field !== "undefined" || other.field !== 1) throw 1;
     f.apply(null, [2]); if (field !== 2 || this.field !== 2) throw 1;
     delete this.field;`,
    `"field" in this`,
  ],
  [
    "the generated function's parameter stays local and strict calls keep a null receiver",
    `var f = Function("note", "'use strict'; this['note'] = note");
     var threw = false; try { f.call(null, 5); } catch (e) { threw = e instanceof TypeError; }
     if (!threw || "note" in this) throw 1;
     f.call(this, 7); var other = {}; f.call(other, 9);`,
    `other.note !== 9 || this.note !== 7`,
  ],
  [
    "a sloppy function can return either the global receiver or a borrowed receiver",
    `var put = function (n) { this.touched = n; return this; };
     var globalResult = put.call(void 0, 1); var other = {}; var objectResult = put.call(other, 2);`,
    `globalResult["touched"] !== 1 || objectResult !== other || other.touched !== 2`,
  ],
  [
    "a generated receiver write respects an inherited setter",
    `var stored = 0;
     Object.defineProperty(Object.prototype, "q", {
       get: function () { return stored + 1; }, set: function (n) { stored = n; }
     });
     var set = Function("this.q = 3"); set.call(null);`,
    `stored !== 3 || this.q !== 4 || Object.prototype.hasOwnProperty.call(this, "q")`,
  ],
  ["updates read the property first", `c = 1; c++; c += 2; ${referenceError("d++")}`, `c !== 4`],
  [
    "the created property is a configurable, enumerable, writable data property",
    `y = 1; var d = Object.getOwnPropertyDescriptor(this, "y");`,
    `!d.writable || !d.enumerable || !d.configurable`,
  ],
  ["a strict read before the write throws", `"use strict"; ${referenceError("x + (x = 1)")}`, `"x" in this`],
  [
    "a strict write of an absent name throws and creates nothing",
    `"use strict"; ${referenceError("x = 1")}`,
    `"x" in this`,
  ],
  [
    "a strict write of a created property stores",
    `function s() { y = 1; } function t() { "use strict"; y = 2; } s(); t();`,
    `y !== 2`,
  ],
  ["delete removes a created property", `x = 1; if (delete x !== true) throw 1; ${referenceError("x")}`, `"x" in this`],
  ["delete of an absent name answers true", `if (delete x !== true) throw 1; x = 1;`, `x !== 1`],
] as const;

describe("#7372 slice 3: assignments to undeclared names on the Prepared path", () => {
  it.each(cases)(
    "%s",
    async (_label, body, failure) => {
      const source = (wrong: boolean) => `${body}\nif (${wrong ? "!" : ""}(${failure})) throw 9;`;
      expect(() => runInNewContext(source(false), constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(() => runInNewContext(source(true), constants.DONT_CONTEXTIFY)).toThrow();
      expect(await runPreparedScript(source(false), "test.js", TEST262_SCRIPT)).toBe("returned");
      expect(await runPreparedScript(source(true), "test.js", TEST262_SCRIPT)).toBe("threw");
    },
    60_000,
  );

  it("leaves a script with `with` to the existing refusal", async () => {
    expect(await preparedScriptRefusal(`var o = {}; with (o) { k = 1; } k;`, "test.js", TEST262_SCRIPT)).toMatch(
      /with|undeclared/,
    );
  }, 60_000);
});
