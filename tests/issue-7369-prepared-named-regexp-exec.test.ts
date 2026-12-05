// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

const constructorSource = "function make(pattern, flags) { return new RegExp(pattern, flags); }";

it.each([
  [
    "a live constructor and an independent exec in the same program",
    String.raw`
    var plain=make("x","");
    if (plain.exec("x")[0] !== "x") throw 1;
    var regexp=make("(?<year>\\d{4})-(?<month>\\d{2})", "u");
    if (regexp.source !== "(?<year>\\d{4})-(?<month>\\d{2})" || regexp.flags !== "u") throw 2;
    var result=regexp.exec("2026-12");
    if (result.groups.year !== "2026" || result.groups.month !== "12") throw 3;
  `,
  ],
  [
    "undefined own values, source order and a null prototype",
    `
    var regexp=make("(?<optional>a)?(?<__proto__>b)(c)(?<last>d)", "g");
    var match=regexp.exec("xbcd");
    if (match.index !== 1 || regexp.lastIndex !== 4 || Object.prototype.isPrototypeOf.call(Object.prototype, match.groups)) throw 1;
    var keys=Object.keys(match.groups);
    if (keys.length !== 3 || keys[0] !== "optional" || keys[1] !== "__proto__" || keys[2] !== "last") throw 2;
    if (!Object.prototype.hasOwnProperty.call(match.groups, "optional") || match[1] !== undefined || match.groups.optional !== undefined) throw 3;
    var descriptor=Object.getOwnPropertyDescriptor(match.groups, "__proto__");
    if (descriptor.value !== "b" || !descriptor.configurable || !descriptor.enumerable || !descriptor.writable ||
        match.groups.last !== "d" || match[3] !== "c") throw 4;
    if (regexp.exec("xbcd") !== null || regexp.lastIndex !== 0) throw 5;
    var again=regexp.exec("xbcd");
    if (again.groups === match.groups) throw 6;
  `,
  ],
  [
    "a literal, a static constructor and an absent names table",
    `
    var fromLiteral=/(?<a>a)/.exec("a"), fromConstructor=(new RegExp("(?<b>b)")).exec("b");
    var noNames=make("(c)", "").exec("c");
    if (fromLiteral.groups.a !== "a" || fromConstructor.groups.b !== "b") throw 1;
    if (!("groups" in noNames) || noNames.groups !== undefined || noNames[1] !== "c") throw 2;
  `,
  ],
  [
    "named string replacements, optional and absent names, and a literal token",
    `
      var re = make("(?<hit>a)(?<miss>z)?", "");
      var out = "za".replace(re, "$<hit>:$<miss>:$<unknown>:$<hit");
      if (out !== "za:::$<hit") throw 1;
      if ("a".replace(/a/, "$<hit>") !== "$<hit>") throw 2;
    `,
  ],
])("materializes named captures for %s", async (_label, checks) => {
  const source = checks.includes("make(") ? constructorSource + checks : checks;
  expect(() => runInNewContext(source)).not.toThrow();
  expect(await runPrepared(source, runnerOptions())).toBe("returned");
});
