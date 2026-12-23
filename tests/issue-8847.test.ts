// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8847) RegExp pattern syntax against node: repeated group names, group names by code point, the captures an
// iteration clears, lazy optional iterations and the u+i word boundary; the literal's compiler with the reference VM,
// the run-time compiler in one Prepared program.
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
];

/** Names that are no identifier; the literal's compiler reads only what the host's parser took. */
const NO_NAMES: typeof ROWS = [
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
  it("the direct backend refuses a repeated name, which its match results cannot read", async () => {
    const source = `export function run(): string { return /(?<x>a)|(?<x>b)/.exec("b")!.groups!.x; }`;
    const { success, errors } = await compile(source, { target: "standalone" });
    expect(success).toBe(false);
    expect(errors.map((error) => error.message).join("\n")).toContain("duplicate capture group name");
  });

  it.each(ROWS)("the literal's compiler: /%s/%s on %j", (pattern, flags, subject) => {
    expect(engineAnswer(pattern, flags, subject)).toEqual(nodeAnswer(pattern, flags, subject));
  });

  it(
    "the run-time compiler agrees with node",
    () =>
      agreesWithNode(
        `
var rows = ${JSON.stringify([...ROWS, ...NO_NAMES])};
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
