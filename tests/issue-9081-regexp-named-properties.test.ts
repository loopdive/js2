// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9081 — Unicode properties beyond the General_Category in a RegExp put together at run time.
import { expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { spelledUnicodeProperties } from "../src/shared/contracts/regexp-unicode-ranges.js";

const SLOW = 180_000;
const PROPERTIES = ["Alpha", "Alphabetic", "ID_Continue", "Script=Greek", "scx=Deva", "Emoji", "White_Space"];

it(
  "camelcase's patterns, a class from a literal's source, agree with node",
  async () =>
    agreesWithNode(
      `var IDENTIFIER = /([\\p{Alpha}\\p{N}_]|$)/u;
var SEPARATORS = /[_.\\- ]+/;
var both = new RegExp(SEPARATORS.source + IDENTIFIER.source, "gu");
var digits = new RegExp("\\\\d+" + IDENTIFIER.source, "gu");
var upper = function (match, identifier) { return identifier.toUpperCase(); };
var out = ["foo-bar", "--foo.b\\u00e4r", "a_\\u03b1b c", "x- "].map(function (s) { return s.replace(both, upper); }).join("|");
out += "," + "a1b22c3".replace(digits, function (m) { return m.toUpperCase(); });`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "each property, its complement and its place in a class have the host's members",
  async () => {
    // Both sides of every tenth boundary: where a table is read wrongly, the answer flips there.
    const probes = spelledUnicodeProperties(
      PROPERTIES.map((name) => `\\p{${name}}`),
      () => false,
    )
      .flatMap(({ bounds }) => bounds.filter((_, at) => at % 10 === 0 || at === bounds.length - 1))
      .flatMap((cp) => [cp - 1, cp, cp + 1])
      .filter((cp) => cp >= 0 && cp <= 0x10ffff);
    expect(probes.length).toBeGreaterThan(1000);
    await agreesWithNode(
      `var text = function (cp) {
  return cp < 0x10000 ? String.fromCharCode(cp)
    : String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff));
};
var patterns = [];
${JSON.stringify(PROPERTIES.flatMap((name) => [`\\p{${name}}`, `\\P{${name}}`, `[^\\p{${name}}\\p{Lu}]`]))}
  .forEach(function (source) { patterns.push(new RegExp("^" + source + "$", "u")); });
var out = "";
${JSON.stringify([...new Set(probes)])}.forEach(function (cp) {
  var s = text(cp), bits = 0;
  for (var i = 0; i < patterns.length; i++) bits = bits * 2 + (patterns[i].test(s) ? 1 : 0);
  out += bits + " ";
});`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);

it(
  "a property no text of the program spells still stops by name",
  async () =>
    abortsAtRunTime(
      `var name = ["Al", "pha"].join(""); new RegExp("\\\\p{" + name + "}", "u").test("a");`,
      runnerOptions(),
      "RegExp pattern outside the run-time compiler",
    ),
  SLOW,
);

it("only names the host knows and the partition does not answer are linked, aliases in one row", () => {
  const texts = ["\\p{Alpha}\\P{Alpha}", "\\P{Alphabetic}", "\\p{Lu}", "\\p{Nope}", "p{Emoji}", "\\p{RGI_Emoji}"];
  expect(spelledUnicodeProperties(texts, (name) => name === "Lu").map(({ names }) => names)).toEqual([
    ["Alpha", "Alphabetic"],
  ]);
});
