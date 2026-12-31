// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9774) String.prototype.replace and split by a RegExp that has its own `exec` or flags, compared with node.

import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const programs: Record<string, string> = {
  "replace by an own exec":
    'var out = "", r = new RegExp(); for (var [t, i, s] of [["1234567", 0, "abc"], ["x", 3, "abc"], ["x", 2, "abcde"]])' +
    ' { r.exec = () => ({ 0: t, length: 1, index: i }); out += s.replace(r, "$\'") + ";"; }',
  "split and replace by an exec that never matches":
    'var r = /b/; r["exec"] = function () { return null; }; var out = "abc".replace(r, "x") + "abc".split(/b/) + "abc".replace(/b/, "x");',
  "split without the flags of the prototype":
    'var out = ""; delete RegExp.prototype.flags; try { "aaa".split(/a/); } catch (e) { out = e.name; }',
  "a defined exec":
    'var r = /a/; Object.defineProperty(r, "exec", { value: () => null }); var out = "aaa".replace(r, "b");',
};

describe("#9774 replace and split by a RegExp with its own protocol", () => {
  it.each(Object.entries(programs))(
    "%s",
    async (_name, program) => agreesWithNode(program, true, runnerOptions(), freshRealmOut),
    120_000,
  );
});

it(
  "is still the abort where an object literal's `exec` is copied to a RegExp",
  () =>
    abortsAtRunTime(
      'var r = /b/; Object.assign(r, { exec: function () { return null; } }); var out = "abc".split(r) + "";',
      runnerOptions(),
      "String.prototype.split on a RegExp with an own property besides lastIndex",
      freshRealmOut,
    ),
  120_000,
);

it("costs a program nothing that writes such a name without a replace or split", async () => {
  const bytes = async (key: string) =>
    (await compileAfterRpc(`var o = {}; o.${key} = 1; if (!/a/.test("a")) throw o;`, runnerOptions())).binary.length;
  expect(await bytes("global")).toBeLessThan((await bytes("globed")) + 1000);
}, 120_000);
