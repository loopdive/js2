// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9614 — the methods of a text are read from their entries of String.prototype. Every row calls methods at the same
// places before and after the program changes them, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PROGRAM = `
var out = "", P = String.prototype, code = P.charCodeAt, slice = P.slice;
function attempt(f, a, b) { try { return String(f(a, b)); } catch (e) { return e.name; } }
function codeOf(t, i) { return t.charCodeAt(i); }
function part(t, i) { return t.slice(i); }
function held(t) { return typeof t.charCodeAt; }
var receivers = ["abc", "", "x" + String(12), new String("wrapped"), { charCodeAt: function () { return "own"; } }, 5, null, [1, 2]];
function each() { for (var i = 0; i < receivers.length; i++) out += [codeOf, part, held].map(function (f) { return attempt(f, receivers[i], 1); }).join() + ";"; }
function define(o, d) { d.configurable = true; Object.defineProperty(o, "charCodeAt", d); each(); }
P.own = 1; each(); each();
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a method is replaced, taken away and put back",
    `P.charCodeAt = function (i) { return "new" + i + typeof this; }; each(); P.charCodeAt = 5; each();
delete P.charCodeAt; each(); P.charCodeAt = code; each(); delete P.charCodeAt; Object.prototype.charCodeAt = function () { return "root"; }; each();
delete Object.prototype.charCodeAt; each(); P.charCodeAt = code; each();`,
  ],
  [
    "a method becomes an accessor or a constant",
    `define(P, { get: function () { var t = typeof this; return function () { return "got" + t; }; } });
define(P, { value: code, writable: false }); define(P, { value: slice, writable: true }); define(P, { get: undefined }); define(P, { value: code });`,
  ],
  [
    "the table of the prototype grows and shrinks",
    `for (var i = 0; i < 200; i++) P["more" + i] = i; each(); for (i = 0; i < 200; i++) delete P["more" + i]; each();
P.charCodeAt = function () { return "late"; }; each(); for (i = 0; i < 300; i++) P["again" + i] = i; each(); P.charCodeAt = code; each();`,
  ],
];

describe("#9614 methods of texts by their entries", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a literal name asks the entry, a computed one the table",
    async () => {
      const source = PROGRAM + `function any(t, k) { return t[k](1); } out += any("abc", "charCodeAt");`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const functions = watFunctionNames(result.wat!);
      const readers = (name: string) =>
        [...watFunction(result.wat!, name).matchAll(/call (\d+)/g)]
          .map(([, index]) => functions[+index!])
          .filter((called) => called === "__read_string_method");
      expect(readers("codeOf")).toHaveLength(1);
      expect(readers("part")).toHaveLength(1);
      expect(readers("any")).toEqual([]);
    },
    SLOW,
  );
});
