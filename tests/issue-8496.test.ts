// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8496) `match` and `search` whose operands are RegExps the source spells need no pattern compiler at run time.
import { expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { checkerOracleOf } from "../src/checker/oracle.js";
import { mayReadComputedKey } from "../src/ir/realm/builtin-global-binding.js";
import { onlyRegExpPatterns } from "../src/ir/regexp/regexp-pattern-operands.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const onlyRegExps = (source: string): boolean => {
  const { checker, sourceFile } = analyzeSource(source, "test.js", { allowJs: true });
  const sourceFiles = [sourceFile];
  return onlyRegExpPatterns(sourceFiles, {
    constInitializerOf: (id) => checkerOracleOf(checker).constInitializerOf(id),
    mayReadComputedKey: mayReadComputedKey(checker, sourceFiles),
  });
};

const holdsPatternCompiler = async (source: string): Promise<boolean> => {
  const result = await compile(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  return result.wat.includes("(func $__realm_regexp_construct");
};

it.each([
  `"a".match(/a/);`,
  `"a".search((/a/));`,
  `"a"["match"](/a/);`,
  `const match = "a".match(/a/); if (match) match.index + match[0];`,
  `"a".replace(/a/, (match) => match + match);`,
  `function search(s) { return s.search(/a/); } search("a");`,
  `const { index: search } = "a".match(/a/); search + 1;`,
  `const [match] = "a".match(/a/); match + "";`,
  `var match; ({ index: match } = "a".match(/a/));`,
  `const k = "a" + 1; var o = {}; o[k]; "a".match(/a/);`,
  `const re = /a/; function f(s) { return s.match(re); }`,
  `for (let i = 0; i < 3; i++) [1, 2, 3][i]; "a".match(/a/);`,
  `var o = { a: 1 }; o["a"]; o["a" + "b"]; "a".match(/a/);`,
  `function put(o, k, v) { o[k] = v; } "a".match(/a/);`,
  `"a".match(/a/); function f(e) { return e.constructor === TypeError || e.constructor.name; }`,
  `class A { constructor() { this.x = 1; } } "a".match(/a/);`,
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
  `var match; ({ match } = String.prototype);`,
  `var match; ({ match = 1 } = String.prototype);`,
  `var m; ({ match: m, search: m } = String.prototype);`,
  `var match; for ({ match } of [String.prototype]);`,
  `with ("a") { search("a"); }`,
  `with ("a") { search(/a/); }`,
  `var k = "search".replace(/x/, ""); "xay"[k]("a");`,
  `for (var k in { search: 0 }) "xay"[k]("a");`,
  `function search() {} "xay"[search.name]("a");`,
  `"a".match(/a/); function f(s, k, p) { return s[k](p); }`,
  `"a".match(/a/); "xay"["sea" + "rch"]("a");`,
  `"a".match(/a/); const { ["sea" + "rch"]: f } = String.prototype;`,
  `"a".match(/a/); Object.getOwnPropertyNames(String.prototype).forEach(function (k) { "xay"[k]("a"); });`,
  `"a".match(/a/); Reflect.get(String.prototype, "sea" + "rch");`,
  `"a".match(/a/); new Proxy({}, { get: function (t, k) { return "xay"[k]; } });`,
  `"a".match(/a/); eval(code);`,
  `"a".match(/a/); globalThis["ev" + "al"](code);`,
  `"a".match(/a/); globalThis["Func" + "tion"]("s", code);`,
  `"a".match(/a/); (function () {}).constructor("s", code);`,
  `"a".match(/a/); (function () {})["const" + "ructor"]("s", code);`,
  `"a".match(/a/); Object["getOwnProperty" + "Descriptors"](String.prototype);`,
  `"a".match(/a/); (0, eval)(code);`,
  `"a".match(/a/); new Function(code);`,
  `"a".match(/a/); Object.getOwnPropertyDescriptors(String.prototype);`,
  `"a".match(/a/); for (const k of Object.getOwnPropertyNames(String.prototype)) "xay"[k]("a");`,
  `var match; ({ match: match } = String.prototype);`,
  `var search = 1; var o = { search };`,
  `var o = { search: 1 };`,
  `"a".match(/a/); "match";`,
  `"a".match(/a/); \`search\`;`,
  `"a".match(/a/); search("a");`,
  `const match = 1; with ({}) { match; }`,
])("does not know every pattern: %s", (source) => {
  expect(onlyRegExps(source)).toBe(false);
});

it("leaves the pattern compiler out of the module only where it knows every pattern", async () => {
  expect(await holdsPatternCompiler(`"xay".search(/a/);`)).toBe(false);
  expect(await holdsPatternCompiler(`"xay".search("a");`)).toBe(true);
}, 180_000);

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
  `var match; ({ match } = String.prototype); var out = match.call("xay", "a").index + "";`,
  `function f(s, p) { with (s) { return search(p); } } var out = f(new String("xay"), "a") + "";`,
  `var k = "search".replace(/x/, ""); var out = "xay"[k]("a") + "";`,
])(
  "answers as node: %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
