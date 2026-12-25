// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9231 — `/a/.test(x)` and `/a/.exec(x)` make no RegExp object, unless something may see it. The rows compare with node.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 300_000;

const PRELUDE = `var out = "", log = "", seen = [];
function put(v) { out += JSON.stringify(v, function (k, x) { return x === undefined ? "undefined" : x; }) + log + ";"; log = ""; }
function see(r) { log += seen.indexOf(r) + "/" + r.lastIndex + r.mark; r.mark = 1; r.lastIndex = 5; seen.push(r); }
function word(i) { log += "w"; return ["ba", "cc", 12][i % 3]; }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "the same literal again and again",
    `for (var i = 0; i < 6; i++) { put(/a/.test(word(i))); put(/1(2)?/.exec(word(i))); put(/a/g.test("a")); put(/a/y.exec("ab")); put((/c+/).exec("bcc").index); }
put(/a/.test({ toString: function () { log += "s"; return "a"; } })); put(/undefined/.test()); put(/a/.exec("a", word(1)));
function deep(n) { return n === 0 ? "a" : /a/.test(deep(n - 1)) ? "a" + n : "z"; } put(deep(5));
var m = /(?<k>a)/.exec("ba"), n = /(?<k>a)/.exec("ba"); m.index = 7; put(n.index); put(m.groups === n.groups); put(n.input);`,
  ],
  [
    "a replaced method sees a new object every time",
    `var old = RegExp.prototype.test;
RegExp.prototype.test = function (s) { see(this); return old.call(this, s); };
for (var i = 0; i < 3; i++) { put(/a/.test("ba")); put(/a/.test(word(i))); }
put(seen.length); put(seen[0] === seen[2]);
RegExp.prototype.exec = function (s) { see(this); return null; };
for (var i = 0; i < 3; i++) { put(/b/.exec("ba")); put(/b/.exec(word(i))); }
put(seen.length);`,
  ],
  [
    "a getter for the method gets the object that is called",
    `Object.defineProperty(RegExp.prototype, "test", { get: function () { var r = this; see(r); return function (s) { return this === r && s; }; } });
for (var i = 0; i < 3; i++) { put(/a/.test("x")); put(/a/.test(word(i))); }
put(seen.length);`,
  ],
  [
    "methods of a receiver that a condition picks",
    `var a = [1, 2], b = null, c = "text", o = { x: 1 };
for (var i = 0; i < 2; i++) { put((i ? a : c).slice(1)); put((b || a).join("-")); put((b || c).charCodeAt(i)); put((i ? a : o).hasOwnProperty("x")); }
put((b || /a/).test(word(0))); put((a && /a/).exec("ba").index); put((i ? /a/ : /b/).test("b"));`,
  ],
  [
    "a method replaced while the argument runs",
    `function swap() { RegExp.prototype.exec = function (s) { see(this); return null; }; return "a"; }
for (var i = 0; i < 3; i++) { put(/a/.test(swap())); put(/a/.exec("a")); put(/a/.test("a")); }
put(seen.length);`,
  ],
];

describe("#9231 RegExp literals that only js2 sees", () => {
  it.each(ROWS)(
    "%s",
    async (_name, body) => void (await agreesWithNode(PRELUDE + body, true, runnerOptions(), freshRealmOut)),
    SLOW,
  );

  it.each([
    ["/a/", true],
    ["(/a/)", true],
    ["/a/g", false],
    ["/a/y", false],
  ])(
    "%s has one object for all calls: %s",
    async (literal, shared) => {
      const source = `var words = ["a", "b"], out = 0; for (var i = 0; i < 2; i++) if (${literal}.test(words[i])) out++;`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(result.wat.includes("__realm_regexp_shared")).toBe(shared);
    },
    SLOW,
  );
});
