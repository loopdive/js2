// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9152 — split searches on from its cursor, match and RegExp objects are made with their first properties in place, and
// a search skips positions that cannot match. The rows compare with node.
import { describe, expect, it } from "vitest";
import { compileRegExpLiteralTable } from "../src/regexp-compiler/literal-table.js";
import {
  directPatternSteps,
  leadingLoop,
  searchWindow,
} from "../src/runtime/wasmgc/values/regexp-direct/program-flow.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

const PRELUDE = `var out = "";
function put(v) { out += JSON.stringify(v, function (k, x) { return x === undefined ? "undefined" : x; }) + ";"; }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "split",
    `put("a, b;c ,d".split(/\\s*[;,]\\s*/)); put("abc".split(/(?:)/)); put("abc".split(/x*/)); put("".split(/x/));
put("".split(/x*/)); put("a1b22c".split(/(\\d)(z)?/)); put("a1b22c".split(/\\d+/, 2)); put("aXbxc".split(/x/i));
put("ab\\ncd".split(/^/m)); put("aab".split(/(?<=a)/)); put("abcabc".split(/(?=b)/)); put("banana".split(/a$/));
put("xaxb".split(/x/y)); put("xaxb".split(/x/g)); put("--a--".split(/-/));`,
  ],
  [
    "split by a Unicode pattern",
    `put("a\\u{1f600}b".split(/(?:)/u).length); put("a\\u{1f600}b".split(/(?:)/).length);
put("a\\u{1f600}b".split(/\\u{1f600}/u)); put("\\u{1f600}x\\u{1f601}".split(/x/u).length);
put("\\u{1f600}".split(/\\ude00/u).length); put("\\u{1f600}".split(/\\ude00/).length);`,
  ],
  [
    "a match object and its properties",
    `var m = /b(c)?(d)/.exec("abd");
put(m); put(Object.getOwnPropertyNames(m)); put(Object.keys(m)); put(m.index); put(m.input); put(m.groups === undefined);
put(Object.getOwnPropertyDescriptor(m, "index")); put(Object.getOwnPropertyDescriptor(m, "length"));
m.index = 7; m.extra = 1; delete m.input; put(Object.getOwnPropertyNames(m)); put("input" in m); put(m.index);
m.push("e"); put(m.length); m.length = 1; put(m); for (var i = 0; i < 9; i++) m["p" + i] = i;
put(Object.keys(m)); put(m.p8 + m.index); var again = /b/.exec("ab"); put(again.index); put(again.extra === undefined);`,
  ],
  [
    "named and many groups",
    `var n = /(?<year>\\d+)-(?<day>\\d+)?/.exec("on 2026-");
put(n.groups.year); put(n.groups.day === undefined); put(Object.keys(n.groups)); put(Object.getPrototypeOf(n.groups) === null);
put(n.index); put(n[1]); put(n.length);
var w = /(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)(l)(m)(n)(o)(p)(q)(r)/.exec("abcdefghijklmnopqr");
put(w.length); put(w[18]); put(w.join("")); put(Object.getOwnPropertyNames(w).slice(-4));`,
  ],
  [
    "a RegExp object",
    `var r = /a/g; put(Object.getOwnPropertyNames(r)); put(Object.getOwnPropertyDescriptor(r, "lastIndex"));
put(Object.keys(r)); r.test("ba"); put(r.lastIndex); r.other = 1; put(Object.getOwnPropertyNames(r)); put(delete r.other);
put(Object.getOwnPropertyNames(r)); r.lastIndex = 5; put(r.test("aa")); put(r.lastIndex);`,
  ],
  [
    "searches that skip",
    `var text = "abc12 ab 12-34 zz9@ x1@y 2026-12-24 20261224 aaab";
var all = [/[a-z]+\\d+@/g, /[a-z]*\\d@/g, /\\d{4}-\\d\\d-\\d\\d/g, /(a+)b/g, /\\s*[@-]\\s*/g, /(?:[a-z]+\\d)+@/g, /x1@/g, /\\w+@/y];
all.forEach(function (re) { var m, k = 0; while ((m = re.exec(text)) && k++ < 20) { put(m.index); put(m); } put(re.lastIndex); });`,
  ],
];

const steps = (pattern: string, flags = "") => {
  const table = compileRegExpLiteralTable([{ pattern, flags }]);
  if (table.kind !== "compiled") throw new Error(`/${pattern}/ is not compiled`);
  return directPatternSteps(table.rows[0]!.program)!;
};

describe("#9152 the work around a RegExp search", () => {
  it.each(ROWS)("%s", (_, body) => agreesWithNode(PRELUDE + body), SLOW);

  it("leaves a run only where every later start in it would fail the same way", () => {
    const leading = (pattern: string) => leadingLoop(steps(pattern)) !== undefined;
    expect(["[a-z]+\\d", "\\s*[;,]", "(a+)b", "aa+b"].map(leading)).toEqual([true, true, true, true]);
    // The rest can start inside the run, can be empty, or enters the loop again; the last starts with another unit.
    expect(["[a-z]+z", "a+?b", "a+$", "(?:a+b)+c", "a+|b", "ba+c"].map(leading)).toEqual(Array(6).fill(false));
  });

  it("skips by a window only where few units can be in it", () => {
    expect(searchWindow(steps("\\d{4}-\\d\\d-\\d\\d"))).toMatchObject({ size: 10 });
    expect(searchWindow(steps("abcd|defghi"))).toMatchObject({ size: 4 });
    expect(searchWindow(steps("[a-z]{5}"))).toBeUndefined();
    expect(searchWindow(steps("ab|cdefg"))).toBeUndefined();
    expect(searchWindow(steps("a*"))).toBeUndefined();
  });

  it("finds a match at either end of a window, and none that is longer than what is left", () => {
    const [pattern] = nativeRegExpSearches([{ pattern: "\\d\\d-\\d\\d", flags: "" }]);
    // The units before and behind the subject would complete a match.
    const find = (subject: string, more: object = {}) =>
      pattern!.search("direct", { text: `1${subject}4-56`, offset: 1, behind: 4, ...more });
    for (let before = 0; before < 12; before++)
      expect(find("x".repeat(before) + "12-34")).toEqual([before, before + 5]);
    expect(find("x12-3")).toBe("no match");
    expect(find("x12-34", { sticky: true })).toBe("no match");
    expect(find("x12-34", { sticky: true, start: 1 })).toEqual([1, 6]);
  });

  it("takes a word once, not once for each of its letters", () => {
    const [pattern] = nativeRegExpSearches([{ pattern: "[a-z]+\\d", flags: "" }]);
    const started = performance.now();
    expect(pattern!.search("direct", { text: "a".repeat(200_000) })).toBe("no match");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
