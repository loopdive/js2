// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7700 — on the Prepared path `String.prototype.replace(<RegExp>, <string>)` is RegExp.prototype[@@replace] for the
// realm's own `exec`: the shared RegExpBuiltinExec core in a search loop, GetSubstitution of the template, `lastIndex`
// as the spec leaves it. A receiver of each kind the program has (a literal, a value through a function) takes the same
// route. A function replacement, a program's own `exec` and a non-RegExp search value are the named run-time abort.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runPrepared,
  throwsAsNode,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const deferred = () => ({ ...preparedOptions(), deferTopLevelInit: true });

it(
  "the issue's repro returns",
  async () => {
    const source = `function n(str){ return str.replace(/_/g, ""); }
if (n("1_000") !== "1000") throw new Error("bad");`;
    expect(await abortBodies(source)).toEqual([]);
    expect(await runPrepared(source)).toBe("returned");
  },
  SLOW,
);

it(
  "acorn's three replacements agree with node, through a function and on a literal",
  async () =>
    agreesWithNode(`function words(s) { return s.replace(/ /g, "|"); }
function digits(s) { return s.replace(/_/g, ""); }
function lines(s) { return s.replace(/\\r\\n?/g, "\\n"); }
function units(s) { var u = ""; for (var i = 0; i < s.length; i++) u += s.charCodeAt(i) + "."; return u; }
var out = words("break case catch") + "," + digits("1_000_000") + "," + units(lines("a\\r\\nb\\rc\\nd"));
out += "," + "a b c".replace(/ /g, "|") + "," + "0x_ff".replace(/_/g, "") + "," + units("x\\r\\ny".replace(/\\r\\n?/g, "\\n"));`),
  SLOW,
);

it(
  "preserves the Prepared protocol refusal if the RegExp prototype was changed before a literal no-match",
  async () => {
    const source = `function clean(s) { return s.replace(/_/g, ""); }
var out = clean("ab");`;
    await abortsAtRunTime(
      source + ' RegExp.prototype.exec = function () { return null; }; out = clean("ab");',
      deferred(),
      "String.prototype.replace on a RegExp with an own property besides lastIndex",
      freshRealmOut,
    );
    await abortsAtRunTime(
      source + ' RegExp.prototype[Symbol.replace] = function () { return "changed"; }; out = clean("ab");',
      deferred(),
      "a Symbol.replace key reaches an unmodelled builtin object",
      freshRealmOut,
    );
  },
  SLOW,
);

it(
  "non-global, empty matches, sticky, no match and lastIndex after the call agree with node",
  async () =>
    agreesWithNode(`function r(s, re, t) { return s.replace(re, t); }
var out = r("aaa", /a/, "b") + "," + "aaa".replace(/a/, "b");
out += "," + r("abc", /x*/g, "-") + "," + "abc".replace(/x*/g, "-") + "," + r("", /x*/g, "-");
out += "," + r("abc", /z/g, "-") + "," + r("abc", /z/, "-");
var g = /b/g;
g.lastIndex = 2;
out += "," + r("abcb", g, "X") + g.lastIndex;
var n = /b/;
n.lastIndex = 3;
out += "," + r("abcb", n, "X") + n.lastIndex;
var y = /a/y;
out += "," + r("baa", y, "X") + y.lastIndex;
y.lastIndex = 1;
out += "," + r("baa", y, "X") + y.lastIndex;
var gy = /a/gy;
out += "," + r("aaba", gy, "X") + gy.lastIndex;
out += "," + r("a\\ud83d\\ude00b", /(?:)/gu, ".") + "," + r("a\\ud83d\\ude00b", /(?:)/g, ".").length;`),
  SLOW,
);

it(
  "GetSubstitution's $$, $&, $\`, $', $n and literal $ agree with node",
  async () =>
    agreesWithNode(`function r(s, re, t) { return s.replace(re, t); }
var out = r("abc", /b/, "[$$]") + r("abc", /b/, "[$&]") + r("abc", /b/, "[$\`]") + r("abc", /b/, "[$']");
out += "," + r("abc", /b/g, "$") + r("abc", /b/, "$x$") + r("abc", /b/, "$<n>");
out += "," + r("2026-12-03", /(\\d+)-(\\d+)-(\\d+)/, "$3.$2.$1") + r("ab", /(a)(x)?/, "[$2|$1]");
out += "," + r("ab", /(a)/, "$0$00$01$10$9");
out += "," + r("abcdefghijk", /(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)/, "$11-$10-$1-$012");
out += "," + "x-y".replace(/-/g, "$'$\`");
// A \`d\` literal withholds exec (its indices are unbuilt) but not replace, which never reads them.
var withIndices = /a/d;
out += "," + r("aa", /a/g, "b") + withIndices.test("a");`),
  SLOW,
);

