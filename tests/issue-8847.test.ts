// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8847) RegExp pattern syntax against node: repeated group names, group names by code point, the captures an
// iteration clears, lazy optional iterations and the u+i word boundary; the literal's compiler with the reference VM,
// the run-time compiler in one Prepared program. Then match
// indices, classes under the v flag and RegExp.escape.
import { describe, expect, it } from "vitest";
import { search } from "../src/codegen/regex/vm.js";
import { compile } from "../src/index.js";
import { parseFlags } from "../src/regexp-compiler/bytecode.js";
import { compilePattern } from "../src/regexp-compiler/compile.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** Pattern, flags, subject. */
const ROWS: readonly (readonly [string, string, string])[] = [
  // One name in several alternatives (§22.2.1.1); `\k` and `groups` read the group that took part.
  ["(?:(?<x>a)|(?<x>b))\\k<x>", "", "bb"],
  ["(?:(?<x>a)|(?<x>b))\\k<x>", "", "ab"],
  ["(?:(?:(?<x>a)|(?<x>b)|c)\\k<x>){2}", "", "aac"],
  ["(?:(?:(?<x>a)|(?<x>b)|c)\\k<x>){2}$", "", "bbaa"],
  ["(?<x>a)|(?:(?<x>b)|(?<y>c)(?<x>d))", "", "cd"],
  ["\\k<x>(?:(?<x>a)|(?<x>b))", "", "b"],
  ["(?<=\\k<x>(?:(?<x>a)|(?<x>b)))c", "", "bbc"],
  ["(?<x>a)(?<x>b)", "", "ab"],
  ["(?<x>a)(?:(?<x>b)|c)", "", "ab"],
  ["(?:(?<x>a)|b)(?<x>c)", "", "ac"],
  ["(?:(?<x>a)|(?:(?<x>b)|(?<x>c)(?<x>d)))", "", "a"],
  // Names are read by code point, escapes decoded, and must be identifiers.
  ["(?<\\u{3c0}>a)\\k<π>", "", "aa"],
  ["(?<\\ud835\\udcd0>a)\\k<𝓐>", "u", "aa"],
  ["(?<$_1\u200c>a)", "", "a"],
  // Every iteration starts with its captures unset, those of a lookahead too (§22.2.2.3.1 step 4).
  ["(?:(a)|b){2}", "", "ab"],
  ["(?:(a)|b){1,2}", "", "ab"],
  ["(?:(?=(a))a|b){2}", "", "ab"],
  ["(z)((a+)?(b+)?(c))*", "", "zaacbbbcac"],
  // Optional iterations: an empty one fails, one not taken ends them.
  ["(?:|a){0,2}", "", "aa"],
  ["(a??){0,3}", "", "aaa"],
  ["a{0,3}?b", "", "aab"],
  ["(?:a|ab){0,2}?c", "", "abac"],
  // Under u+i, U+017F and U+212A are word characters.
  ["\\b\\w", "ui", "\u017f"],
  ["[^x]\\b", "ui", "-\u212a"],
  ["\\B-", "ui", "\u212a-"],
  ["-\\B", "ui", "--"],
  // As an operand of a group or of a look behind it is quantified and reversed with it.
  ["(?:\\b)?a", "ui", "xa"],
  ["(?<=\\b\\w)-", "ui", "a\u017f-\u017f-"],
];

/** Patterns that are errors; the literal's compiler reads only what the host's parser took. */
const ERRORS: typeof ROWS = [
  // A quantified assertion.
  ["\\b?", "ui", "a"],
  ["\\B{2}", "iu", "a"],
  ["\\b*?", "vi", "a"],
  ["(?i:\\b+)", "u", "a"],
  // Names that are no identifier.
  ["(?<1x>a)", "", "a"],
  ["(?<\\u0031>a)", "", "a"],
  ["(?<❤>a)", "", "a"],
];

const nodeAnswer = (pattern: string, flags: string, subject: string): unknown => {
  try {
    const match = new RegExp(pattern, flags).exec(subject);
    return match && [match.index, [...match], match.groups && Object.entries(match.groups)];
  } catch {
    return "SyntaxError";
  }
};

