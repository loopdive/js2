// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9545 — the legacy statics of %RegExp% (`RegExp.$1`, `RegExp.input`, …) answer the parts of the last match.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 120_000;
const PARTS = `[RegExp.input, RegExp.lastMatch, RegExp.lastParen, RegExp.leftContext, RegExp.rightContext, RegExp.$1, RegExp.$2, RegExp.$9].join("|")`;
/** Runs `code` after a match of its own, whose parts stay where `code` finds nothing. */
const step = (code: string): string => `/(re)set/.exec("a reset b"); ${code}; out += ${PARTS} + "\\n";`;
const agrees = (...steps: string[]) =>
  agreesWithNode(`var out = "";\n${steps.join("\n")}`, true, runnerOptions(), freshRealmOut);

/** For what V8 does not do as the proposal says: the answer is written here. */
async function answers(body: string, answer: string): Promise<void> {
  const run = (out: string) => runPrepared(`${body}\nif (out !== ${JSON.stringify(out)}) throw 1;`, runnerOptions());
  expect(await run(answer)).toBe("returned");
  expect(await run(`${answer}!`)).toBe("threw");
}

describe("#9545 — after a match, as in node", () => {
  it("nothing has matched", () => agrees(`out += ${PARTS};`), SLOW);
  it(
    "exec, test and a miss",
    () =>
      agrees(
        step(`/(b)(x)?/.exec("abc")`),
        step(`/(b)(x)?/.test("abc")`),
        step(`/z/.test("abc")`),
        step(`/^(?:foo|bar)$/.test("bar")`),
        step(`/^(?:foo|bar)$/.test("no")`),
        step(`/(.)(.)(.)(.)(.)(.)(.)(.)(.)(.)/.exec("0123456789ab")`),
      ),
    SLOW,
  );
  it(
    "global and sticky patterns, whose search begins at lastIndex",
    () =>
      agrees(
        step(`var g = /(.)/g; while (g.exec("héllo")) out += RegExp.$1 + RegExp.leftContext`),
        step(`var y = /(b)/y; y.lastIndex = 1; y.exec("abb"); out += RegExp.rightContext; y.exec("abb")`),
        step(`var u = /(?<=(a))b/g; u.lastIndex = 2; u.exec("abab")`),
      ),
    SLOW,
  );
  it(
    "a pattern made at run time",
    () =>
      agrees(
        step(
          `var r = new RegExp("^(?:foo|bar|baz)$"); r.test("bar"); out += RegExp["$&"]; r.test("no"); r.test("f" + "oo")`,
        ),
        step(`"hello".match("l(l)")`),
      ),
    SLOW,
  );
  it(
    "split",
    () =>
      agrees(
        ...[
          `/([,;])/`,
          `/([,;])/, 1`,
          `/(?:)/`,
          `/$/`,
          `/^/`,
          `/;?/`,
          `/(;?)/`,
          `/(?=b)/`,
          `/z/`,
          `/(?:)/u`,
          `/$/u`,
        ].map((separator) => step(`"a,b;c".split(${separator})`)),
        step(`"".split(/(?:)/)`),
        step(`"".split(/a/)`),
      ),
    SLOW,
  );
  it(
    "replace, search, match and matchAll",
    () =>
      agrees(
        step(`"a1b2".replace(/([a-z])(\\d)/g, "$2")`),
        step(`"a1b2".replace(/([a-z])(\\d)/, "$2")`),
        step(`"abc".replace(/$/g, "x")`),
        step(`out += "a1b2".replace(/([a-z])(\\d)/g, function () { return "<" + RegExp.$1 + ">"; })`),
        step(`"hello".search(/(l+)/)`),
        step(`"hello".match(/(l)/g)`),
        step(`"hello".match(/(l)/)`),
        step(`for (var m of "hello".matchAll(/(e|l)/g)) out += RegExp.leftContext + ","`),
      ),
    SLOW,
  );
  it(
    "the short names, and an input the program stores until the next match",
    () =>
      agrees(
        step(`/(b)(c)/.exec("abcd"); out += RegExp["$&"] + RegExp["$+"] + RegExp["$\`"] + RegExp["$'"] + RegExp.$_`),
        step(`RegExp.input = "mine"; out += RegExp.$_ + RegExp.lastMatch; RegExp.$_ = "two"`),
        step(`RegExp.input = "mine"; /b/.exec("abc")`),
        step(`RegExp.input = 5; out += typeof RegExp.input; RegExp.$_ = null`),
        step(`RegExp.input = { toString: function () { return "made"; } }`),
        step(`var K = RegExp; K.input = 5`),
        step(`/x/.constructor.input = 7`),
        step(`out += Reflect.set(RegExp, "input", 8)`),
        step(`try { RegExp.input = Symbol("x"); } catch (e) { out += e instanceof TypeError; }`),
      ),
    SLOW,
  );
  it(
    "RegExp reached by another way, and an `input` that is not RegExp's",
    () =>
      agrees(
        step(`var { $1, lastMatch: m, ["leftContext"]: l } = RegExp; out += $1 + m + l`),
        step(`var { lastMatch: { get: g } } = Object.getOwnPropertyDescriptors(RegExp); out += g.call(RegExp)`),
        step(`var r = /(b)/; r.exec("abc"); out += r.constructor.$1`),
        step(`var o = { input: "abc" }; o.input = 3; out += o.input + /(b)/.exec("abc").input`),
      ),
    SLOW,
  );
  it(
    "a name the program computes",
    () =>
      agrees(
        step(`for (var n of ["$1", "$&", "lastParen", "input", "none"]) out += RegExp["" + n] + ","`),
        step(`for (var i = 1; i < 3; i++) out += Object.getOwnPropertyDescriptor(RegExp, "$" + i).get.call(RegExp)`),
      ),
    SLOW,
  );
  it(
    "a program that stores a number and has no function of its own",
    () =>
      agreesWithNode(
        `RegExp.input = 5; var out = RegExp.$_ + typeof RegExp.input;`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );
});

describe("#9545 — the accessors", () => {
  it(
    "a receiver other than RegExp, a subclass among them, is a TypeError",
    () =>
      answers(
        `var out = "", n = 0, get = Object.getOwnPropertyDescriptor(RegExp, "$1").get;
         var input = Object.getOwnPropertyDescriptor(RegExp, "input"); class S extends RegExp {}
         function t(f) { try { f(); } catch (e) { if (e instanceof TypeError) n++; } }
         for (var r of [undefined, null, {}, RegExp.prototype, S, 1, "x"]) { t(() => get.call(r)); t(() => input.set.call(r, "s")); }
         for (var i = 1; i < 3; i++) t(() => S["$" + i]); t(() => { S.input = "s"; }); /(b)/.exec("abc");
         input.set.call(RegExp, { toString: () => "made" });
         out += n + get.call(RegExp) + input.get.call(RegExp);`,
        "17bmade",
      ),
    SLOW,
  );
  it(
    "a part has no setter",
    () =>
      answers(
        `var out = ""; /(a)/.exec("a"); var d = Object.getOwnPropertyDescriptor(RegExp, "$1");
         try { (function () { "use strict"; RegExp.$1 = "x"; })(); } catch (e) { out += e instanceof TypeError; }
         out += RegExp.$1 + (d.set === undefined) + d.enumerable + d.configurable + d.get.name;`,
        "trueatruefalsetrueget $1",
      ),
    SLOW,
  );
});
