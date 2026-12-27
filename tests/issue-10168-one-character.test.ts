// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10168: `text[i] === "*"` reads the character without a look for a property that an object may have, and compares its
// code unit without a call. The answers are those of JavaScript for every kind of text, index and value.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `"use strict";
var out = "";
function put(v) { out += typeof v + String(v) + ";"; }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "values of all kinds against one character",
    `function isStar(v) { return v === "*"; }
function notStar(v) { return v !== "*"; }
var star = { toString: function () { return "*"; }, valueOf: function () { return "*"; } };
[ "*", "", "**", "a", "\\u012a", "\\uff2a", 42, 0, null, undefined, true, NaN, 42n, Symbol.iterator, star, ["*"], isStar,
  new String("*") ].forEach(function (v) { out += isStar(v) + "," + notStar(v) + ";"; });`,
  ],
  [
    "texts that are made of others",
    `function isB(v) { return v === "b"; }
function join(a, b) { return a + b; }
var long = join("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bcccccccccccccccccccccccccccccccccccccccc");
[ join("", "b"), join("b", ""), join("b", "b"), long[40], long[39], long.slice(40, 41), long.slice(40, 42), long.charAt(40),
  long.charAt(99), long.substring(40, 41), String.fromCharCode(98), String.fromCharCode(98, 98), ["b"].join(), "abc".split("")[1],
  "abc".replace("a", "").replace("c", ""), join(join("a", "b").slice(1), "") ].forEach(function (v) { out += isB(v) + ";"; });`,
  ],
  [
    "values that are known to be texts",
    `function kind(v) { var t = "" + v; return t === "" ? 0 : t === "*" ? 1 : t.slice(1) === "" ? 2 : t.slice(1) === "*" ? 3 : t === "ab" ? 4 : 5; }
["", "*", "a", "a*", "ab", "abc", [], ["*"], null, 7].forEach(function (v) { put(kind(v)); });
function starts(v) { var t = "" + v; switch (t.charAt(0)) { case "*": return 1; case "": return 2; case "n": return 3; } return 4; }
["*a", "", null, "b"].forEach(function (v) { put(starts(v)); });`,
  ],
  [
    "code units outside of ASCII",
    `function high(v) { return v === "\\ud83d"; }
function zero(v) { return v === "\\0"; }
function last(v) { return v === "\\uffff"; }
[ "😀"[0], "😀"[1], "😀", "\\0", "", "\\uffff", "\\u00ff", "x" ].forEach(function (v) { out += [high(v), zero(v), last(v)] + ";"; });`,
  ],
  [
    "every index of a text",
    `function at(s, i) { return s[i]; }
var kinds = [0, 1, 2, 3, -1, -0, 1.5, NaN, Infinity, 4294967296, 9007199254740992, "1", "01", "length", null, undefined, true];
["abc", "", "x".concat("yz")].forEach(function (s) { kinds.forEach(function (i) { put(at(s, i)); }); });
[["p", "q"], { 1: "one", null: "n" }, 5, true, at].forEach(function (o) { kinds.forEach(function (i) { if (i !== "length") put(at(o, i)); }); });
[null, undefined].forEach(function (o) { try { at(o, 0); } catch (e) { put(e.name); } });`,
  ],
  [
    "an index that String.prototype has",
    `function at(s, i) { return s[i]; }
function count(s, n) { var found = 0; for (var i = 0; i < n; i++) if (s[i] === "p") found++; return found; }
put(count("pap", 6));
String.prototype[4] = "p";
Object.defineProperty(Object.prototype, 5, { get: function () { "use strict"; return typeof this === "string" ? "p" : "o"; }, configurable: true });
put(count("pap", 6)); put(count(["p"], 6)); put(at("pap", 4)); put(at("pap", 5)); put(at("pap", 1)); put(at("pap", 1.5));
delete Object.prototype[5]; delete String.prototype[4];
put(count("pap", 6));`,
  ],
  [
    "a scanner that gets texts and lists",
    `function scan(s) {
  var i = 0, depth = 0, seen = "";
  while (i < s.length) {
    if (s[i] === "\\\\") { i += 2; continue; }
    if (s[i] === "(" && s[i + 1] !== "?") depth++;
    if (s[i] === ")") depth--;
    if (s[i + 1] === undefined) seen += "end";
    switch (s[i]) { case "a": seen += 1; break; case "ab": seen += 2; break; case "": seen += 3; break; default: seen += s[i]; }
    i++;
  }
  return seen + depth;
}
put(scan("(a(b)\\\\(c")); put(scan("")); put(scan(["(", "ab", "", ")", "a"])); put(scan("(?a)" + "b")); put(scan({ length: 2, 0: "(" }));`,
  ],
];

const compiled = async (source: string) => {
  const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  return wat!;
};

/** The names of the functions that the function `name` calls. */
function calledFrom(wat: string, name: string): readonly (string | undefined)[] {
  const names = [...wat.matchAll(/^ {2}\((?:func|import "[^"]*" "[^"]*" \(func) \$(\S+)/gm)].map(([, found]) => found);
  return [...watFunction(wat, name).matchAll(/call (\d+)/g)].map(([, index]) => names[Number(index)]);
}

describe("#10168 one character of a text", { timeout: SLOW }, () => {
  it.each(ROWS)("%s", (_name, body) => agreesWithNode(PRELUDE + body));

  it("a literal of one character is compared by its code unit", async () => {
    const wat = await compiled(`var out = "";
function isStar(v) { return v === "*"; }
["*", "a"].forEach(function (v) { out += isStar(v); });`);
    const helper = watFunction(wat, "__strict_eq_unit");
    expect(helper).toMatch(/array\.get_u/);
    // The call is for a text whose units are not in one array yet.
    expect(helper.match(/\bcall\b/g)).toHaveLength(1);
    expect(helper.indexOf("array.get_u")).toBeLessThan(helper.indexOf("call "));
  });

  it("so it is where the value is known to be a text, and the empty text by the length", async () => {
    const wat = await compiled(`var out = "";
function kind(v) { var t = "" + v; return t === "" ? 0 : t === "*" ? 1 : 2; }
["", "*", 1].forEach(function (v) { out += kind(v); });`);
    const called = calledFrom(wat, "kind");
    expect(called).toContain("__strict_eq_unit");
    expect(called).toContain("__strict_eq_empty_string");
    expect(called).not.toContain("__str_equals");
  });

  it("the read of a text asks no question about objects", async () => {
    const wat = await compiled(`var out = "";
function stars(s) { var n = 0; for (var i = 0; i < s.length; i++) if (s[i] === "*") n++; return n; }
["a*", "*", ["*"]].forEach(function (s) { out += stars(s); });`);
    const called = calledFrom(wat, "__member_get$guessed");
    expect(called).toContain("native-realm:source-objects:js.object.string-substring");
    expect(called.join()).not.toMatch(/is-ordinary-carrier|try-read-own-data/);
  });
});