const engineAnswer = (pattern: string, flags: string, subject: string): unknown => {
  let program: ReturnType<typeof compilePattern>;
  try {
    program = compilePattern(pattern, parseFlags(flags));
  } catch {
    return "SyntaxError";
  }
  const { prog, classTable, nGroups, nScratch, groupNames } = program;
  const captures = search(prog, classTable, nGroups, subject, 0, false, nScratch);
  if (captures === null) return null;
  const capture = (group: number) =>
    captures[2 * group]! < 0 ? undefined : subject.slice(captures[2 * group], captures[2 * group + 1]);
  const numbered = Array.from({ length: nGroups }, (_, group) => capture(group));
  const named = [...groupNames].map(([name, group]) => [name, capture(group)]);
  return [captures[0], numbered, named.length > 0 ? named : undefined];
};

describe("#8847 RegExp pattern syntax", () => {
  // First: the Prepared helpers below replace the direct generators.
  describe("the direct backend, whose match results cannot read a repeated name", () => {
    const direct = (source: string) => compile(source, { target: "standalone" });
    const answer = async (source: string): Promise<unknown> => {
      const { success, errors, binary } = await direct(source);
      expect(errors.map((error) => error.message)).toEqual([]);
      expect(success).toBe(true);
      const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
      return (instance.exports.run as () => unknown)();
    };

    // The second is a unit the IR selector must leave to the direct backend, which refuses it.
    it.each([`/(?<x>a)|(?<x>b)/.exec("b")!.groups!.x`, `String(/(?<x>a)|(?<x>b)/.test("b"))`])(
      "refuses %s",
      async (expression) => {
        const { success, errors } = await direct(`export function run(): string { return ${expression}; }`);
        const messages = errors.map((error) => error.message).join("\n");
        expect(success).toBe(false);
        expect(messages).toContain("duplicate capture group name");
        expect(messages).not.toContain("IR path failed");
      },
    );

    it("leaves one among several patterns to the run-time compiler", async () => {
      const source = `export function run(): number {
        const patterns = ["(?<x>a)|(?<x>b)", "c"];
        let n = 0;
        for (let i = 0; i < patterns.length; i++) if (new RegExp(patterns[i]).test("bc")) n++;
        return n;
      }`;
      expect(await answer(source)).toBe(2);
    });

    it("reads no group past the match where only the pattern is static", async () => {
      // Node answers "[a]b"; the template keeps its `$<x>`, as before repeated names compiled.
      const source = `function flags(n: number): string { return n > 5 ? "g" : ""; }
        export function run(): number { return "ab".replace(new RegExp("(?<x>a)|(?<x>b)", flags(0)), "[$<x>]").length; }`;
      expect(await answer(source)).toBe("[$<x>]b".length);
    });
  });

  it.each(ROWS)("the literal's compiler: /%s/%s on %j", (pattern, flags, subject) => {
    expect(engineAnswer(pattern, flags, subject)).toEqual(nodeAnswer(pattern, flags, subject));
  });

  it(
    "the run-time compiler agrees with node",
    () =>
      agreesWithNode(
        `
var rows = ${JSON.stringify([...ROWS, ...ERRORS])};
var show = function (value) { return value === undefined ? "-" : "'" + value + "'"; };
var answer = function (pattern, flags, subject) {
  var match;
  try { match = new RegExp(pattern, flags).exec(subject); } catch (error) { return error.name; }
  if (match === null) return "null";
  var parts = [match.index];
  for (var i = 0; i < match.length; i++) parts.push(show(match[i]));
  if (match.groups !== undefined)
    Object.keys(match.groups).forEach(function (name) { parts.push(name + "=" + show(match.groups[name])); });
  return parts.join(",");
};
var out = rows.map(function (row) { return answer(row[0], row[1], row[2]); }).join("|");
out += "|" + "ab-cd".replace(new RegExp("(?:(?<x>a)|(?<x>c))(?<y>.)", "g"), "$<y>$<x>");
`,
        true,
        runnerOptions(),
      ),
    300_000,
  );

  it(
    "a literal with a repeated name: exec, replace and match through the realm",
    () =>
      agreesWithNode(
        `
var re = /(?:(?<y>a)|(?<x>b)(?<y>c))(?<z>.)/g;
var first = re.exec("bcd-ae"), second = re.exec("bcd-ae");
var row = function (match) { return JSON.stringify(match) + JSON.stringify(match.groups); };
var out = [row(first), row(second), Object.keys(first.groups).join(), "bcd-ae".replace(re, "[$<y>$<x>$<z>]")].join("|");
`,
        true,
        runnerOptions(),
      ),
    300_000,
  );

  it(
    "match indices: pairs, names, property order and identity, of literals and at run time",
    () =>
      agreesWithNode(
        `
var show = function (pair) { return pair === undefined ? "-" : "[" + pair.join(",") + "]" + pair.length; };
var answer = function (match) {
  var indices = match.indices, names = [];
  if (indices === undefined) return Object.keys(match).join() + ":none";
  if (indices.groups !== undefined)
    Object.keys(indices.groups).forEach(function (name) {
      names.push(name + "=" + show(indices.groups[name]) + indices.indexOf(indices.groups[name]));
    });
  var parts = [];
  for (var i = 0; i < indices.length; i++) parts.push(show(indices[i]));
  return [Object.keys(match).join(), Object.keys(indices).join(), Array.isArray(indices), parts.join(";"), names.join(";"),
    indices.groups !== undefined && Object.getPrototypeOf(indices.groups) === null].join(" ");
};
var sticky = /(?<y>b)(?<z>c)?/dg;
sticky.lastIndex = 2;
var out = [
  /a(?<x>b)?(c)(z)?/d.exec("xxac"),
  /(?:(?<x>(a))|(?<y>(?<z>b))|(?<x>c))$/d.exec("abc"),
  /(?:(?<x>(a))|(?<y>(?<z>b))|(?<x>c))$/d.exec("aba"),
  sticky.exec("bcbd"),
  "\ud83d\ude00b".match(/(?<=(.))b/du),
  /a/.exec("a"),
  new RegExp("(?<\\u{3c0}>a)|(b)(?<x>c)|(?<x>d)(e)?", "d").exec("bc"),
  new RegExp("(?<\\u{3c0}>a)|(b)(?<x>c)|(?<x>d)(e)?", "d").exec("d"),
  new RegExp("(a)|b", "d").exec("b"),
  new RegExp("(?<n>a)").exec("a"),
].map(answer).join("|");
`,
        true,
        runnerOptions(),
      ),
    300_000,
  );

  it(
    "matchAll, replaceAll, compile and split read the indices, a repeated name and the v flag",
    () =>
      agreesWithNode(
        String.raw`
var pairs = function (match) {
  var all = [match.index];
  for (var i = 0; i < match.indices.length; i++) all.push(match.indices[i] ? match.indices[i].join("-") : "u");
  for (var name in match.indices.groups) all.push(name + "=" + String(match.indices.groups[name]) + match.groups[name]);
  return all.join();
};
var each = function (iterator) { var all = []; for (var match of iterator) all.push(pairs(match)); return all.join(";"); };
var compiled = function (pattern, flags) { return /old(?<y>a)/g.compile(pattern, flags); };
var parts = function (text, separator, limit) { return JSON.stringify(text.split(separator, limit)); };
var refused = function (run) { try { run(); return "no"; } catch (error) { return error.name; } };
var sticky = /a/dgy;
sticky.lastIndex = 1;
var stated = compiled("(?<x>a)|(?<x>b)", "dg"), first = pairs(stated.exec("ab")), second = pairs(stated.exec("ab"));
var out = [
  each("xaby ab".matchAll(/(?<p>a)(?<q>b)?(z)?/dg)), each("abba".matchAll(/(?<x>a)|(?<x>b)/dg)),
  each("ab".matchAll(new RegExp(/(?<x>a)|(?<x>b)/g, "dg"))), each("aab".matchAll(/(?:)/dg)),
  each("aaab".matchAll(sticky)), sticky.lastIndex, each("\u{1F600}a".matchAll(/./dgv)),
  "abba".replaceAll(/(?<x>a)|(?<x>b)/g, "[$<x>]"), "abba".replaceAll(new RegExp("(?<x>a)|(?<x>b)", "g"), "[$<x>$1$2]"),
  "abc".replaceAll(/(?<x>a)|(?<x>b)|c/dg, "$<x>$<y>-"), "0123".replaceAll(compiled("[\\d&&[1-3]]", "gv"), "#"),
  "ab".replaceAll(/(?<x>a)|(?<x>b)/g, function (m, a, b, at, text, groups) { return m + a + b + at + text + groups.x; }),
  first, second, stated.exec("ab"), pairs(compiled(/(?<x>q)|(?<x>b)/dv).exec("b")), "ab".replace(compiled("(?<x>a)|(?<x>b)", "g"), "<$<x>$<y>>"),
  refused(function () { compiled("(?<x>a)(?<x>b)"); }), refused(function () { compiled("a", "uv"); }),
  parts("a1b2c", /[\d--1]/v), parts("a1b2c", new RegExp("[\\d--1]", "v")), parts("xaybz", /(?<x>a)|(?<x>b)/d),
  parts("xaybz", new RegExp("(?<x>a)|(?<x>b)", "dv"), 3), parts("\u{1F600}a", /(?:)/v),
].join("|");
`,
        true,
        runnerOptions(),
      ),
    300_000,
  );

  it(
    "classes under the v flag at run time",
    () =>
      agreesWithNode(
        `
var sets = ["[a-z&&[aeiou]]+", "[\\\\w--[a-f\\\\d]--_]+", "[^\\\\p{L}[0-5]]", "[[a-c]x\\\\&]+", "[]|b", "[^]", "[&&]", "[a&&&b]",
  "[a--b&&c]", "[a-c&&b]", "[ab--b]", "[(]", "[a||b]", "[a-]", "[\\\\-a]", "[a-\\\\d]", "[\\\\p{Lu}&&\\\\p{ASCII}]", "\\ud83d\\ude00[\\ud83d\\ude00-\\ud83d\\ude05]", "[\\\\b]"];
var out = sets.map(function (set) {
  return ["v", "vg"].map(function (flags) {
    try {
      var match = "xaeb_ZQ7&-\\ud83d\\ude00\\ud83d\\ude03".match(new RegExp(set, flags));
      return match === null ? "null" : match.join();
    } catch (error) { return error.name; }
  }).join("/");
}).join("|") + new RegExp("[k-m]", "vi").test("\\u212a") + new RegExp("a", "v").unicodeSets
  + ["uv", "gvu"].map(function (flags) { try { return new RegExp("a", flags).flags; } catch (error) { return error.name; } });
`,
        true,
        runnerOptions(),
      ),
    300_000,
  );

  it(
    "RegExp.escape",
    () =>
      agreesWithNode(
        `
var units = function (s) {
  var out = "";
  for (var i = 0; i < s.length; i++) {
    var unit = s.charCodeAt(i);
    out += unit > 32 && unit < 127 ? s[i] : "<" + unit + ">";
  }
  return out;
};
var latin = "_";
for (var i = 0; i < 0x180; i++) latin += String.fromCharCode(i);
var own = Object.getOwnPropertyDescriptor(RegExp, "escape"), saved = RegExp.escape;
var out = [latin, "\\ud83d\\ude00\\ud83d_\\ude00\\ud83d", "\\u1680\\u2000\\u200a\\u200b\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff\\u180e",
  "a1", "1a", "Zq", "", ".a", "_a", "\\xe9"].map(function (s) { return units(RegExp.escape(s)); })
  .concat([undefined, null, 1, {}, [], new String("a")].map(function (value) {
    try { return RegExp.escape(value); } catch (error) { return error.name; }
  }), [saved("a.b"), ["x-y", "1"].map(saved).join(), saved.name, saved.length, own.writable, own.enumerable, own.configurable,
    own.value === saved, new RegExp(RegExp.escape("a.*b(c)")).test("xa.*b(c)"), escape("a b")]).join("|");
`,
        true,
        runnerOptions(),
      ),
    300_000,
  );

  it("a group name admits the host's identifier code points", () => {
    const edges = new Set<number>();
    for (const property of ["ID_Start", "ID_Continue"]) {
      const member = new RegExp(`\\p{${property}}`, "u");
      let before = false;
      for (let cp = 0x80; cp < 0x110000; cp++) {
        const now = member.test(String.fromCodePoint(cp));
        if (now !== before) edges.add(cp - 1).add(cp);
        before = now;
      }
    }
    expect(edges.size).toBeGreaterThan(2000);
    return agreesWithNode(
      `
var admits = function (name) {
  try { new RegExp("(?<" + name + ">a)"); return 1; } catch (error) { return 0; }
};
var out = "";
${JSON.stringify([...edges])}.forEach(function (cp) {
  var unit = cp < 0x10000 ? String.fromCharCode(cp)
    : String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff));
  out += admits(unit) * 2 + admits("a" + unit);
});
`,
      true,
      runnerOptions(),
    );
  }, 300_000);
});
