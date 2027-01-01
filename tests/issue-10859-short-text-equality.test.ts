// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10859) Texts of fewer than 16 bytes are compared in one step in linear memory. */
import { it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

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

it("a short text against a literal answers as Node", () => printsAsNode(PROGRAM, ["wasmgc", "linear"]), 60_000);
