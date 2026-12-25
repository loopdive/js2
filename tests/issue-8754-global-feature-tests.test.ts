// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8754 — `typeof globalThis.X`, `!globalThis.X` and `if (globalThis.X)` of a built-in no code may write.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8754: a feature test of an unchanged built-in answers", () => {
  it(
    "by typeof, `!` and a condition, in every spelling of the global object",
    () =>
      agrees(`
      var out = "";
      out += typeof globalThis.Map + typeof globalThis["Set"] + typeof (globalThis).Math + typeof this.Date + ",";
      out += typeof globalThis.JSON + (typeof globalThis.Map === "function") + ",";
      out += (typeof globalThis.Map !== "undefined" ? "has" : "none") + (globalThis.Map ? 1 : 2) + ",";
      out += !globalThis.Map + "" + !!this["Map"] + !this.Intl + ",";
      if (globalThis.Promise) out += "yes"; else out += "no";
      if (!globalThis.RegExp) out += "missing";
      while (!globalThis.Map) { out += "loop"; break; }
      for (; globalThis.Set;) { out += "for"; break; }
      function inside() { return typeof globalThis.WeakMap + !globalThis.WeakSet; }
      out += inside();
    `),
    180000,
  );

  it(
    "under `&&` and `||` whose result is only asked for its truth",
    () =>
      agrees(`
      var out = "", one = 1;
      function note(text) { out += text; return false; }
      if (globalThis.Map && globalThis.Set) note("a");
      if (globalThis.Map || note("never")) note("b");
      if (one && globalThis.Map) note("c");
      if (!(globalThis.Map && one)) note("never");
      out += globalThis.Nope || !globalThis.Map;
    `),
    180000,
  );

  it(
    "beside a write of another global, which the test does not read",
    () => agrees(`if (!globalThis.Map) globalThis.Set = 1; var out = typeof globalThis.Map;`),
    180000,
  );

  it(
    "beside an arm not taken that holds the program's only function",
    () =>
      agrees(`
      var out = "";
      if (out) { var made = typeof globalThis.Map === "function" ? 1 : class Q {}; }
      out += typeof globalThis.Map === "function" ? 1 : 2;
    `),
    180000,
  );

  it(
    "not where the object is no global object",
    () =>
      agrees(`
      function shadowed(globalThis) { return typeof globalThis.Map; }
      function receiver() { return !this.Map; }
      var own = { get Map() { return 0; } };
      var out = shadowed({}) + receiver.call({}) + typeof own.Map + !own.Map;
    `),
    180000,
  );
});

describe("#8754: a name code may write is not folded", () => {
  it.each([
    ["deleted", `delete globalThis.Map;`],
    ["redeclared by a var", `var Map = 0;`],
    ["redeclared by a function", `function Map() {}`],
  ])(
    "%s",
    (_how, write) =>
      abortsAtRunTime(`${write} var out = typeof globalThis.Map;`, runnerOptions(), undefined, freshRealmOut),
    180000,
  );
});

// (#8679) The global object stores a name spelled beside it, so the read finds what the write left.
it.each([
  ["written under a computed key", `function w(o, k) { o[k] = 0; } w(globalThis, "Map");`],
  ["written through an alias", `var g = globalThis; g.Map = 0;`],
  ["written through Reflect", `Reflect.set(globalThis, "Map", 0);`],
  ["written through an alias", `var g = globalThis; g.Map = 0;`],
  // (#8762) So does a name the program writes by its own spelling.
  ["written by a pattern", `[globalThis.Map] = [0];`],
  ["written by the code of a new function", `new Function("this.Map = 0")();`],
  ["written by a polyfill", `if (!globalThis.Map) globalThis.Map = 3;`],
])(
  "#8754: a name %s is read from the object",
  (_how, write) => agrees(`${write} var out = typeof globalThis.Map;`),
  180000,
);

it("#8754: the realm holds nothing for the tested name", async () => {
  const size = async (source: string) => (await compileAfterRpc(source, runnerOptions())).binary.length;
  // Holding Map costs about 18 KB.
  expect(await size(`var out = typeof globalThis.Map;`)).toBe(await size(`var out = typeof Map;`));
}, 180000);
