// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10859) A text against a literal: lengths and units of two flat strings, without the questions for their hashes. */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

/** Around 8 and 16 units, where the linear backend changes from one step to several. */
const LENGTHS = [2, 3, 4, 7, 8, 9, 15, 16, 17, 33];
const TEXTS = LENGTHS.map((length) => "abcdefgh\u4e2d".repeat(4).slice(0, length));
const LITERALS = TEXTS.map((text) => JSON.stringify(text));

/** Each form of a text against each literal; `forms` also differ from it in one unit, or in what stands around them. */
const PROGRAM = `
  var texts = [${LITERALS}];
  var tests = [${LITERALS.map((text) => `function (s) { return s === ${text}; }`)}];
  function pick(s) { switch (s) { ${LITERALS.map((text, at) => `case ${text}: return ${at};`).join(" ")} } return -1; }
  function forms(s) {
    var source = "<" + s + ">", joined = "";
    for (var i = 0; i < s.length; i++) joined += s[i];
    var all = [s, source.slice(1, -1), joined, source.slice(0, -2), source.slice(2)];
    for (i = 0; i < s.length; i++) all.push((s.slice(0, i) + "!" + s.slice(i + 1) + "?").slice(0, -1));
    return all;
  }
  texts.forEach(function (text) {
    print(forms(text).map(function (form) {
      return pick(form) + ":" + tests.map(function (test) { return +test(form); }).join("");
    }).join());
  });
  print([1, null, undefined, {}].map(function (v) { return pick(v) + tests[2](v); }).join());`;

describe("a text against a literal", () => {
  it("answers as Node", () => printsAsNode(PROGRAM, ["wasmgc", "linear"]), 60_000);

  it("goes to the equality of two strings only for one that is not flat", async () => {
    const result = await compileAfterRpc(`var print = function () {};${PROGRAM}`, {
      ...runnerOptions(),
      emitWat: true,
    });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const rest = watFunction(result.wat!, "__str_equals_literal_rest");
    expect(rest.match(/\bcall\b/g)).toHaveLength(1);
  }, 60_000);
});
