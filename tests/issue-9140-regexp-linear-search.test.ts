// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9140) A RegExp search whose backtracking attempt exhausts its step budget finishes on the linear search on the
 * Prepared path too. The sources come from tests/equivalence/issue-2723-regex-linear-fallback.test.ts, whose cases
 * all threw a RangeError here.
 */
import { describe, expect, it } from "vitest";
import { compileRegExpLiteralTable } from "../src/regexp-compiler/literal-table.js";
import { mayNeedLinearSearch } from "../src/runtime/contracts/regexp-step-bound.js";
import {
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const A27 = "a".repeat(27);
const A20 = "a".repeat(20);
const EMOJI = "\\u{1F600}".repeat(19);

/** Each program assigns the string `out`. */
const SEARCHES: Record<string, string> = {
  test: `out = String(/(a+)+b/.test("${A27}"));`,
  "exec: the leftmost match and its captures": `var m = /(a+)+b/.exec("x${A20}caaaaab"); out = m.index + ":" + m[0] + ":" + m[1];`,
  "exec: a group outside the last iteration": `var m = /(?:(a)|(aa))+c|(d)/.exec("${A27}d"); out = m.index + ":" + m[1] + ":" + m[2] + ":" + m[3];`,
  sticky: `var re = /(a|aa)+b/y; re.lastIndex = 1; out = "" + re.test("x${A27}") + re.lastIndex;
    re.lastIndex = 1; out += ":" + re.test("x${A27}b") + re.lastIndex;`,
  "replace with /g": `out = "${A27}!b-b".replace(/(a|aa)+c|b/g, "X");`,
  split: `out = "${A27}-x-y".split(/(?:a|aa)+c|-/).join("|");`,
  search: `out = String("${A27}z".search(/(a|aa)+y|z/));`,
  "match with /g": `out = "${A27}qaq".match(/(a|aa)+c|q/g).join(",");`,
  "u flag": `var m = /(?:\\u{1F600}|.)+x|(.)y/u.exec("${EMOJI}y"); out = m.index + ":" + m[1];`,
  "multiline and word boundaries": `out = String(/(?:a|aa)+\\b-|^q\\b/m.exec("${A27}\\nq").index);`,
  "ignoreCase and dotAll": `var m = /(?:A|aa)+B|(.)z/is.exec("${A27}\\nz"); out = m.index + ":" + m[1].charCodeAt(0);`,
  "a pattern made at run time": `var source = "(a" + "+)+" + "b"; out = String(new RegExp(source).test("${A27}"));`,
  "lastIndex behind a failure and a match": `var re = /(a+)+b/g; re.lastIndex = 2; out = "" + re.test("${A27}") + re.lastIndex;
    re.lastIndex = 2; out += ":" + re.test("${A27}cab") + re.lastIndex;`,
  "named groups": `var m = /(?<run>a|aa)+c|(?<end>d)/.exec("${A27}d"); out = m.groups.end + ":" + m.groups.run + ":" + m.index;`,
  "non-ASCII text": `var m = /(ä|ää)+x|(ß+)€/.exec("${"ä".repeat(27)}ßß€"); out = m.index + ":" + m[1] + ":" + m[2];`,
  "a string put together at run time": `var s = "-"; for (var i = 0; i < 27; i++) s = s + "a"; s = s.slice(1) + "d";
    out = "" + /(a+)+b/.test(s) + /(a|aa)+c|d/.exec(s).index;`,
  "a second search behind the first": `var re = /(a+)+b/; out = "" + re.test("${A27}") + re.test("aab") + re.test("${A27}");`,
  "a backreference and a lookbehind": `out = "" + /(a+)\\1b/.exec("aaaab")[1] + /(?<=a+)b/.exec("caab").index;`,
};

describe("#9140 the linear search on the Prepared path", () => {
  it.each(Object.entries(SEARCHES))("%s", async (_name, body) => {
    await agreesWithNode(`var out = "";\n${body}`, false, runnerOptions(), freshRealmOut);
  });

  // Node backtracks for minutes here, so its answer is not asked for.
  it.each(["(a+)+\\1c", "(?=b|a)(a+)+c"])(
    "/%s/, outside the linear search, still ends at the budget",
    async (pattern) => {
      const body = `var name = ""; try { /${pattern}/.test("${A27}"); } catch (error) { name = error.name; }`;
      expect(await runPrepared(`${body}\nif (name !== "RangeError") throw 1;`, runnerOptions())).toBe("returned");
    },
  );
});

/** Whether a module that holds the pattern alone carries the linear search. */
const NEEDS: readonly (readonly [RegExp, boolean])[] = [
  [/ab+c/, false],
  [/foo|fox/, false], // no loop
  [/^[\w.]+@\w+\.\w+$/, false], // each unit has one place to go
  [/"[^"]*"/u, false],
  [/.*\n/, false],
  [/(?=a)(a+)+b/, false], // the linear search cannot run it
  [/(a+)+b/, true],
  [/(a|aa)+c/, true],
  [/^\s+|\s+$/, true],
  [/.*x/, true],
  [/[a-z]+K/i, true], // `K` folds to `k`
  [/(?:\u{1F600}|.)+x/u, true],
];

describe("#9140 which patterns may need the linear search", () => {
  it.each(NEEDS)("%s: %s", (regexp, needed) => {
    const table = compileRegExpLiteralTable([{ pattern: regexp.source, flags: regexp.flags }]);
    if (table.kind !== "compiled") throw new Error("not compiled");
    expect(mayNeedLinearSearch(table.rows[0]!.program)).toBe(needed);
  });

  it.each([
    [/ab+c/, false],
    [/(a+)+b/, true],
  ] as const)("the module of %s holds it: %s", async (regexp, held) => {
    const source = `export function test(s) { return ${regexp}.test(s + "b"); }`;
    const { wat, errors } = await compileAfterRpc(source, {
      ...preparedOptions(),
      emitWat: true,
      skipSemanticDiagnostics: true,
    });
    expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(wat).toContain("$__regex_search_0");
    expect(wat!.includes("$__regex_run")).toBe(false);
    expect(wat!.includes("$__regex_search_linear")).toBe(held);
  });
});
