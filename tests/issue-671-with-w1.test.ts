// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #671: `delete name` in a `with` deletes from the object that direct reads and stores use before and after it. */
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const TARGET = `var target = { p1: 7, p2: "kept", p3: "deleted", valueOf: function () { return 29; },
  hook: function (n) { return n + 31; } };`;
const WITH = `var deleted = false;
with (target) { p1 = 11; p2 = "changed"; hook = function (n) { return n + 41; }; deleted = delete p3; }`;
const READ = `[deleted, target.p1, target.p2, target.p3, "p3" in target, target.valueOf === target.valueOf, target.valueOf(),
  target.hook(2)].join()`;

const PROGRAMS: readonly (readonly [string, string])[] = [
  ["the script", `${TARGET} ${WITH} var out = ${READ}; target.p2 = "directly changed"; out += target.p2;`],
  ["a function with its own object", `function f() { ${TARGET} ${WITH} return ${READ}; } var out = f();`],
  ["a function with the script's object", `${TARGET} function f() { ${WITH} return ${READ}; } var out = f();`],
  [
    "a function beside one that has an object of the same name",
    `function consume(value) { return value.n; }
     function f() { var target = { p1: 1, p3: 3 }; with (target) { delete p3; } return target.p3 === undefined; }
     function g() { var target = { n: 7 }; return f() + "," + consume(target); }
     var out = g();`,
  ],
];

describe("#671 delete of a name in a with", () => {
  it.each(PROGRAMS)("in %s", (_, body) => agreesWithNode(body, true, runnerOptions()), 120_000);
});
