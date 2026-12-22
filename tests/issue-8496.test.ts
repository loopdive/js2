// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8496) `match` and `search` whose operands are RegExps the source spells need no pattern compiler at run time.
import { expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { checkerOracleOf } from "../src/checker/oracle.js";
import { onlyRegExpPatterns } from "../src/ir/regexp/regexp-pattern-operands.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const onlyRegExps = (source: string): boolean => {
  const { checker, sourceFile } = analyzeSource(source, "test.js", { allowJs: true });
  return onlyRegExpPatterns([sourceFile], (id) => checkerOracleOf(checker).constInitializerOf(id));
};

it.each([
  `"a".match(/a/);`,
  `"a".search((/a/));`,
  `const re = /a/; function f(s) { return s.match(re); }`,
  `const match = "a".match(/a/); match.index;`,
  `var o = { search: 1 }; "a".match(/a/);`,
])("knows every pattern: %s", (source) => {
  expect(onlyRegExps(source)).toBe(true);
});

it.each([
  `"a".match("a");`,
  `"a".match();`,
  `"a".match(...[/a/]);`,
  `"a".match(/a/); "a".search("a");`,
  `function f(s, re) { return s.match(re); }`,
  `let re = /a/; "a".match(re);`,
  `const re = new RegExp("a"); "a".match(re);`,
  `const { re } = { re: /a/ }; "a".match(re);`,
  `const m = "a".match; m.call("a", "a");`,
  `String.prototype.match.call("a", "a");`,
  `const { match } = String.prototype;`,
  `const { match: m } = String.prototype;`,
  `"a"["match"]("a");`,
])("does not know every pattern: %s", (source) => {
  expect(onlyRegExps(source)).toBe(false);
});

it.each([
  `const re = /b/;
  function f(s) { return s.search(re); }
  function g(s) { return function () { return s.match(/a(b)?/g); }; }
  var out = f("ab") + "|" + g("abaab")().join() + "|" + "xay".match(/a/).index + "|" + "q".match(/a/);`,
  `const re = /a/;
  re.exec = function () { return { index: 7 }; };
  var early;
  try { early = "a".match(late); } catch (e) { early = e.name; }
  const late = /a/;
  var out = "ba".search(re) + early;`,
])(
  "answers as node: %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
