// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { abortsAtRunTime, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

it("compiles General_Category sets from runtime patterns and handles the short alias and final span", async () => {
  const source = `
    function make(pattern, flags) { return new RegExp(pattern, flags); }
    var slash = String.fromCharCode(92);
    var pattern = slash + "p" + "{Letter}";
    var letter = make(pattern, "u");
    if (letter.source !== pattern || letter.flags !== "u" ||
        !letter.test("é") || !letter.test("𐐀") || letter.test("0")) throw 1;
    var negated = make(slash + "P" + "{gc=Nd}", "u");
    if (negated.test("٦") || !negated.test("x")) throw 2;
    var last = "\u{10ffff}";
    if (!make(slash + "p" + "{Any}", "u").test(last) ||
        !make(slash + "p" + "{Cn}", "u").test(last)) throw 3;
  `;
  expect(() => runInNewContext(source)).not.toThrow();
  expect(await runPrepared(source, runnerOptions())).toBe("returned");
});

it("keeps the explicit refusal for properties outside the runtime grammar", async () => {
  await abortsAtRunTime(
    `function make(p, flags) { return new RegExp(p, flags); } make(String.fromCharCode(92) + "p{Script=Greek}", "u");`,
    runnerOptions(),
    "RegExp pattern outside the run-time compiler",
  );
});