it(
  "ToString of the receiver, then of the replacement, then lastIndex; a missing replacement is undefined",
  async () =>
    agreesWithNode(`var log = "";
var subject = { toString: function () { log += "s"; return "aXa"; } };
var template = { toString: function () { log += "t"; return "[$&]"; } };
var re = /a/;
function set(o, k, v) { o[k] = v; }
set(re, "lastIndex", { valueOf: function () { log += "l"; return 0; } });
function call(f, s, r, t) { return t === undefined ? f.call(s, r) : f.call(s, r, t); }
var out = call(String.prototype.replace, subject, re, template);
out += log + "," + call(String.prototype.replace, "ab", /b/);
var fixed = /a/g;
Object.defineProperty(fixed, "lastIndex", { writable: false });
try { "aa".replace(fixed, "b"); out += ",no"; } catch (e) { out += "," + (e instanceof TypeError); }
// A global RegExp's lastIndex is set to 0, never read or converted.
var unread = /a/g;
set(unread, "lastIndex", { valueOf: function () { throw 1; } });
out += "," + "aa".replace(unread, "b") + unread.lastIndex;`),
  SLOW,
);

it(
  "an undefined or null receiver throws TypeError",
  async () => {
    await throwsAsNode(`function r(s) { return s.replace(/a/g, "b"); } r(undefined);`);
    await throwsAsNode(`function r(s) { return s.replace(/a/g, "b"); } r(null);`);
    // RequireObjectCoercible of the algorithm itself: no [[Get]] of `replace` on the receiver precedes it.
    await throwsAsNode(`function call(f, s) { return f.call(s, /a/g, "b"); } call(String.prototype.replace, null);`);
  },
  SLOW,
);

it(
  "replaces with named captures from literal and constructed patterns",
  async () => {
    await agreesWithNode(`
var named = /(?<x>a)/;
function replace(s) { return s.replace(/a/g, "b"); }
var out = replace("aa") + named.test("a") + "aa".replace(named, "$<x>!");
var constructed = new RegExp("(?<x>a)", "g");
out += "|" + "aa".replace(constructed, "[$<x>]");`);
  },
  SLOW,
);

it(
  "an own property on the RegExp, a function replacement and a string search's '$' template abort at run time",
  async () => {
    // Get(R, "flags") would see an own `global` (or `flags`, `unicode`, …), and an own `exec` replaces RegExpExec's.
    // (`global: true` on a non-global RegExp never terminates in node: its built-in exec keeps matching at 0.)
    for (const own of [
      `Object.defineProperty(re, "global", { value: false });`,
      `re.exec = function () { return null; };`,
    ])
      await abortsAtRunTime(
        `var re = /a/g; ${own} var out = "aa".replace(re, "b");`,
        deferred(),
        "String.prototype.replace on a RegExp with an own property besides lastIndex",
      );
    await abortsAtRunTime(
      `"a".replace(/a/g, function () { return "b"; });`,
      deferred(),
      "String.prototype.replace with a function replacement",
    );
    // (#7931) A string search runs (tests/prepared-string-replace-string-search.test.ts) unless its template needs
    // GetSubstitution.
    await abortsAtRunTime(
      `var re = /x/; function r(s) { return s.replace("a", "$&"); } var out = r("aa");`,
      deferred(),
      "String.prototype.replace with a string search and a replacement template that holds '$'",
    );
    // RegExp.prototype.exec replaced through the prototype: RegExpExec would call it. (#7826) %RegExp.prototype% is
    // fixed, so the write itself aborts in the kernel's named abort of the row. Node runs this in a fresh realm, so
    // this worker's RegExp.prototype stays intact.
    expect(
      await abortsAtRunTime(
        `var p = /x/.constructor.prototype; p.exec = function () { return null; }; var out = "aba".replace(/a/, "c");`,
        deferred(),
        undefined,
        freshRealmOut,
      ),
    ).toMatch(/:builtins:unmodelled:%RegExp\.prototype%$/);
  },
  SLOW,
);
