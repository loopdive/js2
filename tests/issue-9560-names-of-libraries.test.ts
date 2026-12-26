// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9560) The global object's properties beside a library, whose top-level names are its own, and the names of
// libraries that a program does not get.
import { it } from "vitest";
import { scriptPrints } from "./helpers/prepared-module-agreement.js";

it("a name that the library declares leaves the global function of that name in place", { timeout: 120_000 }, () =>
  scriptPrints(
    `var test = isNaN, make = new Function("return isFinite"), list = Intl.PluralRules;
console.log(typeof list + test("a") + make()("a"));`,
    {},
    "functiontruefalse\n",
  ),
);

it.each(["Temporal", "window"])("the global object has no %s that nothing makes", { timeout: 60_000 }, (name) =>
  scriptPrints(`var found = globalThis.${name}; console.log(typeof found);`, {}, "undefined\n"),
);
