// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
/** `put` writes under a computed key, so that no proof covers String.prototype. */
const PROGRAM = `var out = "", S = String.prototype;
function show(v) { out += String(v) + ";"; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
function put(o, k, v) { o[k] = v; }
function code(s, i) { return s.charCodeAt(i); }
function point(s, i) { return s.codePointAt(i); }
function both(s, i) { show(attempt(function () { return code(s, i); })); show(attempt(function () { return point(s, i); })); }
`;
const ROWS: readonly (readonly [string, string])[] = [
  [
    "positions of flat, cut and joined texts",
    `var texts = ["", "a", "a\\u{1F600}b\\uD83D", "xyzxyz".substring(2, 5), "ab" + String(12) + "cd", new String("ob")];
texts.forEach(function (s) { [0, 1, 2, 3, -1, 9, 1.7, NaN, "1", null, undefined, true, 4294967296, { valueOf: function () { return 1; } }].forEach(function (i) { both(s, i); }); });
show("ab".charCodeAt()); show("ab".codePointAt()); show("ab".charCodeAt(1, 2));`,
  ],
  [
    "other receivers",
    `[null, undefined, 5, true, [1], {}, { charCodeAt: function (i) { return "own" + i; }, codePointAt: 1 }, Symbol("s")].forEach(function (v) { both(v, 0); });
put(Number.prototype, "charCodeAt", S.charCodeAt); both(57, 1); put(Array.prototype, "codePointAt", S.codePointAt); both([7, 8], 1);`,
  ],
  [
    "a method that the program replaces, deletes, hides behind a getter and restores",
    `var real = [S.charCodeAt, S.codePointAt]; both("ab", 1);
put(S, "charCodeAt", function (i) { return this + "!" + i; }); both("ab", 1); put(S, "charCodeAt", 5); both("ab", 1); put(S, "charCodeAt", real[1]); both("ab", 1);
delete S.charCodeAt; both("ab", 1); put(Object.prototype, "charCodeAt", function () { return "root"; }); both("ab", 1); delete Object.prototype.charCodeAt;
Object.defineProperty(S, "codePointAt", { get: function () { show("get"); return real[0]; }, configurable: true }); both("ab", 1);
Object.defineProperty(S, "charCodeAt", { value: real[0], writable: true, configurable: true }); Object.defineProperty(S, "codePointAt", { value: real[1] }); both("ab", 1);`,
  ],
  [
    "the method is read before the arguments run",
    `var real = S.charCodeAt; function swap() { put(S, "charCodeAt", function () { return "new"; }); return 1; }
show("ab".charCodeAt(swap())); show("ab".charCodeAt(1)); put(S, "charCodeAt", real); show("ab".charCodeAt(1));
show(attempt(function () { return "ab".charCodeAt({ valueOf: function () { throw new RangeError("x"); } }); })); var s = "ab"; show(s.charCodeAt(s = "xyz")); show(s);`,
  ],
  [
    "answers in tests, sums and comparisons",
    `function sum(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; } show(sum("hello world"));
function letters(s) { var n = 0; for (var i = 0; i < s.length; i++) { var c = s.codePointAt(i); if (c >= 97 && c <= 122) n++; if (!s.charCodeAt(i)) n += 100; } return n; } show(letters("ab\\0Z")); show("a".charCodeAt(5) === undefined); show("a".codePointAt(5) === undefined);`,
  ],
];

describe("#9707 string methods that a program may change", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );
  it(
    "compares the method once more only where the test fails",
    async () => {
      const { wat } = await compileAfterRpc(`${PROGRAM}both("ab", 1); put(S, "x", 1);`, {
        ...runnerOptions(),
        emitWat: true,
      });
      const body = wat!.split("(func $code")[1]!.split("(func ")[0]!;
      const compares = watFunctionNames(wat!).indexOf("__js_strict_eq");
      // One comparison with the realm's method is the test, one is the general call.
      expect([...body.matchAll(/call (\d+)/g)].filter(([, called]) => +called! === compares)).toHaveLength(2);
    },
    SLOW,
  );
});
