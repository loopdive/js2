// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8806 — a built-in stays readable by its name where the program gives that name to a local too, and as `{ Map }`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
const row = (name: string, body: string) => it(name, () => agrees(body), 180000);

describe("#8806: a local named like a built-in leaves the built-in alone", () => {
  row(
    "a parameter, a const, a let that is written, a pattern, a nested function, a catch variable",
    `
      function param(Map) { return Map; }
      function local() { const Set = 5; let Math = 1; Math = 6; Math += 1; [Math] = [Math + 1]; return Set + Math; }
      function pattern(o) { const { JSON, Symbol: own } = o; return JSON + own; }
      function nested() { function Object() { return 9; } return Object(); }
      var caught = "";
      try { throw 4; } catch (Number) { caught = Number; }
      var out = [param(3), local(), pattern({ JSON: 1, Symbol: 2 }), nested(), caught].join();
      out += [new Map([[1, 2]]).size, new Set([1, 2]).size, Math.max(3, 4), JSON.stringify([1])].join();
      out += [Object.keys({ a: 1, b: 2 }).length, Number("7"), typeof Symbol.iterator, typeof Map].join();
    `,
  );

  row(
    "a block's const and a loop's let",
    `
      var out = "";
      { const Map = 5; out += Map; }
      for (let Set = 0; Set < 2; Set++) out += Set;
      for (const Math of [7]) out += Math;
      out += new Map([[1, 2]]).size + new Set([1]).size + Math.min(8, 9);
    `,
  );

  row(
    "Node's own shape: built-ins copied to an object and taken from it again under their names",
    `
      const primordials = {};
      primordials["Map"] = Map; primordials["Promise"] = Promise; primordials["Array"] = Array;
      const user = (function () {
        const { Map, Promise, Array } = primordials;
        return () => new Map([[1, 2]]).size + typeof Promise + Array.isArray([]);
      })();
      var out = user() + new Map().size + typeof Promise + (Array === primordials.Array);
    `,
  );

  row(
    "the block function of a sloppy function, which is that function's var",
    `
      function f() { { function Map() { return 5; } } return typeof Map; }
      function g(Set) { return Set; }
      var out = g(1) + new Set([1, 2]).size + typeof g;
    `,
  );
});

describe("#8806: a shorthand property names the built-in it reads", () => {
  row(
    "at top level, in a function, beside a local of the program",
    `
      const mine = 3;
      const o = { Map, Math, mine, undefined, NaN };
      function make() { return { Set, Reflect }; }
      function shadowed(Map) { return { Map }.Map; }
      var out = [o.Map === Map, o.Math.max(1, 2), o.mine, o.undefined, o.NaN, make().Set === Set].join();
      out += [make().Reflect === Reflect, shadowed(8), Object.keys(o)].join();
    `,
  );
});

describe("#8806: a name the program rebinds is not the built-in", () => {
  row(
    "a script's own var and let",
    `
      var Set = function () { return 5; };
      let WeakMap = function () { return 6; };
      function read() { return Set() + WeakMap(); }
      var out = "" + read() + typeof Map + typeof Set;
    `,
  );

  it.each([
    ["a script's function", `function Map() { return 1; } Map();`],
    ["a write in a function beside another function's local", `function w() { Map = 1; } w();`],
    ["a write by a pattern", `[Map] = [1];`],
    ["a write of the global object's member", `globalThis.Map = 1;`],
    ["a delete", `delete globalThis.Map;`],
    ["a write in a block whose const ended", `{ const Map = 2; } Map = 1;`],
  ])(
    "%s",
    async (_how, write) => {
      const source = `function local(Map) { return Map; } ${write} var out = local(1) + typeof Map;`;
      const { success } = await compileAfterRpc(source, runnerOptions());
      // The Prepared path has no store for a replaced built-in: it may refuse or abort, but not answer "function".
      if (success) await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut);
    },
    180000,
  );
});

it("#8806: a module's own binding leaves the built-in to its other uses", async () => {
  const source = `
    function own() { const Map = 2; return Map; }
    export const Set = 4;
    if (own() + new Map([[1, 2]]).size + Set !== 7) throw 1;`;
  const result = await compileAfterRpc(source, preparedOptions());
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
}, 180000);
